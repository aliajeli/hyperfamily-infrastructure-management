const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');

const DEFAULT_BRANCHES = [
  { id: 'BR-001', name: 'Tehran Central', warehouseId: 'WH-001', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] },
  { id: 'BR-002', name: 'Karaj', warehouseId: 'WH-002', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] },
  { id: 'BR-003', name: 'Isfahan', warehouseId: 'WH-003', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] },
  { id: 'BR-004', name: 'Shiraz', warehouseId: 'WH-004', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] },
  { id: 'BR-005', name: 'Tabriz', warehouseId: 'WH-005', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] },
  { id: 'BR-006', name: 'Mashhad', warehouseId: 'WH-006', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] }
];

function cleanText(value, field, maxLength) {
  if (typeof value !== 'string') throw new Error(field + ' must be text.');
  const result = value.trim();
  if (result.length > maxLength) throw new Error(field + ' exceeds ' + maxLength + ' characters.');
  return result;
}
function normalizeBranch(input, fallbackId) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Branch payload is invalid.');
  const id = cleanText(input.id || fallbackId || '', 'Branch ID', 40);
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(id)) throw new Error('Branch ID contains unsupported characters.');
  const branch = {
    id,
    name: cleanText(input.name, 'Branch name', 120),
    warehouseId: cleanText(input.warehouseId || '', 'Warehouse ID', 80),
    manager: cleanText(input.manager || '', 'Manager name', 120),
    managerPhone: cleanText(input.managerPhone || '', 'Manager phone', 40),
    deputy: cleanText(input.deputy || '', 'Deputy name', 120),
    deputyPhone: cleanText(input.deputyPhone || '', 'Deputy phone', 40),
    links: Array.isArray(input.links)
      ? input.links.map((value, index) => cleanText(value, 'Link ' + (index + 1), 240))
      : ['', '', '']
  };
  if (!branch.name) throw new Error('Branch name is required.');
  if (branch.links.length !== 3) throw new Error('Exactly three link fields are required.');
  return branch;
}
function mapBranch(row) {
  return {
    id: row.id, name: row.name, warehouseId: row.warehouse_id,
    manager: row.manager_name, managerPhone: row.manager_phone,
    deputy: row.deputy_name, deputyPhone: row.deputy_phone,
    links: [row.link_1, row.link_2, row.link_3]
  };
}
function createDatabase({ databasePath, migrationPath }) {
  if (!databasePath || !migrationPath) throw new Error('Database and migration paths are required.');
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new Database(databasePath);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  const migrationSql = fs.readFileSync(migrationPath, 'utf8');
  db.transaction(() => db.exec(migrationSql))();

  const insertBranch = db.prepare(
    'INSERT INTO branches (id, name, warehouse_id, manager_name, manager_phone, deputy_name, deputy_phone, link_1, link_2, link_3) ' +
    'VALUES (@id, @name, @warehouseId, @manager, @managerPhone, @deputy, @deputyPhone, @link1, @link2, @link3)'
  );
  const insertNormalized = branch => insertBranch.run({
    ...branch, link1: branch.links[0], link2: branch.links[1], link3: branch.links[2]
  });
  db.transaction(() => {
    const count = db.prepare('SELECT COUNT(*) AS count FROM branches').get().count;
    if (count === 0) DEFAULT_BRANCHES.forEach(insertNormalized);
  })();

  const listBranches = () => db.prepare('SELECT * FROM branches ORDER BY id COLLATE NOCASE').all().map(mapBranch);
  function nextBranchId() {
    const ids = new Set(db.prepare('SELECT id FROM branches').all().map(row => row.id));
    let index = 1;
    while (ids.has('BR-' + String(index).padStart(3, '0'))) index += 1;
    return 'BR-' + String(index).padStart(3, '0');
  }
  function writeAudit(action, entityId, details) {
    db.prepare('INSERT INTO audit_events (id, action, entity_type, entity_id, details_json) VALUES (?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), action, 'branch', entityId, JSON.stringify(details));
  }
  function importLegacyBranches(records) {
    const marker = db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get('0002_legacy_branch_import');
    if (marker) return { imported: false, count: listBranches().length };
    if (records !== null && !Array.isArray(records)) throw new Error('Legacy branch data must be an array or null.');
    const normalized = records === null ? null : records.map((record, index) => normalizeBranch(record, 'BR-' + String(index + 1).padStart(3, '0')));
    if (normalized) {
      const ids = new Set();
      const names = new Set();
      for (const branch of normalized) {
        const name = branch.name.toLocaleLowerCase();
        if (ids.has(branch.id)) throw new Error('Legacy branch data contains duplicate IDs.');
        if (names.has(name)) throw new Error('Legacy branch data contains duplicate names.');
        ids.add(branch.id);
        names.add(name);
      }
    }
    db.transaction(() => {
      if (normalized !== null) {
        db.prepare('DELETE FROM branches').run();
        normalized.forEach(insertNormalized);
      }
      writeAudit('branch.legacy_import', 'all', { importedCount: normalized ? normalized.length : 0 });
      db.prepare('INSERT OR IGNORE INTO schema_migrations(version) VALUES (?)').run('0002_legacy_branch_import');
    })();
    return { imported: normalized !== null, count: listBranches().length };
  }
  function saveBranch(input) {
    const id = cleanText(input && input.id || '', 'Branch ID', 40) || nextBranchId();
    const branch = normalizeBranch({ ...input, id });
    const duplicate = db.prepare('SELECT id FROM branches WHERE name = ? COLLATE NOCASE AND id <> ?').get(branch.name, id);
    if (duplicate) throw new Error('A branch with this name already exists.');
    const existing = db.prepare('SELECT id FROM branches WHERE id = ?').get(id);
    db.transaction(() => {
      db.prepare(
        'INSERT INTO branches (id, name, warehouse_id, manager_name, manager_phone, deputy_name, deputy_phone, link_1, link_2, link_3, updated_at) ' +
        'VALUES (@id, @name, @warehouseId, @manager, @managerPhone, @deputy, @deputyPhone, @link1, @link2, @link3, @updatedAt) ' +
        'ON CONFLICT(id) DO UPDATE SET name=excluded.name, warehouse_id=excluded.warehouse_id, manager_name=excluded.manager_name, ' +
        'manager_phone=excluded.manager_phone, deputy_name=excluded.deputy_name, deputy_phone=excluded.deputy_phone, ' +
        'link_1=excluded.link_1, link_2=excluded.link_2, link_3=excluded.link_3, updated_at=excluded.updated_at'
      ).run({
        ...branch, link1: branch.links[0], link2: branch.links[1], link3: branch.links[2],
        updatedAt: new Date().toISOString()
      });
      writeAudit(existing ? 'branch.updated' : 'branch.created', id, { name: branch.name });
    })();
    return mapBranch(db.prepare('SELECT * FROM branches WHERE id = ?').get(id));
  }
  function deleteBranch(id) {
    const cleanId = cleanText(id, 'Branch ID', 40);
    const existing = db.prepare('SELECT id, name FROM branches WHERE id = ?').get(cleanId);
    if (!existing) return { deleted: false, reason: 'not_found' };
    try {
      db.transaction(() => {
        db.prepare('DELETE FROM branches WHERE id = ?').run(cleanId);
        writeAudit('branch.deleted', cleanId, { name: existing.name });
      })();
      return { deleted: true };
    } catch (error) {
      if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) return { deleted: false, reason: 'branch_has_devices' };
      throw error;
    }
  }
  function resetBranches() {
    const deviceCount = db.prepare('SELECT COUNT(*) AS count FROM devices').get().count;
    if (deviceCount > 0) return { reset: false, reason: 'devices_exist', branches: listBranches() };
    db.transaction(() => {
      db.prepare('DELETE FROM branches').run();
      DEFAULT_BRANCHES.forEach(insertNormalized);
      writeAudit('branch.demo_reset', 'all', { restoredCount: DEFAULT_BRANCHES.length });
    })();
    return { reset: true, branches: listBranches() };
  }

  const deviceTypeMap = { Router:'router', Switch:'switch', 'Access Point':'access_point', NVR:'nvr', Camera:'camera', Checkout:'checkout', Client:'client', POS:'pos', Server:'server', Printer:'printer', Scale:'scale', PDA:'pda', Other:'other' };
  const deviceTypeLabels = Object.fromEntries(Object.entries(deviceTypeMap).map(([label, value]) => [value, label]));
  const deviceStatusMap = { Online:'online', Warning:'warning', Offline:'offline', Maintenance:'maintenance', Unknown:'unknown' };
  const deviceStatusLabels = { online:'Online', warning:'Warning', offline:'Offline', maintenance:'Maintenance', unknown:'Unknown' };
  function normalizeDevice(input, fallbackId) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Device payload is invalid.');
    const id = cleanText(input.id || fallbackId || '', 'Device ID', 48);
    if (!/^[A-Za-z0-9._-]{1,48}$/.test(id)) throw new Error('Device ID contains unsupported characters.');
    const branchName = cleanText(input.branch || '', 'Device branch', 120);
    const branch = db.prepare('SELECT id FROM branches WHERE name = ? COLLATE NOCASE').get(branchName);
    if (!branch) throw new Error('Device must reference a registered branch.');
    const rawType = cleanText(input.type || 'Other', 'Device type', 40);
    const deviceType = deviceTypeMap[rawType] || (Object.values(deviceTypeMap).includes(rawType) ? rawType : null);
    if (!deviceType) throw new Error('Unsupported device type.');
    const rawStatus = cleanText(input.status || 'Unknown', 'Device status', 24);
    const status = deviceStatusMap[rawStatus] || (['online','warning','offline','maintenance','unknown'].includes(rawStatus) ? rawStatus : null);
    if (!status) throw new Error('Unsupported device status.');
    const name = cleanText(input.name, 'Device name', 160);
    const ip = cleanText(input.ip || input.managementIp || '', 'Management IP', 45);
    if (!name) throw new Error('Device name is required.');
    if (ip) { const parts=ip.split('.'); if(parts.length!==4||!parts.every(part=>/^\d{1,3}$/.test(part)&&Number(part)>=0&&Number(part)<=255)) throw new Error('Management IP must be a valid IPv4 address.'); }
    const hostname=cleanText(input.hostname||'','Hostname',160), vendor=cleanText(input.vendor||'','Vendor',100), model=cleanText(input.model||'','Model',120);
    const macAddress=cleanText(input.macAddress||'','MAC address',32), location=cleanText(input.location||'','Location',160), notes=cleanText(input.notes||'','Notes',1000);
    const vlan=input.managementVlan===''||input.managementVlan==null?null:Number(input.managementVlan);
    if(vlan!==null&&(!Number.isInteger(vlan)||vlan<1||vlan>4094))throw new Error('Management VLAN must be between 1 and 4094.');
    const parentDeviceId=cleanText(input.parentDeviceId||'','Parent device ID',48)||null;
    if(parentDeviceId===id)throw new Error('A device cannot be its own parent.');
    if(parentDeviceId){const parent=db.prepare('SELECT id,branch_id FROM devices WHERE id=?').get(parentDeviceId);if(!parent)throw new Error('Parent device was not found.');if(parent.branch_id!==branch.id)throw new Error('Parent and child devices must belong to the same branch.');}
    return {id,branchId:branch.id,parentDeviceId,deviceType,name,hostname,vendor,model,ip,macAddress,vlan,location,status,notes};
  }
  function mapDevice(row){return {id:row.id,name:row.name,type:deviceTypeLabels[row.device_type]||row.device_type,branch:row.branch_name,ip:row.management_ip,status:deviceStatusLabels[row.status]||'Unknown',updated:row.updated_at,hostname:row.hostname,vendor:row.vendor,model:row.model,macAddress:row.mac_address,managementVlan:row.management_vlan,location:row.location,parentDeviceId:row.parent_device_id||'',notes:row.notes};}
  const deviceSelect='SELECT d.*, b.name AS branch_name FROM devices d JOIN branches b ON b.id=d.branch_id';
  const listDevices=()=>db.prepare(deviceSelect+' ORDER BY d.name COLLATE NOCASE,d.id').all().map(mapDevice);
  function nextDeviceId(){const ids=new Set(db.prepare('SELECT id FROM devices').all().map(row=>row.id));let index=1;while(ids.has('DM-'+String(index).padStart(3,'0')))index++;return 'DM-'+String(index).padStart(3,'0');}
  function saveDevice(input){
    const id=cleanText(input&&input.id||'','Device ID',48)||nextDeviceId(), device=normalizeDevice({...input,id});
    const duplicateIp=device.ip&&db.prepare('SELECT id FROM devices WHERE management_ip=? AND id<>?').get(device.ip,id);
    if(duplicateIp)throw new Error('This IP address is already assigned to another device.');
    const existing=db.prepare('SELECT id FROM devices WHERE id=?').get(id);
    db.transaction(()=>{
      db.prepare(`INSERT INTO devices (id,branch_id,parent_device_id,device_type,name,hostname,vendor,model,management_ip,mac_address,management_vlan,location,status,notes,updated_at)
      VALUES (@id,@branchId,@parentDeviceId,@deviceType,@name,@hostname,@vendor,@model,@ip,@macAddress,@vlan,@location,@status,@notes,@updatedAt)
      ON CONFLICT(id) DO UPDATE SET branch_id=excluded.branch_id,parent_device_id=excluded.parent_device_id,device_type=excluded.device_type,name=excluded.name,hostname=excluded.hostname,vendor=excluded.vendor,model=excluded.model,management_ip=excluded.management_ip,mac_address=excluded.mac_address,management_vlan=excluded.management_vlan,location=excluded.location,status=excluded.status,notes=excluded.notes,updated_at=excluded.updated_at`)
      .run({...device,updatedAt:new Date().toISOString()});
      db.prepare('INSERT INTO audit_events (id,action,entity_type,entity_id,details_json) VALUES (?,?,?,?,?)')
      .run(crypto.randomUUID(),existing?'device.updated':'device.created','device',id,JSON.stringify({name:device.name,type:device.deviceType,branchId:device.branchId}));
    })();
    return mapDevice(db.prepare(deviceSelect+' WHERE d.id=?').get(id));
  }
  function deleteDevice(id){
    const cleanId=cleanText(id,'Device ID',48), existing=db.prepare('SELECT id,name FROM devices WHERE id=?').get(cleanId);
    if(!existing)return {deleted:false,reason:'not_found'};
    db.transaction(()=>{db.prepare('DELETE FROM devices WHERE id=?').run(cleanId);db.prepare('INSERT INTO audit_events (id,action,entity_type,entity_id,details_json) VALUES (?,?,?,?,?)').run(crypto.randomUUID(),'device.deleted','device',cleanId,JSON.stringify({name:existing.name}));})();
    return {deleted:true};
  }
  function importLegacyDevices(records){
    const marker=db.prepare('SELECT version FROM schema_migrations WHERE version=?').get('0003_legacy_device_import');
    if(marker)return {imported:false,count:listDevices().length};
    if(records!==null&&!Array.isArray(records))throw new Error('Legacy device data must be an array or null.');
    const normalized=records===null?null:records.map((record,index)=>normalizeDevice(record,record.id||'DM-'+String(index+1).padStart(3,'0')));
    const ids=new Set(),ips=new Set();
    for(const device of normalized||[]){if(ids.has(device.id))throw new Error('Legacy device data contains duplicate IDs.');if(device.ip&&ips.has(device.ip))throw new Error('Legacy device data contains duplicate IP addresses.');ids.add(device.id);if(device.ip)ips.add(device.ip);}
    db.transaction(()=>{
      if(normalized!==null){db.prepare('DELETE FROM devices').run();for(const d of normalized)db.prepare('INSERT INTO devices (id,branch_id,parent_device_id,device_type,name,hostname,vendor,model,management_ip,mac_address,management_vlan,location,status,notes) VALUES (@id,@branchId,@parentDeviceId,@deviceType,@name,@hostname,@vendor,@model,@ip,@macAddress,@vlan,@location,@status,@notes)').run(d);}
      db.prepare('INSERT INTO audit_events (id,action,entity_type,entity_id,details_json) VALUES (?,?,?,?,?)').run(crypto.randomUUID(),'device.legacy_import','device','all',JSON.stringify({importedCount:normalized?normalized.length:0}));
      db.prepare('INSERT OR IGNORE INTO schema_migrations(version) VALUES (?)').run('0003_legacy_device_import');
    })();
    return {imported:normalized!==null,count:listDevices().length};
  }
  function resetDevices(records){
    if(!Array.isArray(records))throw new Error('Reset device data must be an array.');
    const normalized=records.map((record,index)=>normalizeDevice(record,record.id||'DM-'+String(index+1).padStart(3,'0')));
    const ids=new Set(),ips=new Set();for(const d of normalized){if(ids.has(d.id))throw new Error('Reset device data contains duplicate IDs.');if(d.ip&&ips.has(d.ip))throw new Error('Reset device data contains duplicate IP addresses.');ids.add(d.id);if(d.ip)ips.add(d.ip);}
    db.transaction(()=>{db.prepare('DELETE FROM devices').run();for(const d of normalized)db.prepare('INSERT INTO devices (id,branch_id,parent_device_id,device_type,name,hostname,vendor,model,management_ip,mac_address,management_vlan,location,status,notes) VALUES (@id,@branchId,@parentDeviceId,@deviceType,@name,@hostname,@vendor,@model,@ip,@macAddress,@vlan,@location,@status,@notes)').run(d);db.prepare('INSERT INTO audit_events (id,action,entity_type,entity_id,details_json) VALUES (?,?,?,?,?)').run(crypto.randomUUID(),'device.demo_reset','device','all',JSON.stringify({restoredCount:normalized.length}));})();
    return listDevices();
  }


  function mapPort(row) {
    return { id:row.id, deviceId:row.device_id, deviceName:row.device_name, branch:row.branch_name,
      portNumber:row.port_number, name:row.name, status:row.status==='up'?'Up':row.status==='down'?'Down':'Unknown',
      vlanId:row.vlan_id, ipAddress:row.ip_address, details:row.details, source:row.source, updated:row.updated_at };
  }
  const portSelect = 'SELECT p.*,d.name AS device_name,b.name AS branch_name FROM device_ports p JOIN devices d ON d.id=p.device_id JOIN branches b ON b.id=d.branch_id';
  function listSwitchPorts(deviceId) {
    if (deviceId !== undefined && deviceId !== null) {
      const id=cleanText(deviceId,'Switch ID',48);
      return db.prepare(portSelect+' WHERE p.device_id=? ORDER BY p.port_number').all(id).map(mapPort);
    }
    return db.prepare(portSelect+' ORDER BY b.name COLLATE NOCASE,d.name COLLATE NOCASE,p.port_number').all().map(mapPort);
  }
  function saveSwitchPort(input) {
    if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Switch port payload is invalid.');
    const deviceId=cleanText(input.deviceId||'','Switch ID',48);
    const device=db.prepare('SELECT id,device_type FROM devices WHERE id=?').get(deviceId);
    if(!device)throw new Error('The selected switch was not found.');
    if(device.device_type!=='switch')throw new Error('Ports can only be assigned to a switch.');
    const portNumber=Number(input.portNumber);
    if(!Number.isInteger(portNumber)||portNumber<1||portNumber>1024)throw new Error('Port number must be between 1 and 1024.');
    const name=cleanText(input.name||'','Port name',100);
    const rawStatus=cleanText(input.status||'Unknown','Port status',16);
    const statusMap={Up:'up',Down:'down',Unknown:'unknown',up:'up',down:'down',unknown:'unknown'};
    const status=statusMap[rawStatus];if(!status)throw new Error('Unsupported port status.');
    const vlanId=input.vlanId===''||input.vlanId===null||input.vlanId===undefined?null:Number(input.vlanId);
    if(vlanId!==null&&(!Number.isInteger(vlanId)||vlanId<1||vlanId>4094))throw new Error('Port VLAN must be between 1 and 4094.');
    const ipAddress=cleanText(input.ipAddress||'','Port IP address',45);
    if(ipAddress){const parts=ipAddress.split('.');if(parts.length!==4||!parts.every(part=>/^\d{1,3}$/.test(part)&&Number(part)>=0&&Number(part)<=255))throw new Error('Port IP address must be a valid IPv4 address.');}
    const details=cleanText(input.details||'','Port details',500);
    const id=cleanText(input.id||deviceId+'-P'+String(portNumber).padStart(3,'0'),'Port ID',100);
    if(!/^[A-Za-z0-9._-]{1,100}$/.test(id))throw new Error('Port ID contains unsupported characters.');
    const existing=db.prepare('SELECT id FROM device_ports WHERE device_id=? AND port_number=?').get(deviceId,portNumber);
    if(existing&&existing.id!==id)throw new Error('This port number is already registered for the switch.');
    db.transaction(()=>{
      db.prepare(`INSERT INTO device_ports(id,device_id,port_number,name,status,vlan_id,ip_address,details,source,updated_at)
      VALUES(@id,@deviceId,@portNumber,@name,@status,@vlanId,@ipAddress,@details,'manual',@updatedAt)
      ON CONFLICT(id) DO UPDATE SET device_id=excluded.device_id,port_number=excluded.port_number,name=excluded.name,status=excluded.status,vlan_id=excluded.vlan_id,ip_address=excluded.ip_address,details=excluded.details,source='manual',updated_at=excluded.updated_at`)
      .run({id,deviceId,portNumber,name,status,vlanId,ipAddress,details,updatedAt:new Date().toISOString()});
      db.prepare('INSERT INTO audit_events(id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?)')
      .run(crypto.randomUUID(),existing?'switch_port.updated':'switch_port.created','switch_port',id,JSON.stringify({deviceId,portNumber,status,vlanId}));
    })();
    return listSwitchPorts(deviceId).find(port=>port.id===id);
  }
  function deleteSwitchPort(id) {
    const cleanId=cleanText(id,'Port ID',100);
    const existing=db.prepare('SELECT id,device_id,port_number FROM device_ports WHERE id=?').get(cleanId);
    if(!existing)return {deleted:false,reason:'not_found'};
    db.transaction(()=>{
      db.prepare('DELETE FROM device_ports WHERE id=?').run(cleanId);
      db.prepare('INSERT INTO audit_events(id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?)')
      .run(crypto.randomUUID(),'switch_port.deleted','switch_port',cleanId,JSON.stringify({deviceId:existing.device_id,portNumber:existing.port_number}));
    })();
    return {deleted:true};
  }

  function getStatus() {
    return {
      ready: true, engine: 'SQLite',
      journalMode: db.pragma('journal_mode', { simple: true }),
      foreignKeys: db.pragma('foreign_keys', { simple: true }) === 1,
      branchCount: db.prepare('SELECT COUNT(*) AS count FROM branches').get().count,
      deviceCount: db.prepare('SELECT COUNT(*) AS count FROM devices').get().count,
      switchPortCount: db.prepare('SELECT COUNT(*) AS count FROM device_ports').get().count
    };
  }
  return { listBranches, saveBranch, deleteBranch, resetBranches, importLegacyBranches, listDevices, saveDevice, deleteDevice, importLegacyDevices, resetDevices, listSwitchPorts, saveSwitchPort, deleteSwitchPort, getStatus, close: () => db.close() };
}
module.exports = { createDatabase, DEFAULT_BRANCHES };
