const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Database = require('better-sqlite3');
const { InventoryService } = require('../backend-dist/inventory/inventory.service');

function fixture() {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hyperfamily-inventory-'));
  const database=new Database(path.join(directory,'inventory.sqlite'));
  database.pragma('foreign_keys=ON');
  database.exec(fs.readFileSync(path.join(__dirname,'..','backend','db','migrations','0001_core.sql'),'utf8'));
  const actor='00000000-0000-4000-8000-000000000001';
  database.prepare("INSERT INTO app_users(id,username,password_hash) VALUES(?,?,?)").run(actor,'admin','test-hash');
  const service=new InventoryService({connection:database});
  return {database,service,actor,close(){database.close();fs.rmSync(directory,{recursive:true,force:true});}};
}

test('branch inventory validates, persists, counts devices and protects referenced branches',t=>{
  const f=fixture();t.after(()=>f.close());
  const branch=f.service.createBranch({name:'Tehran Central',warehouseId:'WH-01'},f.actor);
  assert.equal(branch.name,'Tehran Central');
  assert.equal(f.service.listBranches()[0].device_count,0);
  const device=f.service.createDevice({branchId:branch.id,name:'Core Router',deviceType:'router',managementIp:'10.0.0.1'},f.actor);
  assert.equal(device.name,'Core Router');
  assert.equal(f.service.listBranches()[0].device_count,1);
  assert.throws(()=>f.service.createDevice({branchId:branch.id,name:'Second Router',deviceType:'router'},f.actor),/Each branch can have only one router/i);
  assert.throws(()=>f.service.deleteBranch(branch.id,f.actor),/devices are assigned/i);
  assert.throws(()=>f.service.createBranch({name:'Tehran Central'},f.actor),/already exists/i);
});

test('manual switch ports enforce range, uniqueness and manual source',t=>{
  const f=fixture();t.after(()=>f.close());
  const branch=f.service.createBranch({name:'Branch 01'},f.actor);
  const device=f.service.createDevice({branchId:branch.id,name:'Access Switch',deviceType:'switch'},f.actor);
  const port=f.service.createPort(device.id,{portNumber:1,status:'up',vlanId:7},f.actor);
  assert.equal(port.source,'manual');
  assert.equal(f.service.listPorts(device.id).length,1);
  assert.throws(()=>f.service.createPort(device.id,{portNumber:1},f.actor),/already exists/i);
  assert.throws(()=>f.service.createPort(device.id,{portNumber:0},f.actor),/portNumber/i);
});

test('device creation rejects unknown branch, invalid type and invalid VLAN',t=>{
  const f=fixture();t.after(()=>f.close());
  assert.throws(()=>f.service.createDevice({branchId:'00000000-0000-4000-8000-000000000002',name:'X',deviceType:'router'},f.actor),/Branch not found/i);
  const branch=f.service.createBranch({name:'Branch 02'},f.actor);
  assert.throws(()=>f.service.createDevice({branchId:branch.id,name:'X',deviceType:'unknown'},f.actor),/device type/i);
  assert.throws(()=>f.service.createDevice({branchId:branch.id,name:'X',deviceType:'router',managementVlan:4095},f.actor),/managementVlan/i);
});

test('branch create, update and delete roll back when audit writes fail',t=>{
  const f=fixture();t.after(()=>f.close());
  f.database.exec(`CREATE TRIGGER reject_branch_audit BEFORE INSERT ON audit_events
    WHEN NEW.action IN ('branch.created','branch.updated','branch.deleted')
    BEGIN SELECT RAISE(ABORT,'audit storage unavailable'); END;`);
  assert.throws(()=>f.service.createBranch({name:'Atomic Branch'},f.actor),/audit storage unavailable/);
  assert.equal(f.database.prepare("SELECT COUNT(*) AS n FROM branches WHERE name='Atomic Branch'").get().n,0);
  f.database.exec('DROP TRIGGER reject_branch_audit');
  const created=f.service.createBranch({name:'Stable Branch'},f.actor);
  f.database.exec(`CREATE TRIGGER reject_branch_audit BEFORE INSERT ON audit_events
    WHEN NEW.action IN ('branch.updated','branch.deleted')
    BEGIN SELECT RAISE(ABORT,'audit storage unavailable'); END;`);
  assert.throws(()=>f.service.updateBranch(created.id,{name:'Changed Branch'},f.actor),/audit storage unavailable/);
  assert.equal(f.database.prepare('SELECT name FROM branches WHERE id=?').get(created.id).name,'Stable Branch');
  assert.throws(()=>f.service.deleteBranch(created.id,f.actor),/audit storage unavailable/);
  assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM branches WHERE id=?').get(created.id).n,1);
});

test('device and manual port creation roll back when audit writes fail',t=>{
  const f=fixture();t.after(()=>f.close());
  const branch=f.service.createBranch({name:'Atomic Device Branch'},f.actor);
  f.database.exec(`CREATE TRIGGER reject_create_audit BEFORE INSERT ON audit_events
    WHEN NEW.action IN ('device.created','device_port.created')
    BEGIN SELECT RAISE(ABORT,'audit storage unavailable'); END;`);
  assert.throws(()=>f.service.createDevice({branchId:branch.id,name:'Must Roll Back',deviceType:'switch'},f.actor),/audit storage unavailable/);
  assert.equal(f.database.prepare("SELECT COUNT(*) AS n FROM devices WHERE name='Must Roll Back'").get().n,0);
  f.database.prepare('INSERT INTO devices(id,branch_id,device_type,name) VALUES(?,?,?,?)').run('00000000-0000-4000-8000-000000000099',branch.id,'switch','Fixture Switch');
  assert.throws(()=>f.service.createPort('00000000-0000-4000-8000-000000000099',{portNumber:1},f.actor),/audit storage unavailable/);
  assert.equal(f.database.prepare('SELECT COUNT(*) AS n FROM device_ports WHERE device_id=?').get('00000000-0000-4000-8000-000000000099').n,0);
});


test('manual ports can only be listed or created for switch devices',t=>{
  const f=fixture();t.after(()=>f.close());
  const branch=f.service.createBranch({name:'Port Ownership Branch'},f.actor);
  const client=f.service.createDevice({branchId:branch.id,name:'Office Client',deviceType:'client'},f.actor);
  assert.throws(()=>f.service.createPort(client.id,{portNumber:1},f.actor),/only be assigned to switch/i);
  assert.throws(()=>f.service.listPorts(client.id),/only be assigned to switch/i);
  const sw=f.service.createDevice({branchId:branch.id,name:'Access Switch',deviceType:'switch'},f.actor);
  assert.equal(f.service.createPort(sw.id,{portNumber:1},f.actor).source,'manual');
});


test('management IP uniqueness is scoped to a branch',t=>{
  const f=fixture();t.after(()=>f.close());
  const first=f.service.createBranch({name:'IP Branch A'},f.actor);
  const second=f.service.createBranch({name:'IP Branch B'},f.actor);
  const device=f.service.createDevice({branchId:first.id,name:'Router A',deviceType:'router',managementIp:'192.168.1.1'},f.actor);
  assert.throws(()=>f.service.createDevice({branchId:first.id,name:'Switch A',deviceType:'switch',managementIp:'192.168.1.1'},f.actor),/already assigned within the branch/i);
  const sameAddressInOtherBranch=f.service.createDevice({branchId:second.id,name:'Router B',deviceType:'router',managementIp:'192.168.1.1'},f.actor);
  assert.equal(sameAddressInOtherBranch.management_ip,'192.168.1.1');
  assert.equal(device.management_ip,'192.168.1.1');
});
