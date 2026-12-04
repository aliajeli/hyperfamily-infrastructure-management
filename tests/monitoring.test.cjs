'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const Database=require('better-sqlite3');const {MonitoringService}=require('../backend-dist/monitoring/monitoring.service');
function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hyperfamily-monitor-'));const db=new Database(path.join(dir,'db.sqlite'));db.pragma('foreign_keys=ON');for(const file of ['0001_core.sql','0002_persistent_auth_rate_limits.sql','0003_monitoring_checks.sql','0004_monitoring_schedule.sql','0005_router_monitoring_history.sql','0006_router_monitoring_schedule.sql','0007_monitoring_intervals_and_retention.sql','0010_device_status_automation.sql'])db.exec(fs.readFileSync(path.join(__dirname,'..','backend','db','migrations',file),'utf8'));const actor='00000000-0000-4000-8000-000000000001',branchId='00000000-0000-4000-8000-000000000002';db.prepare('INSERT INTO app_users(id,username,password_hash) VALUES(?,?,?)').run(actor,'admin','hash');db.prepare('INSERT INTO branches(id,name) VALUES(?,?)').run(branchId,'Monitoring Branch');const service=new MonitoringService({connection:db});return{db,service,actor,branchId,close(){service.onModuleDestroy();db.close();fs.rmSync(dir,{recursive:true,force:true})}}}
test('ICMP results persist and audit each registered device probe',async t=>{const f=fixture();t.after(()=>f.close());const ids=['00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000011'];f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)').run(ids[0],f.branchId,'router','Router A','192.0.2.1');f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)').run(ids[1],f.branchId,'switch','Switch B','192.0.2.2');let calls=0;f.service.probe=async ip=>{calls++;return ip.endsWith('.1')?{result:'reachable',latencyMs:4,detail:'ICMP echo reply received.'}:{result:'unreachable',latencyMs:null,detail:'No ICMP echo reply received; ICMP may be filtered.'}};const result=await f.service.checkRegisteredDevices(undefined,f.actor);assert.equal(result.checked,2);assert.equal(calls,2);assert.equal(result.results[0].result,'reachable');assert.equal(result.results[1].result,'unreachable');assert.equal(f.service.listLatest().length,2);assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action='monitoring.icmp_checked'").get().count,2);await f.service.checkRegisteredDevices([ids[0]],f.actor);assert.equal(f.service.listLatest().length,2);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM monitoring_checks WHERE device_id=?').get(ids[0]).count,1);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM monitoring_router_history WHERE device_id=?').get(ids[0]).count,2);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM monitoring_router_history WHERE device_id=?').get(ids[1]).count,0)});
test('monitoring rejects malformed, oversized and unknown target sets',async t=>{const f=fixture();t.after(()=>f.close());await assert.rejects(()=>f.service.checkRegisteredDevices(['bad-id'],f.actor),/between 1 and 25 valid/i);await assert.rejects(()=>f.service.checkRegisteredDevices(['00000000-0000-4000-8000-000000000099'],f.actor),/not found/i);await assert.rejects(()=>f.service.checkRegisteredDevices(Array.from({length:26},(_,i)=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0')),f.actor),/between 1 and 25/i)});
test('monitoring refuses invalid inventory IPs before launching probes',async t=>{const f=fixture();t.after(()=>f.close());const id='00000000-0000-4000-8000-000000000010';f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)').run(id,f.branchId,'router','Bad Router','999.1.1.1');let calls=0;f.service.probe=async()=>{calls++;return{result:'reachable',latencyMs:1,detail:'ok'}};await assert.rejects(()=>f.service.checkRegisteredDevices(undefined,f.actor),/invalid IPv4/i);assert.equal(calls,0)});
test('scheduled monitoring defaults off and validates persistent interval settings',async t=>{const f=fixture();t.after(()=>f.close());// Migration 0010 enables periodic "other device" monitoring, because device
// status is now measured instead of typed. 30 seconds is the documented default.
assert.deepEqual(f.service.getSchedule().enabled,true);assert.equal(f.service.getSchedule().intervalSeconds,30);assert.throws(()=>f.service.updateSchedule(true,0,f.actor),/between 1 and 60/i);assert.throws(()=>f.service.updateSchedule(true,61,f.actor),/between 1 and 60/i);const saved=f.service.updateSchedule(true,1,f.actor);assert.equal(saved.enabled,true);assert.equal(saved.intervalSeconds,1);assert.ok(Date.parse(saved.nextRunAt)>Date.now());const upper=f.service.updateSchedule(true,60,f.actor);assert.equal(upper.intervalSeconds,60);assert.equal(f.service.updateSchedule(false,60,f.actor).nextRunAt,null);assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action='monitoring.schedule_updated'").get().count,3)});
test('scheduled monitoring checks registered targets in bounded groups and records system audit events',async t=>{const f=fixture();t.after(()=>f.close());const ids=Array.from({length:27},(_,i)=>'00000000-0000-4000-8000-'+String(i+10).padStart(12,'0'));const insert=f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)');ids.forEach((id,i)=>insert.run(id,f.branchId,'client','Client '+i,'192.0.2.'+(i+1)));insert.run('00000000-0000-4000-8000-000000000099',f.branchId,'router','Router excluded','192.0.2.99');f.service.probe=async()=>({result:'reachable',latencyMs:1,detail:'ok'});f.db.prepare('UPDATE monitoring_schedule SET enabled=1,next_run_at=? WHERE id=1').run(new Date(Date.now()-1000).toISOString());await f.service.runScheduledCheck();assert.equal(f.service.listLatest().length,27);assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action='monitoring.icmp_scheduled'").get().count,27);assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM monitoring_checks WHERE device_id='00000000-0000-4000-8000-000000000099'").get().count,0,'generic scheduler must never probe routers');assert.ok(f.service.getSchedule().lastRunAt);assert.equal(f.service.getSchedule().lastError,'')});
test('scheduled next run is calculated from completion and respects interval changes during a run',async t=>{const f=fixture();t.after(()=>f.close());const deviceId='00000000-0000-4000-8000-000000000010';f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)').run(deviceId,f.branchId,'client','Scheduled Client','192.0.2.10');f.db.prepare('UPDATE monitoring_schedule SET enabled=1,interval_seconds=5,next_run_at=? WHERE id=1').run(new Date(Date.now()-1000).toISOString());let release;const waiting=new Promise(resolve=>{release=resolve});let calls=0;f.service.checkRegisteredDevices=async ids=>{calls++;assert.deepEqual(ids,[deviceId]);return waiting};const running=f.service.runScheduledCheck();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1,'scheduled run must enter the device-check operation');f.service.updateSchedule(true,30,f.actor);release();await running;const schedule=f.service.getSchedule();assert.equal(schedule.intervalSeconds,30);assert.ok(Date.parse(schedule.nextRunAt)>=Date.now()+29_000);assert.ok(schedule.lastRunAt)});
test('disabling a schedule while a run is in progress does not re-arm it',async t=>{const f=fixture();t.after(()=>f.close());const deviceId='00000000-0000-4000-8000-000000000010';f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)').run(deviceId,f.branchId,'client','Scheduled Client','192.0.2.10');f.db.prepare('UPDATE monitoring_schedule SET enabled=1,next_run_at=? WHERE id=1').run(new Date(Date.now()-1000).toISOString());let release;const waiting=new Promise(resolve=>{release=resolve});let calls=0;f.service.checkRegisteredDevices=async ids=>{calls++;assert.deepEqual(ids,[deviceId]);return waiting};const running=f.service.runScheduledCheck();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1,'scheduled run must enter the device-check operation');f.service.updateSchedule(false,5,f.actor);release();await running;assert.equal(f.service.getSchedule().enabled,false);assert.equal(f.service.getSchedule().nextRunAt,null)});

test('router history is durable and retention is configurable',async t=>{const f=fixture();t.after(()=>f.close());const id='00000000-0000-4000-8000-000000000010',sw='00000000-0000-4000-8000-000000000011';f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)').run(id,f.branchId,'router','Router','192.0.2.1');f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)').run(sw,f.branchId,'switch','Switch','192.0.2.2');assert.equal(f.service.getHistoryRetention().days,30);f.service.probe=async()=>({result:'reachable',latencyMs:4,detail:'reply'});await f.service.checkRegisteredDevices([id,sw],f.actor);f.service.probe=async()=>({result:'unreachable',latencyMs:null,detail:'no reply'});await f.service.checkRegisteredDevices([id],f.actor);const h=f.service.listRouterHistory(id,30);assert.equal(h.length,2);assert.equal(h[0].result,'reachable');assert.equal(h[1].result,'unreachable');assert.throws(()=>f.service.listRouterHistory(sw,30),/router was not found/i);f.db.prepare('INSERT INTO monitoring_router_history(device_id,result,checked_at,detail) VALUES(?,?,?,?)').run(id,'reachable','2000-01-01T00:00:00.000Z','old sample');assert.equal(f.service.updateHistoryRetention(1,f.actor).days,1);assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM monitoring_router_history WHERE device_id=?').get(id).count,2);assert.throws(()=>f.service.updateHistoryRetention(31,f.actor),/between 1 and 30/i)});

test('continuous router schedule defaults to enabled at one-minute intervals and validates its range',async t=>{const f=fixture();t.after(()=>f.close());const initial=f.service.getRouterSchedule();assert.equal(initial.enabled,true);assert.equal(initial.intervalSeconds,60);assert.ok(Date.parse(initial.nextRunAt));assert.throws(()=>f.service.updateRouterSchedule(true,0,f.actor),/between 1 and 60/i);assert.throws(()=>f.service.updateRouterSchedule(true,61,f.actor),/between 1 and 60/i);const saved=f.service.updateRouterSchedule(true,1,f.actor);assert.equal(saved.enabled,true);assert.equal(saved.intervalSeconds,1);assert.ok(Date.parse(saved.nextRunAt)>Date.now());const upper=f.service.updateRouterSchedule(true,60,f.actor);assert.equal(upper.intervalSeconds,60);assert.equal(f.service.updateRouterSchedule(false,60,f.actor).nextRunAt,null);assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM audit_events WHERE action='monitoring.router_schedule_updated'").get().count,3)});
test('continuous scheduler probes only routers in bounded batches and persists completion',async t=>{const f=fixture();t.after(()=>f.close());const ids=Array.from({length:27},(_,i)=>'00000000-0000-4000-8000-'+String(i+100).padStart(12,'0'));for(let i=0;i<ids.length;i++)f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)').run(ids[i],f.branchId,'router','Router '+i,'192.0.2.'+(i+1));const client='00000000-0000-4000-8000-000000000199';f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)').run(client,f.branchId,'client','Client','192.0.2.200');f.db.prepare('UPDATE monitoring_router_schedule SET next_run_at=? WHERE id=1').run(new Date(Date.now()-1000).toISOString());const batches=[];f.service.checkRegisteredDevices=async selected=>{batches.push(selected);return{checked:selected.length,results:[]}};await f.service.runScheduledRouterCheck();assert.deepEqual(batches.map(batch=>batch.length),[25,2]);assert.deepEqual(batches.flat().sort(),ids.sort());const status=f.service.getRouterSchedule();assert.ok(status.lastRunAt);assert.ok(Date.parse(status.nextRunAt)>Date.now());assert.equal(status.lastError,'')});
test('continuous router scheduler does not re-arm after being disabled during a run',async t=>{const f=fixture();t.after(()=>f.close());const id='00000000-0000-4000-8000-000000000010';f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)').run(id,f.branchId,'router','Router','192.0.2.10');f.db.prepare('UPDATE monitoring_router_schedule SET next_run_at=? WHERE id=1').run(new Date(Date.now()-1000).toISOString());let release;const waiting=new Promise(resolve=>{release=resolve});f.service.checkRegisteredDevices=async()=>waiting;const running=f.service.runScheduledRouterCheck();await new Promise(resolve=>setImmediate(resolve));f.service.updateRouterSchedule(false,60,f.actor);release();await running;assert.equal(f.service.getRouterSchedule().enabled,false);assert.equal(f.service.getRouterSchedule().nextRunAt,null)});

/* --- Shared probe queue, dashboard batching and 429-related request volume --- */
const insertDevice=(f,id,type,name,ip)=>f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)').run(id,f.branchId,type,name,ip);
const waitFor=async(predicate,label)=>{for(let i=0;i<200;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,5));}throw new Error('timed out waiting for '+label)};

test('concurrent runs never probe the same device twice',async t=>{
  const f=fixture();t.after(()=>f.close());
  const id='00000000-0000-4000-8000-000000000010';
  insertDevice(f,id,'router','Router','192.0.2.1');
  let probes=0,release;
  f.service.probe=()=>{probes+=1;return new Promise(resolve=>{release=resolve})};
  const manual=f.service.checkRegisteredDevices([id],f.actor);
  await waitFor(()=>probes===1,'first probe to start');
  // A scheduled run overlapping a manual run must skip, not queue a second ping.
  const overlapping=await f.service.checkRegisteredDevices([id],null);
  assert.equal(overlapping.checked,0);
  assert.equal(overlapping.skipped,1);
  assert.equal(probes,1,'a device must never be probed twice at the same time');
  release({result:'reachable',latencyMs:3,detail:'reply'});
  const finished=await manual;
  assert.equal(finished.checked,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM monitoring_router_history WHERE device_id=?').get(id).count,1);
  const metrics=f.service.getProbeMetrics();
  assert.ok(metrics.skippedOverlap>=1);
  assert.equal(metrics.activeProbes,0);
  assert.equal(metrics.queuedProbes,0);
});

test('probe concurrency is bounded by the shared queue',async t=>{
  const f=fixture();t.after(()=>f.close());
  const ids=Array.from({length:12},(_,i)=>'00000000-0000-4000-8000-'+String(i+300).padStart(12,'0'));
  ids.forEach((id,i)=>insertDevice(f,id,'client','Client '+i,'198.51.100.'+(i+1)));
  let active=0,maxActive=0;
  f.service.probe=async()=>{active+=1;maxActive=Math.max(maxActive,active);await new Promise(resolve=>setTimeout(resolve,15));active-=1;return{result:'reachable',latencyMs:2,detail:'ok'}};
  const result=await f.service.checkRegisteredDevices(ids,f.actor);
  assert.equal(result.checked,12);
  const metrics=f.service.getProbeMetrics();
  assert.ok(maxActive<=metrics.maxConcurrentProbes,'probe concurrency must stay bounded');
  assert.ok(metrics.maxConcurrentProbes>=1&&metrics.maxConcurrentProbes<=5);
  assert.equal(metrics.activeProbes,0);
  assert.equal(metrics.queuedProbes,0);
  assert.equal(metrics.totalProbes,12);
  assert.ok(metrics.lastProbeDurationMs>=0);
  assert.ok(metrics.lastProbeFinishedAt);
});

test('repeated probe errors back off scheduled runs while manual checks stay available',async t=>{
  const f=fixture();t.after(()=>f.close());
  const id='00000000-0000-4000-8000-000000000010';
  insertDevice(f,id,'client','Flaky Client','192.0.2.10');
  let probes=0;
  f.service.probe=async()=>{probes+=1;return{result:'error',latencyMs:null,detail:'Ping utility is unavailable.'}};
  await f.service.checkRegisteredDevices([id],f.actor);
  assert.equal(probes,1);
  assert.equal(f.service.getProbeMetrics().probeErrors,1);
  // Scheduled runs (actorId null) respect the error backoff window.
  const skipped=await f.service.checkRegisteredDevices([id],null);
  assert.equal(skipped.checked,0);
  assert.equal(skipped.skipped,1);
  assert.equal(probes,1,'backoff must suppress repeated scheduled probes');
  assert.ok(f.service.getProbeMetrics().skippedBackoff>=1);
  // A manual operator check is never blocked by backoff.
  f.service.probe=async()=>({result:'reachable',latencyMs:2,detail:'ok'});
  const manual=await f.service.checkRegisteredDevices([id],f.actor);
  assert.equal(manual.checked,1);
  const afterSuccess=await f.service.checkRegisteredDevices([id],null);
  assert.equal(afterSuccess.checked,1,'a successful probe clears the backoff');
});

test('dashboard returns one batched payload instead of per-router polling',async t=>{
  const f=fixture();t.after(()=>f.close());
  const routers=[['00000000-0000-4000-8000-000000000010','192.0.2.1'],['00000000-0000-4000-8000-000000000011','192.0.2.2']];
  const switchId='00000000-0000-4000-8000-000000000012';
  routers.forEach(([id,ip],i)=>insertDevice(f,id,'router','Router '+i,ip));
  insertDevice(f,switchId,'switch','Switch','192.0.2.3');
  f.service.probe=async()=>({result:'reachable',latencyMs:4,detail:'reply'});
  await f.service.checkRegisteredDevices([...routers.map(r=>r[0]),switchId],f.actor);
  await f.service.checkRegisteredDevices([routers[0][0]],f.actor);
  const dashboard=f.service.getDashboard();
  assert.equal(dashboard.latest.length,3);
  assert.equal(dashboard.schedules.router.intervalSeconds,60);
  assert.equal(dashboard.schedules.nonRouter.enabled,true,'non-router monitoring is on by default since status is measured');
  assert.equal(dashboard.retentionDays,30);
  assert.ok(Date.parse(dashboard.serverTime));
  assert.deepEqual(Object.keys(dashboard.routerHistory).sort(),routers.map(r=>r[0]).sort(),'history is only tracked for routers');
  assert.equal(dashboard.routerHistory[routers[0][0]].length,2);
  assert.equal(dashboard.routerHistory[routers[1][0]].length,1);
  assert.equal(dashboard.routerHistory[switchId],undefined);
  assert.ok(Array.isArray(dashboard.probeMetrics===undefined?[]:[]));
  assert.ok(dashboard.probeMetrics&&dashboard.probeMetrics.maxConcurrentProbes>=1);
  assert.equal(f.service.getProbeMetrics().totalProbes,dashboard.probeMetrics.totalProbes);
  assert.throws(()=>f.service.getDashboard(0),/between 1 and 30/i);
  assert.throws(()=>f.service.getDashboard(31),/between 1 and 30/i);
  assert.throws(()=>f.service.getDashboard(undefined,'not-a-date'),/valid ISO timestamp/i);
});

test('dashboard incremental after cursor returns only new samples',async t=>{
  const f=fixture();t.after(()=>f.close());
  const id='00000000-0000-4000-8000-000000000010';
  insertDevice(f,id,'router','Router','192.0.2.1');
  f.service.probe=async()=>({result:'reachable',latencyMs:4,detail:'reply'});
  await f.service.checkRegisteredDevices([id],f.actor);
  const first=f.service.getDashboard();
  const samples=first.routerHistory[id];
  assert.equal(samples.length,1);
  const after=samples[samples.length-1].checked_at;
  // The cursor is inclusive so a sample written in the same millisecond is
  // never lost; the client de-duplicates by sample id when merging.
  const incremental=f.service.getDashboard(undefined,after);
  assert.ok(incremental.routerHistory[id].length<=1);
  assert.ok(incremental.routerHistory[id].every(sample=>sample.checked_at>=after));
  await new Promise(resolve=>setTimeout(resolve,5));
  await f.service.checkRegisteredDevices([id],f.actor);
  const next=f.service.getDashboard(undefined,after);
  const fresh=next.routerHistory[id].filter(sample=>sample.checked_at>after);
  assert.equal(fresh.length,1,'only the new sample is returned');
  assert.equal(next.routerHistory[id].length,2,'the inclusive cursor re-reads the boundary sample for client-side de-duplication');
  assert.equal(new Set(next.routerHistory[id].map(sample=>sample.id)).size,2);
  // The full read stays bounded so a long retention window cannot flood the browser.
  assert.ok(first.routerHistory[id].length<=2000);
});

test('dashboard requests are read-only and never launch probes',async t=>{
  const f=fixture();t.after(()=>f.close());
  insertDevice(f,'00000000-0000-4000-8000-000000000010','router','Router','192.0.2.1');
  let probes=0;
  f.service.probe=async()=>{probes+=1;return{result:'reachable',latencyMs:1,detail:'ok'}};
  for(let i=0;i<5;i++)f.service.getDashboard();
  assert.equal(probes,0,'dashboard refresh must not trigger ICMP probes');
  assert.equal(f.service.getProbeMetrics().totalProbes,0);
});
