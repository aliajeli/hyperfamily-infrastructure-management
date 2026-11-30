const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const Database=require('better-sqlite3');
const {InventoryMutationService}=require('../backend-dist/inventory/inventory.mutations');

function fixture(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hf-mutations-'));
 const db=new Database(path.join(dir,'test.sqlite'));
 db.pragma('foreign_keys=ON');
 db.exec(fs.readFileSync(path.join(__dirname,'..','backend','db','migrations','0001_core.sql'),'utf8'));
 const actor='00000000-0000-4000-8000-000000000001';
 db.prepare('INSERT INTO app_users(id,username,password_hash) VALUES(?,?,?)').run(actor,'admin','hash');
 const branch='00000000-0000-4000-8000-000000000002';
 db.prepare('INSERT INTO branches(id,name) VALUES(?,?)').run(branch,'Branch');
 const device='00000000-0000-4000-8000-000000000003';
 db.prepare('INSERT INTO devices(id,branch_id,device_type,name) VALUES(?,?,?,?)').run(device,branch,'switch','Switch');
 const port='00000000-0000-4000-8000-000000000004';
 db.prepare('INSERT INTO device_ports(id,device_id,port_number) VALUES(?,?,?)').run(port,device,1);
 return {db,svc:new InventoryMutationService({connection:db}),actor,device,port,close(){db.close();fs.rmSync(dir,{recursive:true,force:true});}};
}

test('device update validates fields and delete cascades ports with audit records',t=>{
 const f=fixture();t.after(()=>f.close());
 const updated=f.svc.updateDevice(f.device,{name:'Core Switch',managementVlan:7},f.actor);
 assert.equal(updated.name,'Core Switch'); assert.equal(updated.management_vlan,7);
 assert.throws(()=>f.svc.updateDevice(f.device,{managementVlan:4095},f.actor),/VLAN/i);
 f.svc.deleteDevice(f.device,f.actor);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM device_ports').get().n,0);
 assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='device.deleted'").get().n,1);
});

test('port update is scoped to parent device and delete is audited',t=>{
 const f=fixture();t.after(()=>f.close());
 const updated=f.svc.updatePort(f.device,f.port,{portNumber:8,status:'up',vlanId:40},f.actor);
 assert.equal(updated.port_number,8);assert.equal(updated.status,'up');assert.equal(updated.vlan_id,40);
 assert.throws(()=>f.svc.updatePort('00000000-0000-4000-8000-000000000005',f.port,{name:'wrong'},f.actor),/not found/i);
 f.svc.deletePort(f.device,f.port,f.actor);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM device_ports').get().n,0);
 assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='device_port.deleted'").get().n,1);
});

test('duplicate port numbers are rejected during update',t=>{
 const f=fixture();t.after(()=>f.close());
 f.db.prepare('INSERT INTO device_ports(id,device_id,port_number) VALUES(?,?,?)').run('00000000-0000-4000-8000-000000000006',f.device,2);
 assert.throws(()=>f.svc.updatePort(f.device,f.port,{portNumber:2},f.actor),/already exists/i);
});


test('device writes roll back when the audit record cannot be committed',t=>{
 const f=fixture();t.after(()=>f.close());
 f.db.exec(`CREATE TRIGGER reject_device_audit BEFORE INSERT ON audit_events
  WHEN NEW.action IN ('device.updated','device.deleted')
  BEGIN SELECT RAISE(ABORT,'audit storage unavailable'); END;`);
 assert.throws(()=>f.svc.updateDevice(f.device,{name:'Must Roll Back'},f.actor),/audit storage unavailable/);
 assert.equal(f.db.prepare('SELECT name FROM devices WHERE id=?').get(f.device).name,'Switch');
 assert.throws(()=>f.svc.deleteDevice(f.device,f.actor),/audit storage unavailable/);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM devices WHERE id=?').get(f.device).n,1);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM device_ports WHERE device_id=?').get(f.device).n,1);
});

test('port writes roll back when their audit record cannot be committed',t=>{
 const f=fixture();t.after(()=>f.close());
 f.db.exec(`CREATE TRIGGER reject_port_audit BEFORE INSERT ON audit_events
  WHEN NEW.action IN ('device_port.updated','device_port.deleted')
  BEGIN SELECT RAISE(ABORT,'audit storage unavailable'); END;`);
 assert.throws(()=>f.svc.updatePort(f.device,f.port,{portNumber:9},f.actor),/audit storage unavailable/);
 assert.equal(f.db.prepare('SELECT port_number FROM device_ports WHERE id=?').get(f.port).port_number,1);
 assert.throws(()=>f.svc.deletePort(f.device,f.port,f.actor),/audit storage unavailable/);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM device_ports WHERE id=?').get(f.port).n,1);
});


test('port mutation endpoints reject non-switch parent devices',t=>{
 const f=fixture();t.after(()=>f.close());
 const branch='00000000-0000-4000-8000-000000000010';
 const client='00000000-0000-4000-8000-000000000011';
 f.db.prepare('INSERT INTO branches(id,name) VALUES(?,?)').run(branch,'Client Branch');
 f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name) VALUES(?,?,?,?)').run(client,branch,'client','Office Client');
 assert.throws(()=>f.svc.updatePort(client,f.port,{name:'Invalid'},f.actor),/only be assigned to switch/i);
 assert.throws(()=>f.svc.deletePort(client,f.port,f.actor),/only be assigned to switch/i);
});


test('device updates enforce management IP uniqueness within the target branch only',t=>{
 const f=fixture();t.after(()=>f.close());
 const branch2='00000000-0000-4000-8000-000000000020';
 f.db.prepare('INSERT INTO branches(id,name) VALUES(?,?)').run(branch2,'Second Branch');
 const secondDevice='00000000-0000-4000-8000-000000000021';
 f.db.prepare('INSERT INTO devices(id,branch_id,device_type,name,management_ip) VALUES(?,?,?,?,?)').run(secondDevice,branch2,'router','Router B','10.0.0.1');
 f.svc.updateDevice(f.device,{managementIp:'10.0.0.1'},f.actor);
 assert.equal(f.db.prepare('SELECT management_ip FROM devices WHERE id=?').get(f.device).management_ip,'10.0.0.1');
 assert.throws(()=>f.svc.updateDevice(f.device,{branchId:branch2},f.actor),/already assigned within the branch/i);
 assert.equal(f.db.prepare('SELECT branch_id FROM devices WHERE id=?').get(f.device).branch_id,'00000000-0000-4000-8000-000000000002');
});
