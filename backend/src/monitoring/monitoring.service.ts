import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
type ProbeResult = { result: 'reachable' | 'unreachable' | 'error'; latencyMs: number | null; detail: string };
const validIpv4 = (value: string): boolean => { const p=value.split('.'); return p.length===4 && p.every(x=>/^\d{1,3}$/.test(x)&&Number(x)>=0&&Number(x)<=255); };
@Injectable()
export class MonitoringService {
  constructor(private readonly db: DatabaseService) {}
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
  listLatest() {
    return this.db.connection.prepare('SELECT m.device_id,d.name AS device_name,d.management_ip,b.name AS branch_name,m.result,m.latency_ms,m.checked_at,m.detail FROM monitoring_checks m JOIN devices d ON d.id=m.device_id JOIN branches b ON b.id=d.branch_id ORDER BY m.checked_at DESC,b.name,d.name').all();
  }
  async checkRegisteredDevices(deviceIds: unknown, actorId: string) {
    let rows: {id:string;name:string;management_ip:string}[];
    if(deviceIds===undefined) rows=this.db.connection.prepare("SELECT id,name,management_ip FROM devices WHERE management_ip<>'' ORDER BY name").all() as typeof rows;
    else {
      if(!Array.isArray(deviceIds)||deviceIds.length<1||deviceIds.length>25||deviceIds.some(id=>typeof id!=='string'||!/^[0-9a-f-]{36}$/i.test(id))) throw new BadRequestException('deviceIds must contain between 1 and 25 valid device IDs.');
      const ids=[...new Set(deviceIds as string[])], marks=ids.map(()=>'?').join(',');
      rows=this.db.connection.prepare('SELECT id,name,management_ip FROM devices WHERE id IN ('+marks+') ORDER BY name').all(...ids) as typeof rows;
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
          this.db.connection.prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)').run(randomUUID(),actorId,'monitoring.icmp_checked','device',row.id,JSON.stringify({result:probe.result,latencyMs:probe.latencyMs}));
        })();
        results.push({deviceId:row.id,deviceName:row.name,ipAddress:row.management_ip,result:probe.result,latencyMs:probe.latencyMs,checkedAt,detail:probe.detail});
      }
    }
    return {checked:results.length,results};
  }
}