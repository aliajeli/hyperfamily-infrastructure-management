const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { createDatabase, DEFAULT_BRANCHES } = require('../electron/database.cjs');

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperfamily-db-'));
  const databasePath = path.join(directory, 'test.sqlite');
  const migrationPath = path.join(__dirname, '..', 'backend', 'db', 'migrations', '0001_core.sql');
  const database = createDatabase({ databasePath, migrationPath });
  return {
    directory, databasePath, database,
    close() { database.close(); fs.rmSync(directory, { recursive: true, force: true }); }
  };
}
test('creates a WAL database, enables foreign keys and seeds branches once', t => {
  const f = fixture();
  t.after(() => f.close());
  const status = f.database.getStatus();
  assert.equal(status.ready, true);
  assert.equal(status.engine, 'SQLite');
  assert.equal(status.journalMode.toLowerCase(), 'wal');
  assert.equal(status.foreignKeys, true);
  assert.equal(status.branchCount, DEFAULT_BRANCHES.length);
  assert.deepEqual(f.database.listBranches().map(branch => branch.id), DEFAULT_BRANCHES.map(branch => branch.id));
});
test('creates and updates a branch and persists it after reopening the database', t => {
  const f = fixture();
  t.after(() => { try { f.database.close(); } catch {} fs.rmSync(f.directory, { recursive: true, force: true }); });
  const created = f.database.saveBranch({
    id: '', name: 'Tehran North', warehouseId: 'WH-007',
    manager: 'Test Manager', managerPhone: '02100000000',
    deputy: 'Deputy', deputyPhone: '02100000001', links: ['WAN-A', 'WAN-B', '']
  });
  assert.equal(created.id, 'BR-007');
  assert.deepEqual(created.links, ['WAN-A', 'WAN-B', '']);
  f.database.saveBranch({ ...created, name: 'Tehran North Updated' });
  f.database.close();
  const reopened = createDatabase({ databasePath: f.databasePath, migrationPath: path.join(__dirname, '..', 'backend', 'db', 'migrations', '0001_core.sql') });
  assert.equal(reopened.listBranches().find(branch => branch.id === 'BR-007').name, 'Tehran North Updated');
  reopened.close();
});
test('rejects duplicate branch names case-insensitively', t => {
  const f = fixture();
  t.after(() => f.close());
  assert.throws(() => f.database.saveBranch({
    name: 'tehran CENTRAL', warehouseId: '', manager: '', managerPhone: '',
    deputy: '', deputyPhone: '', links: ['', '', '']
  }), /already exists/i);
  assert.equal(f.database.listBranches().length, DEFAULT_BRANCHES.length);
});
test('prevents deleting a branch while a device references it', t => {
  const f = fixture();
  t.after(() => f.close());
  const raw = new Database(f.databasePath);
  raw.pragma('foreign_keys = ON');
  raw.prepare('INSERT INTO devices (id, branch_id, device_type, name) VALUES (?, ?, ?, ?)')
    .run('TEST-DEVICE', 'BR-001', 'router', 'Test Router');
  raw.close();
  assert.deepEqual(f.database.deleteBranch('BR-001'), { deleted: false, reason: 'branch_has_devices' });
  assert.equal(f.database.listBranches().some(branch => branch.id === 'BR-001'), true);
});
test('writes audit events for branch create, update and delete', t => {
  const f = fixture();
  t.after(() => f.close());
  const created = f.database.saveBranch({
    name: 'Test Branch', warehouseId: '', manager: '', managerPhone: '',
    deputy: '', deputyPhone: '', links: ['', '', '']
  });
  f.database.saveBranch({ ...created, manager: 'Updated Manager' });
  assert.deepEqual(f.database.deleteBranch(created.id), { deleted: true });
  const raw = new Database(f.databasePath);
  const rows = raw.prepare('SELECT action FROM audit_events WHERE entity_type = ? ORDER BY created_at, rowid').all('branch');
  raw.close();
  assert.deepEqual(rows.map(row => row.action), ['branch.created', 'branch.updated', 'branch.deleted']);
});
test('imports existing browser branch data exactly once', t => {
  const f = fixture();
  t.after(() => f.close());
  const legacy = [{ id: 'BR-001', name: 'Legacy Main', warehouseId: 'WH-X', manager: 'Legacy', managerPhone: '', deputy: '', deputyPhone: '', links: ['L1', '', ''] }];
  assert.deepEqual(f.database.importLegacyBranches(legacy), { imported: true, count: 1 });
  assert.equal(f.database.listBranches()[0].name, 'Legacy Main');
  assert.deepEqual(f.database.importLegacyBranches([{ ...legacy[0], name: 'Should Not Replace' }]), { imported: false, count: 1 });
  assert.equal(f.database.listBranches()[0].name, 'Legacy Main');
});
test('reset restores sample branches', t => {
  const f = fixture();
  t.after(() => f.close());
  f.database.saveBranch({ name: 'Temporary', warehouseId: '', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] });
  const result = f.database.resetBranches();
  assert.equal(result.reset, true);
  assert.equal(result.branches.length, DEFAULT_BRANCHES.length);
});


test('creates, lists, updates and persists devices across database reopen', t => {
  const f = fixture();
  t.after(() => { try { f.database.close(); } catch {} fs.rmSync(f.directory, { recursive: true, force: true }); });
  const created = f.database.saveDevice({ id: '', name: 'Core Router', type: 'Router', branch: 'Tehran Central', ip: '172.18.168.1', status: 'Online', vendor: 'MikroTik', model: 'RB4011' });
  assert.equal(created.id, 'DM-001');
  assert.equal(created.type, 'Router');
  assert.equal(created.vendor, 'MikroTik');
  assert.equal(f.database.listDevices().length, 1);
  f.database.saveDevice({ ...created, name: 'Core Router Updated', status: 'Warning' });
  f.database.close();
  const reopened = createDatabase({ databasePath: f.databasePath, migrationPath: path.join(__dirname, '..', 'backend', 'db', 'migrations', '0001_core.sql') });
  assert.equal(reopened.listDevices()[0].name, 'Core Router Updated');
  assert.equal(reopened.listDevices()[0].status, 'Warning');
  reopened.close();
});
test('rejects devices assigned to an unknown branch and duplicate IP addresses', t => {
  const f = fixture();
  t.after(() => f.close());
  assert.throws(() => f.database.saveDevice({ name: 'Invalid', type: 'Client', branch: 'Missing Branch', ip: '172.18.1.1' }), /registered branch/i);
  f.database.saveDevice({ name: 'Router A', type: 'Router', branch: 'Tehran Central', ip: '172.18.1.1' });
  assert.throws(() => f.database.saveDevice({ name: 'Router B', type: 'Router', branch: 'Karaj', ip: '172.18.1.1' }), /already assigned/i);
});
test('validates device type, status, IPv4 address and management VLAN', t => {
  const f = fixture();
  t.after(() => f.close());
  const base = { name: 'Test device', type: 'Router', branch: 'Tehran Central', ip: '172.18.1.2', status: 'Online' };
  assert.throws(() => f.database.saveDevice({ ...base, type: 'Unknown Device Type' }), /unsupported device type/i);
  assert.throws(() => f.database.saveDevice({ ...base, status: 'Broken' }), /unsupported device status/i);
  assert.throws(() => f.database.saveDevice({ ...base, ip: '999.1.1.1' }), /valid IPv4/i);
  assert.throws(() => f.database.saveDevice({ ...base, managementVlan: 4095 }), /VLAN/i);
});
test('enforces valid parent device and same-branch relationships', t => {
  const f = fixture();
  t.after(() => f.close());
  const parent = f.database.saveDevice({ name: 'NVR', type: 'NVR', branch: 'Tehran Central', ip: '172.18.2.1' });
  assert.throws(() => f.database.saveDevice({ name: 'Camera', type: 'Camera', branch: 'Karaj', ip: '172.18.2.2', parentDeviceId: parent.id }), /same branch/i);
  const camera = f.database.saveDevice({ name: 'Camera', type: 'Camera', branch: 'Tehran Central', ip: '172.18.2.2', parentDeviceId: parent.id });
  assert.equal(camera.parentDeviceId, parent.id);
  assert.equal(f.database.deleteDevice(parent.id).deleted, true);
  assert.equal(f.database.listDevices().find(device => device.id === camera.id).parentDeviceId, '');
});
test('imports legacy browser devices exactly once', t => {
  const f = fixture();
  t.after(() => f.close());
  const legacy = [{ id: 'RT-001', name: 'Legacy Router', type: 'Router', branch: 'Tehran Central', ip: '172.18.3.1', status: 'Online' }];
  assert.deepEqual(f.database.importLegacyDevices(legacy), { imported: true, count: 1 });
  assert.equal(f.database.listDevices()[0].name, 'Legacy Router');
  assert.deepEqual(f.database.importLegacyDevices([{ ...legacy[0], name: 'Stale Browser Value' }]), { imported: false, count: 1 });
  assert.equal(f.database.listDevices()[0].name, 'Legacy Router');
});
test('records device create, update and delete operations in the audit log', t => {
  const f = fixture();
  t.after(() => f.close());
  const device = f.database.saveDevice({ name: 'Audit Router', type: 'Router', branch: 'Tehran Central', ip: '172.18.4.1' });
  f.database.saveDevice({ ...device, name: 'Audit Router Updated' });
  f.database.deleteDevice(device.id);
  const raw = new Database(f.databasePath);
  const actions = raw.prepare('SELECT action FROM audit_events WHERE entity_type = ? ORDER BY created_at, rowid').all('device').map(row => row.action);
  raw.close();
  assert.deepEqual(actions, ['device.created', 'device.updated', 'device.deleted']);
});
test('resets persistent devices to the supplied demo inventory', t => {
  const f = fixture();
  t.after(() => f.close());
  f.database.saveDevice({ name: 'Temporary Router', type: 'Router', branch: 'Tehran Central', ip: '172.18.5.1' });
  const restored = f.database.resetDevices([{ id: 'RT-001', name: 'Sample Router', type: 'Router', branch: 'Tehran Central', ip: '172.18.5.2', status: 'Online' }]);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].id, 'RT-001');
  assert.equal(restored[0].name, 'Sample Router');
});


test('creates and updates manually maintained switch ports with persistence', t => {
  const f = fixture();
  t.after(() => { try { f.database.close(); } catch {} fs.rmSync(f.directory, { recursive: true, force: true }); });
  const sw = f.database.saveDevice({ id:'SW-PORT-01', name:'Core Switch', type:'Switch', branch:'Tehran Central', ip:'172.18.10.1' });
  const port = f.database.saveSwitchPort({ deviceId:sw.id, portNumber:1, name:'Uplink', status:'Up', vlanId:30, ipAddress:'172.18.10.2', details:'Distribution uplink' });
  assert.equal(port.id,'SW-PORT-01-P001');
  assert.equal(port.source,'manual');
  assert.equal(port.status,'Up');
  assert.equal(port.vlanId,30);
  assert.equal(f.database.listSwitchPorts(sw.id).length,1);
  f.database.saveSwitchPort({...port,status:'Down',vlanId:40});
  assert.equal(f.database.listSwitchPorts(sw.id)[0].status,'Down');
  f.database.close();
  const reopened=createDatabase({databasePath:f.databasePath,migrationPath:path.join(__dirname,'..','backend','db','migrations','0001_core.sql')});
  assert.equal(reopened.listSwitchPorts(sw.id)[0].vlanId,40);
  reopened.close();
});
test('rejects switch ports on non-switch devices and validates port fields', t => {
  const f=fixture();t.after(()=>f.close());
  const client=f.database.saveDevice({name:'Office PC',type:'Client',branch:'Tehran Central',ip:'172.18.11.1'});
  const sw=f.database.saveDevice({name:'Access Switch',type:'Switch',branch:'Tehran Central',ip:'172.18.11.2'});
  assert.throws(()=>f.database.saveSwitchPort({deviceId:client.id,portNumber:1}),/only be assigned to a switch/i);
  assert.throws(()=>f.database.saveSwitchPort({deviceId:sw.id,portNumber:0}),/between 1 and 1024/i);
  assert.throws(()=>f.database.saveSwitchPort({deviceId:sw.id,portNumber:1,vlanId:4095}),/VLAN/i);
  assert.throws(()=>f.database.saveSwitchPort({deviceId:sw.id,portNumber:1,ipAddress:'300.1.1.1'}),/valid IPv4/i);
  assert.throws(()=>f.database.saveSwitchPort({deviceId:sw.id,portNumber:1,status:'Disabled'}),/unsupported port status/i);
});
test('prevents duplicate port numbers per switch and allows same number on another switch', t => {
  const f=fixture();t.after(()=>f.close());
  const first=f.database.saveDevice({name:'Switch A',type:'Switch',branch:'Tehran Central',ip:'172.18.12.1'});
  const second=f.database.saveDevice({name:'Switch B',type:'Switch',branch:'Tehran Central',ip:'172.18.12.2'});
  f.database.saveSwitchPort({deviceId:first.id,portNumber:24});
  assert.throws(()=>f.database.saveSwitchPort({deviceId:first.id,portNumber:24,id:'different-port-id'}),/already registered/i);
  assert.equal(f.database.saveSwitchPort({deviceId:second.id,portNumber:24}).portNumber,24);
});
test('deletes ports with audit history and cascades port deletion with its switch', t => {
  const f=fixture();t.after(()=>f.close());
  const sw=f.database.saveDevice({name:'Switch C',type:'Switch',branch:'Tehran Central',ip:'172.18.13.1'});
  const port=f.database.saveSwitchPort({deviceId:sw.id,portNumber:1});
  assert.deepEqual(f.database.deleteSwitchPort(port.id),{deleted:true});
  assert.deepEqual(f.database.deleteSwitchPort(port.id),{deleted:false,reason:'not_found'});
  f.database.saveSwitchPort({deviceId:sw.id,portNumber:2});
  assert.equal(f.database.deleteDevice(sw.id).deleted,true);
  assert.equal(f.database.listSwitchPorts(sw.id).length,0);
  const raw=new Database(f.databasePath);
  const actions=raw.prepare("SELECT action FROM audit_events WHERE entity_type='switch_port' ORDER BY rowid").all().map(row=>row.action);
  raw.close();
  assert.deepEqual(actions,['switch_port.created','switch_port.deleted','switch_port.created']);
});
test('lists switch ports across branches and reports their count', t => {
  const f=fixture();t.after(()=>f.close());
  const sw=f.database.saveDevice({name:'Switch D',type:'Switch',branch:'Karaj',ip:'172.18.14.1'});
  f.database.saveSwitchPort({deviceId:sw.id,portNumber:48});
  assert.equal(f.database.listSwitchPorts().length,1);
  assert.equal(f.database.getStatus().switchPortCount,1);
});
