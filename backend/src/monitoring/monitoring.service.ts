import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { statusForProbeResult, validIpv4 } from '../inventory/device-status';
type ProbeResult = { result: 'reachable' | 'unreachable' | 'error'; latencyMs: number | null; detail: string };
type ScheduleRow = { enabled: number; interval_seconds: number; next_run_at: string | null; last_run_at: string | null; last_error: string };
type HistoryRetentionRow = { days: number };
type RouterScheduleRow = { enabled:number; interval_seconds:number; next_run_at:string|null; last_run_at:string|null; last_error:string };
type HistorySample = { id:number; device_id:string; result:'reachable'|'unreachable'|'error'; latency_ms:number|null; checked_at:string; detail:string };
const allowedHistoryDays = Array.from({ length: 30 }, (_, index) => index + 1);
// Global probe concurrency bound shared by manual and scheduled checks. The
// dashboard display refresh never launches probes; only these paths do.
const MAX_CONCURRENT_PROBES = 5;
// Bounded FIFO wait queue for probe slots. Excess requests are skipped and
// counted instead of growing without limit.
const MAX_PROBE_QUEUE = 250;
// Maximum router-history samples returned per router by the dashboard
// endpoint, most recent first. Incremental `after` deltas are capped the same
// way; the client merges by sample id and keeps its own bounded window.
const DASHBOARD_HISTORY_SAMPLE_CAP = 2000;
// Exponential backoff for repeated local probe errors (ping utility failures).
// Manual operator checks bypass backoff; scheduled runs respect it.
const PROBE_ERROR_BACKOFF_BASE_MS = 5000;
const PROBE_ERROR_BACKOFF_MAX_MS = 60000;

@Injectable()
export class MonitoringService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MonitoringService.name);
  private scheduler?: NodeJS.Timeout;
  private scheduledRunInProgress = false;
  private routerScheduledRunInProgress = false;
  // Shared probe queue state (manual + both schedulers).
  private activeProbeCount = 0;
  private probeWaiters: Array<() => void> = [];
  private inFlightDevices = new Set<string>();
  private activeChildren = new Set<ChildProcess>();
  private consecutiveProbeErrors = new Map<string, number>();
  private probeBackoffUntil = new Map<string, number>();
  private probeMetrics = {
    totalProbes: 0,
    skippedOverlap: 0,
    skippedBackoff: 0,
    skippedQueueFull: 0,
    probeErrors: 0,
    lastProbeDurationMs: null as number | null,
    lastProbeFinishedAt: null as string | null,
  };
  constructor(private readonly db: DatabaseService) {}
  onModuleInit(): void {
    this.scheduler = setInterval(() => { void this.runScheduledCheck().catch(error => this.logger.error('Scheduled ICMP monitoring failed.', error instanceof Error ? error.stack : undefined)); void this.runScheduledRouterCheck().catch(error => this.logger.error('Scheduled router monitoring failed.', error instanceof Error ? error.stack : undefined)); }, 250);
    this.scheduler.unref?.();
  }
  onModuleDestroy(): void {
    if (this.scheduler) clearInterval(this.scheduler);
    this.scheduler = undefined;
    for (const child of this.activeChildren) {
      try { child.kill(); } catch { /* child already exited */ }
    }
    this.activeChildren.clear();
    this.probeWaiters = [];
    this.inFlightDevices.clear();
  }
  private nextScheduledRunAt(previousDueAt:string|null,intervalSeconds:number,completedAt:string):string {
    const intervalMs=intervalSeconds*1000,completedMs=Date.parse(completedAt),previousMs=previousDueAt?Date.parse(previousDueAt):Number.NaN;
    const firstCandidate=Number.isFinite(previousMs)?previousMs+intervalMs:completedMs+intervalMs;
    const missedSlots=Math.max(0,Math.floor((completedMs-firstCandidate)/intervalMs)+1);
    return new Date(firstCandidate+missedSlots*intervalMs).toISOString();
  }
  private probe(ip: string): Promise<ProbeResult> {
    return new Promise(resolve => {
      const windows=process.platform==='win32';
      const child=spawn(windows?'ping.exe':'ping',windows?['-n','1','-w','1500',ip]:['-n','-c','1','-W','2',ip],{shell:false,windowsHide:true,stdio:'ignore'});
      this.activeChildren.add(child);
      let settled=false; const started=Date.now();
      const finish=(value:ProbeResult)=>{if(!settled){settled=true;clearTimeout(timer);clearTimeout(hardKill);this.activeChildren.delete(child);resolve(value);}};
      const timer=setTimeout(()=>{try{child.kill();}catch{/* already exited */}finish({result:'unreachable',latencyMs:null,detail:'Probe timed out.'});},2500);
      const hardKill=setTimeout(()=>{try{child.kill('SIGKILL');}catch{/* already exited */}},3000);
      child.once('error',()=>{finish({result:'error',latencyMs:null,detail:'Ping utility is unavailable or could not be started.'});});
      child.once('close',code=>{finish(code===0?{result:'reachable',latencyMs:Date.now()-started,detail:'ICMP echo reply received.'}:{result:'unreachable',latencyMs:null,detail:'No ICMP echo reply received; ICMP may be filtered.'});});
    });
  }
  /**
   * Acquire a global probe slot for one device. Returns false when the probe
   * must be skipped: the device is already being probed (overlap), the device
   * is in error backoff (scheduled runs only), or the wait queue is full.
   */
  private acquireProbeSlot(deviceId: string, respectBackoff: boolean): Promise<boolean> {
    if (this.inFlightDevices.has(deviceId)) {
      this.probeMetrics.skippedOverlap += 1;
      return Promise.resolve(false);
    }
    if (respectBackoff) {
      const backoffUntil = this.probeBackoffUntil.get(deviceId) ?? 0;
      if (Date.now() < backoffUntil) {
        this.probeMetrics.skippedBackoff += 1;
        return Promise.resolve(false);
      }
    }
    if (this.activeProbeCount >= MAX_CONCURRENT_PROBES && this.probeWaiters.length >= MAX_PROBE_QUEUE) {
      this.probeMetrics.skippedQueueFull += 1;
      return Promise.resolve(false);
    }
    const grant = (): boolean => {
      this.activeProbeCount += 1;
      this.inFlightDevices.add(deviceId);
      return true;
    };
    if (this.activeProbeCount < MAX_CONCURRENT_PROBES) return Promise.resolve(grant());
    // Claim the device while queued so a second concurrent request for the
    // same device is skipped as overlap instead of probing it twice.
    this.inFlightDevices.add(deviceId);
    return new Promise(resolve => {
      this.probeWaiters.push(() => resolve(grant()));
    });
  }
  private releaseProbeSlot(deviceId: string, result: ProbeResult): void {
    const startedAt = Date.now();
    this.probeMetrics.totalProbes += 1;
    this.probeMetrics.lastProbeFinishedAt = new Date().toISOString();
    if (result.result === 'error') {
      this.probeMetrics.probeErrors += 1;
      const consecutive = (this.consecutiveProbeErrors.get(deviceId) ?? 0) + 1;
      this.consecutiveProbeErrors.set(deviceId, consecutive);
      const backoffMs = Math.min(PROBE_ERROR_BACKOFF_MAX_MS, PROBE_ERROR_BACKOFF_BASE_MS * 2 ** (consecutive - 1));
      this.probeBackoffUntil.set(deviceId, startedAt + backoffMs);
    } else {
      this.consecutiveProbeErrors.delete(deviceId);
      this.probeBackoffUntil.delete(deviceId);
    }
    this.activeProbeCount = Math.max(0, this.activeProbeCount - 1);
    this.inFlightDevices.delete(deviceId);
    const next = this.probeWaiters.shift();
    if (next) next();
  }
  getProbeMetrics() {
    return {
      activeProbes: this.activeProbeCount,
      queuedProbes: this.probeWaiters.length,
      maxConcurrentProbes: MAX_CONCURRENT_PROBES,
      maxQueuedProbes: MAX_PROBE_QUEUE,
      totalProbes: this.probeMetrics.totalProbes,
      skippedOverlap: this.probeMetrics.skippedOverlap,
      skippedBackoff: this.probeMetrics.skippedBackoff,
      skippedQueueFull: this.probeMetrics.skippedQueueFull,
      probeErrors: this.probeMetrics.probeErrors,
      lastProbeDurationMs: this.probeMetrics.lastProbeDurationMs,
      lastProbeFinishedAt: this.probeMetrics.lastProbeFinishedAt,
    };
  }
  getSchedule() {
    const row=this.db.connection.prepare('SELECT enabled,interval_seconds,next_run_at,last_run_at,last_error FROM monitoring_schedule WHERE id=1').get() as ScheduleRow;
    return {enabled:row.enabled===1,intervalSeconds:row.interval_seconds,nextRunAt:row.next_run_at,lastRunAt:row.last_run_at,lastError:row.last_error,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone||'local'};
  }
  getRouterSchedule() {
    const row=this.db.connection.prepare('SELECT enabled,interval_seconds,next_run_at,last_run_at,last_error FROM monitoring_router_schedule WHERE id=1').get() as RouterScheduleRow;
    return {enabled:row.enabled===1,intervalSeconds:row.interval_seconds,nextRunAt:row.next_run_at,lastRunAt:row.last_run_at,lastError:row.last_error,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone||'local'};
  }
  updateRouterSchedule(enabled: unknown, intervalSeconds: unknown, actorId: string) {
    if(typeof enabled!=='boolean') throw new BadRequestException('enabled must be a boolean.');
    if(!Number.isInteger(intervalSeconds)||Number(intervalSeconds)<1||Number(intervalSeconds)>60) throw new BadRequestException('intervalSeconds must be an integer between 1 and 60.');
    const nextRun=enabled?new Date(Date.now()+Number(intervalSeconds)*1000).toISOString():null;
    this.db.connection.prepare("UPDATE monitoring_router_schedule SET enabled=?,interval_seconds=?,next_run_at=?,last_error='',updated_at=? WHERE id=1").run(enabled?1:0,Number(intervalSeconds),nextRun,new Date().toISOString());
    this.db.connection.prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)').run(randomUUID(),actorId,'monitoring.router_schedule_updated','monitoring_router_schedule','1',JSON.stringify({enabled,intervalSeconds:Number(intervalSeconds)}));
    return this.getRouterSchedule();
  }
  updateSchedule(enabled: unknown, intervalSeconds: unknown, actorId: string) {
    if(typeof enabled!=='boolean') throw new BadRequestException('enabled must be a boolean.');
    if(!Number.isInteger(intervalSeconds)||Number(intervalSeconds)<1||Number(intervalSeconds)>60) throw new BadRequestException('intervalSeconds must be an integer between 1 and 60.');
    const nextRun=enabled?new Date(Date.now()+Number(intervalSeconds)*1000).toISOString():null;
    this.db.connection.prepare("UPDATE monitoring_schedule SET enabled=?,interval_seconds=?,next_run_at=?,last_error='',updated_at=? WHERE id=1").run(enabled?1:0,Number(intervalSeconds),nextRun,new Date().toISOString());
    this.db.connection.prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)').run(randomUUID(),actorId,'monitoring.schedule_updated','monitoring_schedule','1',JSON.stringify({enabled,intervalSeconds:Number(intervalSeconds)}));
    return this.getSchedule();
  }
  private async runScheduledCheck(): Promise<void> {
    if(this.scheduledRunInProgress) return;
    const schedule=this.getSchedule();
    if(!schedule.enabled||!schedule.nextRunAt||Date.parse(schedule.nextRunAt)>Date.now()) return;
    this.scheduledRunInProgress=true;
    try {
      // Only devices with a valid management IPv4 can be measured. A single
      // malformed address must not abort the run for every other device, so
      // the filter happens here rather than inside checkRegisteredDevices.
      const rows=(this.db.connection.prepare("SELECT id,management_ip FROM devices WHERE device_type<>'router' AND management_ip<>'' ORDER BY name,id").all() as {id:string;management_ip:string}[]).filter(row=>validIpv4(row.management_ip));
      for(let offset=0;offset<rows.length;offset+=25) await this.checkRegisteredDevices(rows.slice(offset,offset+25).map(row=>row.id),null);
      const completedAt=new Date().toISOString();
      const current=this.getSchedule();
      const nextRun=current.enabled?(current.intervalSeconds!==schedule.intervalSeconds?new Date(Date.parse(completedAt)+current.intervalSeconds*1000).toISOString():this.nextScheduledRunAt(schedule.nextRunAt,current.intervalSeconds,completedAt)):null;
      this.db.connection.prepare("UPDATE monitoring_schedule SET last_run_at=?,last_error='',next_run_at=?,updated_at=? WHERE id=1").run(completedAt,nextRun,completedAt);
    } catch(error) {
      const message=error instanceof Error?error.message:'Unknown scheduled monitoring error.';
      const completedAt=new Date().toISOString();
      const current=this.getSchedule();
      const nextRun=current.enabled?(current.intervalSeconds!==schedule.intervalSeconds?new Date(Date.parse(completedAt)+current.intervalSeconds*1000).toISOString():this.nextScheduledRunAt(schedule.nextRunAt,current.intervalSeconds,completedAt)):null;
      this.db.connection.prepare('UPDATE monitoring_schedule SET last_run_at=?,last_error=?,next_run_at=?,updated_at=? WHERE id=1').run(completedAt,message.slice(0,500),nextRun,completedAt);
      this.logger.error('Scheduled ICMP monitoring run failed: '+message);
    } finally { this.scheduledRunInProgress=false; }
  }
  private async runScheduledRouterCheck(): Promise<void> {
    if(this.routerScheduledRunInProgress) return;
    const schedule=this.getRouterSchedule();
    if(!schedule.enabled||!schedule.nextRunAt||Date.parse(schedule.nextRunAt)>Date.now()) return;
    this.routerScheduledRunInProgress=true;
    try {
      const rows=this.db.connection.prepare("SELECT id,management_ip FROM devices WHERE device_type='router' AND management_ip<>'' ORDER BY name,id").all() as {id:string;management_ip:string}[];
      const valid=rows.filter(row=>validIpv4(row.management_ip));
      for(let offset=0;offset<valid.length;offset+=25) await this.checkRegisteredDevices(valid.slice(offset,offset+25).map(row=>row.id),null);
      const completedAt=new Date().toISOString();
      const current=this.getRouterSchedule();
      const nextRun=current.enabled?(current.intervalSeconds!==schedule.intervalSeconds?new Date(Date.parse(completedAt)+current.intervalSeconds*1000).toISOString():this.nextScheduledRunAt(schedule.nextRunAt,current.intervalSeconds,completedAt)):null;
      const skipped=rows.length-valid.length;
      const error=skipped?('Skipped '+skipped+' router(s) with invalid management IPv4 addresses.').slice(0,500):'';
      this.db.connection.prepare('UPDATE monitoring_router_schedule SET last_run_at=?,last_error=?,next_run_at=?,updated_at=? WHERE id=1').run(completedAt,error,nextRun,completedAt);
    } catch(error) {
      const message=error instanceof Error?error.message:'Unknown scheduled router monitoring error.';
      const completedAt=new Date().toISOString();
      const current=this.getRouterSchedule();
      const nextRun=current.enabled?(current.intervalSeconds!==schedule.intervalSeconds?new Date(Date.parse(completedAt)+current.intervalSeconds*1000).toISOString():this.nextScheduledRunAt(schedule.nextRunAt,current.intervalSeconds,completedAt)):null;
      this.db.connection.prepare('UPDATE monitoring_router_schedule SET last_run_at=?,last_error=?,next_run_at=?,updated_at=? WHERE id=1').run(completedAt,message.slice(0,500),nextRun,completedAt);
      this.logger.error('Scheduled router monitoring run failed: '+message);
    } finally { this.routerScheduledRunInProgress=false; }
  }
  getHistoryRetention() { const row=this.db.connection.prepare('SELECT days FROM monitoring_settings WHERE id=1').get() as HistoryRetentionRow; return {days:row.days,allowedDays:allowedHistoryDays}; }
  updateHistoryRetention(days:unknown,actorId:string) { if(!Number.isInteger(days)||Number(days)<1||Number(days)>30)throw new BadRequestException('days must be an integer between 1 and 30.');this.db.connection.prepare('UPDATE monitoring_settings SET days=?,updated_at=? WHERE id=1').run(Number(days),new Date().toISOString());const cutoff=new Date(Date.now()-Number(days)*86_400_000).toISOString();this.db.connection.prepare('DELETE FROM monitoring_router_history WHERE checked_at<?').run(cutoff);this.db.connection.prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)').run(randomUUID(),actorId,'monitoring.history_retention_updated','monitoring_settings','1',JSON.stringify({days:Number(days)}));return this.getHistoryRetention(); }
  listRouterHistory(deviceId:string,daysValue:unknown,afterValue?:unknown) { const days=daysValue===undefined?this.getHistoryRetention().days:Number(daysValue);if(!Number.isInteger(days)||days<1||days>30)throw new BadRequestException('days must be an integer between 1 and 30.');if(!this.db.connection.prepare("SELECT id FROM devices WHERE id=? AND device_type='router'").get(deviceId))throw new NotFoundException('Registered router was not found.');const cutoff=new Date(Date.now()-days*86_400_000).toISOString();if(afterValue!==undefined){if(typeof afterValue!=='string'||!Number.isFinite(Date.parse(afterValue)))throw new BadRequestException('after must be a valid ISO timestamp.');return this.db.connection.prepare('SELECT id,device_id,result,latency_ms,checked_at,detail FROM monitoring_router_history WHERE device_id=? AND checked_at>=? AND checked_at>? ORDER BY checked_at ASC,id ASC').all(deviceId,cutoff,afterValue);}return this.db.connection.prepare('SELECT id,device_id,result,latency_ms,checked_at,detail FROM monitoring_router_history WHERE device_id=? AND checked_at>=? ORDER BY checked_at ASC,id ASC').all(deviceId,cutoff); }
  listLatest() {
    return this.db.connection.prepare('SELECT m.device_id,d.name AS device_name,d.management_ip,b.name AS branch_name,m.result,m.latency_ms,m.checked_at,m.detail FROM monitoring_checks m JOIN devices d ON d.id=m.device_id JOIN branches b ON b.id=d.branch_id ORDER BY m.checked_at DESC,b.name,d.name').all();
  }
  /**
   * Single batched dashboard payload: latest results, both schedules,
   * retention, per-router history (full or incremental via `after`) and
   * probe metrics. Replaces the former per-router, per-second polling so
   * the dashboard stays within the API throttle budget. This endpoint is
   * read-only and never launches ICMP probes.
   */
  getDashboard(daysValue?: unknown, afterValue?: unknown) {
    const retention=this.getHistoryRetention();
    const days=daysValue===undefined?retention.days:Number(daysValue);
    if(!Number.isInteger(days)||days<1||days>30) throw new BadRequestException('days must be an integer between 1 and 30.');
    let after: string | undefined;
    if(afterValue!==undefined){
      if(typeof afterValue!=='string'||!Number.isFinite(Date.parse(afterValue))) throw new BadRequestException('after must be a valid ISO timestamp.');
      after=afterValue;
    }
    const cutoff=new Date(Date.now()-days*86_400_000).toISOString();
    const routers=this.db.connection.prepare("SELECT id FROM devices WHERE device_type='router' AND management_ip<>'' ORDER BY name,id").all() as {id:string}[];
    const routerHistory: Record<string, HistorySample[]> = {};
    for(const router of routers){
      const rows=after===undefined
        ? this.db.connection.prepare('SELECT id,device_id,result,latency_ms,checked_at,detail FROM monitoring_router_history WHERE device_id=? AND checked_at>=? ORDER BY checked_at DESC,id DESC LIMIT ?').all(router.id,cutoff,DASHBOARD_HISTORY_SAMPLE_CAP) as HistorySample[]
        : this.db.connection.prepare('SELECT id,device_id,result,latency_ms,checked_at,detail FROM monitoring_router_history WHERE device_id=? AND checked_at>=? AND checked_at>=? ORDER BY checked_at DESC,id DESC LIMIT ?').all(router.id,cutoff,after,DASHBOARD_HISTORY_SAMPLE_CAP) as HistorySample[];
      routerHistory[router.id]=rows.reverse();
    }
    return {
      serverTime: new Date().toISOString(),
      latest: this.listLatest(),
      schedules: { router: this.getRouterSchedule(), nonRouter: this.getSchedule() },
      retentionDays: retention.days,
      routerHistory,
      probeMetrics: this.getProbeMetrics(),
    };
  }
  async checkRegisteredDevices(deviceIds: unknown, actorId: string | null) {
    let rows: {id:string;name:string;management_ip:string;device_type:string}[]
    if(deviceIds===undefined) rows=this.db.connection.prepare("SELECT id,name,management_ip,device_type FROM devices WHERE management_ip<>'' ORDER BY name").all() as typeof rows;
    else {
      if(!Array.isArray(deviceIds)||deviceIds.length<1||deviceIds.length>25||deviceIds.some(id=>typeof id!=='string'||!/^[0-9a-f-]{36}$/i.test(id))) throw new BadRequestException('deviceIds must contain between 1 and 25 valid device IDs.');
      const ids=[...new Set(deviceIds as string[])], marks=ids.map(()=>'?').join(',');
      rows=this.db.connection.prepare('SELECT id,name,management_ip,device_type FROM devices WHERE id IN ('+marks+') ORDER BY name').all(...ids) as typeof rows;
      if(rows.length!==ids.length) throw new NotFoundException('One or more selected devices were not found.');
    }
    if(!rows.length)return {checked:0,skipped:0,results:[],message:'No registered devices have a management IP address.'};
    if(rows.length>25)throw new BadRequestException('A single ICMP run is limited to 25 registered devices. Select a smaller group.');
    const invalid=rows.find(row=>!validIpv4(row.management_ip));
    if(invalid)throw new BadRequestException('Device '+invalid.name+' has an invalid IPv4 management address; correct its inventory record before checking.');
    // Manual operator checks bypass error backoff; scheduled runs respect it.
    // Overlap de-duplication always applies so a device is never probed by
    // two runs (manual, router schedule, non-router schedule) at once.
    const respectBackoff = actorId === null;
    const results:Record<string,unknown>[]=[];
    let skipped=0;
    await Promise.all(rows.map(async row => {
      const acquired=await this.acquireProbeSlot(row.id,respectBackoff);
      if(!acquired){ skipped+=1; return; }
      const startedAt=Date.now();
      try {
        const probe=await this.probe(row.management_ip);
        this.probeMetrics.lastProbeDurationMs=Date.now()-startedAt;
        this.releaseProbeSlot(row.id,probe);
        const checkedAt=new Date().toISOString();
        this.db.connection.transaction(()=>{
          this.db.connection.prepare("INSERT INTO monitoring_checks(device_id,result,latency_ms,checked_at,detail) VALUES(?,?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET result=excluded.result,latency_ms=excluded.latency_ms,checked_at=excluded.checked_at,detail=excluded.detail").run(row.id,probe.result,probe.latencyMs,checkedAt,probe.detail);
          if(row.device_type==='router'){this.db.connection.prepare('INSERT INTO monitoring_router_history(device_id,result,latency_ms,checked_at,detail) VALUES(?,?,?,?,?)').run(row.id,probe.result,probe.latencyMs,checkedAt,probe.detail);const cutoff=new Date(Date.now()-this.getHistoryRetention().days*86_400_000).toISOString();this.db.connection.prepare('DELETE FROM monitoring_router_history WHERE checked_at<?').run(cutoff);}
          // The probe owns the inventory status. 'maintenance' is an explicit
          // operator pin, so it is the one value a measurement must not
          // overwrite; every other device follows its latest result.
          this.db.connection.prepare("UPDATE devices SET status=?,last_checked_at=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status<>'maintenance'").run(statusForProbeResult(probe.result),checkedAt,row.id);
          this.db.connection.prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)').run(randomUUID(),actorId,actorId?'monitoring.icmp_checked':'monitoring.icmp_scheduled','device',row.id,JSON.stringify({result:probe.result,latencyMs:probe.latencyMs,status:statusForProbeResult(probe.result)}));
        })();
        results.push({deviceId:row.id,deviceName:row.name,ipAddress:row.management_ip,result:probe.result,latencyMs:probe.latencyMs,checkedAt,detail:probe.detail});
      } catch(error) {
        this.releaseProbeSlot(row.id,{result:'error',latencyMs:null,detail:'Probe execution failed.'});
        throw error;
      }
    }));
    results.sort((a,b)=>String(a.deviceName).localeCompare(String(b.deviceName)));
    return {checked:results.length,skipped,results};
  }
}
