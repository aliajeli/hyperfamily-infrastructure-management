import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
type ProbeResult = { result: 'reachable' | 'unreachable' | 'error'; latencyMs: number | null; detail: string };
type ScheduleRow = { enabled: number; interval_seconds: number; next_run_at: string | null; last_run_at: string | null; last_error: string };
type HistoryRetentionRow = { days: number };
type RouterScheduleRow = { enabled:number; interval_seconds:number; next_run_at:string|null; last_run_at:string|null; last_error:string };
const allowedHistoryDays = Array.from({ length: 30 }, (_, index) => index + 1);
const validIpv4 = (value: string): boolean => { const p=value.split('.'); return p.length===4 && p.every(x=>/^\d{1,3}$/.test(x)&&Number(x)>=0&&Number(x)<=255); };
@Injectable()
export class MonitoringService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MonitoringService.name);
  private scheduler?: NodeJS.Timeout;
  private scheduledRunInProgress = false;
  private routerScheduledRunInProgress = false;
  constructor(private readonly db: DatabaseService) {}
  onModuleInit(): void {
    this.scheduler = setInterval(() => { void this.runScheduledCheck().catch(error => this.logger.error('Scheduled ICMP monitoring failed.', error instanceof Error ? error.stack : undefined)); void this.runScheduledRouterCheck().catch(error => this.logger.error('Scheduled router monitoring failed.', error instanceof Error ? error.stack : undefined)); }, 250);
    this.scheduler.unref?.();
  }
  onModuleDestroy(): void { if (this.scheduler) clearInterval(this.scheduler); this.scheduler = undefined; }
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
      let settled=false; const started=Date.now();
      const finish=(value:ProbeResult)=>{if(!settled){settled=true;resolve(value);}};
      const timer=setTimeout(()=>{child.kill();finish({result:'unreachable',latencyMs:null,detail:'Probe timed out.'});},2500);
      child.once('error',()=>{clearTimeout(timer);finish({result:'error',latencyMs:null,detail:'Ping utility is unavailable or could not be started.'});});
      child.once('close',code=>{clearTimeout(timer);finish(code===0?{result:'reachable',latencyMs:Date.now()-started,detail:'ICMP echo reply received.'}:{result:'unreachable',latencyMs:null,detail:'No ICMP echo reply received; ICMP may be filtered.'});});
    });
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
      const rows=this.db.connection.prepare("SELECT id FROM devices WHERE device_type<>'router' AND management_ip<>'' ORDER BY name,id").all() as {id:string}[];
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
  async checkRegisteredDevices(deviceIds: unknown, actorId: string | null) {
    let rows: {id:string;name:string;management_ip:string;device_type:string}[]
    if(deviceIds===undefined) rows=this.db.connection.prepare("SELECT id,name,management_ip,device_type FROM devices WHERE management_ip<>'' ORDER BY name").all() as typeof rows;
    else {
      if(!Array.isArray(deviceIds)||deviceIds.length<1||deviceIds.length>25||deviceIds.some(id=>typeof id!=='string'||!/^[0-9a-f-]{36}$/i.test(id))) throw new BadRequestException('deviceIds must contain between 1 and 25 valid device IDs.');
      const ids=[...new Set(deviceIds as string[])], marks=ids.map(()=>'?').join(',');
      rows=this.db.connection.prepare('SELECT id,name,management_ip,device_type FROM devices WHERE id IN ('+marks+') ORDER BY name').all(...ids) as typeof rows;
      if(rows.length!==ids.length) throw new NotFoundException('One or more selected devices were not found.');
    }
    if(!rows.length)return {checked:0,results:[],message:'No registered devices have a management IP address.'};
    if(rows.length>25)throw new BadRequestException('A single ICMP run is limited to 25 registered devices. Select a smaller group.');
    const invalid=rows.find(row=>!validIpv4(row.management_ip));
    if(invalid)throw new BadRequestException('Device '+invalid.name+' has an invalid IPv4 management address; correct its inventory record before checking.');
    const results:Record<string,unknown>[]=[];
    for(let offset=0;offset<rows.length;offset+=5){
      const batch=rows.slice(offset,offset+5);
      const batchResults=await Promise.all(batch.map(async row=>({row,probe:await this.probe(row.management_ip)})));
      for(const {row,probe} of batchResults){
        const checkedAt=new Date().toISOString();
        this.db.connection.transaction(()=>{
          this.db.connection.prepare("INSERT INTO monitoring_checks(device_id,result,latency_ms,checked_at,detail) VALUES(?,?,?,?,?) ON CONFLICT(device_id) DO UPDATE SET result=excluded.result,latency_ms=excluded.latency_ms,checked_at=excluded.checked_at,detail=excluded.detail").run(row.id,probe.result,probe.latencyMs,checkedAt,probe.detail);
          if(row.device_type==='router'){this.db.connection.prepare('INSERT INTO monitoring_router_history(device_id,result,latency_ms,checked_at,detail) VALUES(?,?,?,?,?)').run(row.id,probe.result,probe.latencyMs,checkedAt,probe.detail);const cutoff=new Date(Date.now()-this.getHistoryRetention().days*86_400_000).toISOString();this.db.connection.prepare('DELETE FROM monitoring_router_history WHERE checked_at<?').run(cutoff);}
          this.db.connection.prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)').run(randomUUID(),actorId,actorId?'monitoring.icmp_checked':'monitoring.icmp_scheduled','device',row.id,JSON.stringify({result:probe.result,latencyMs:probe.latencyMs}));
        })();
        results.push({deviceId:row.id,deviceName:row.name,ipAddress:row.management_ip,result:probe.result,latencyMs:probe.latencyMs,checkedAt,detail:probe.detail});
      }
    }
    return {checked:results.length,results};
  }
}
