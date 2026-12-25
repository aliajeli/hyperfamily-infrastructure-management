import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { MonitoringService } from '../monitoring/monitoring.service';
import { DEVICE_STATUSES, isOperatorSettableStatus, validIpv4 } from './device-status';

type Input = Record<string, unknown>;
const text = (value: unknown, field: string, max = 200): string => {
  if (typeof value !== 'string' || value.length > max) throw new BadRequestException(`${field} must be a string (max ${max}).`);
  return value.trim();
};
const optionalText = (value: unknown, field: string, max = 200): string => value === undefined ? '' : text(value, field, max);
const idParam = (id: string): string => {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('Invalid resource id.');
  return id;
};

@Injectable()
export class InventoryService {
  constructor(private readonly db: DatabaseService, private readonly monitoring?: MonitoringService) {}
  private atomic<T>(operation: () => T): T { return this.db.connection.transaction(operation)(); }

  /**
   * The form may only pin a device to `maintenance` or clear it back to
   * `unknown` (meaning "let the next probe decide"). A typed `online`,
   * `warning` or `offline` is rejected: those are measurements.
   */
  private operatorStatus(value: unknown): 'maintenance' | 'unknown' | null {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string') throw new BadRequestException('status must be a string.');
    const status = value.trim();
    if (!(DEVICE_STATUSES as readonly string[]).includes(status)) throw new BadRequestException('Invalid device status.');
    if (!isOperatorSettableStatus(status)) {
      throw new BadRequestException(
        'Device status is measured automatically. Send maintenance to pin a device out of automatic updates, or omit status.',
      );
    }
    return status;
  }

  /**
   * Probe a freshly registered device in the background. The HTTP response
   * must not wait for a network round trip, so this is fired and forgotten;
   * failures are already recorded on the monitoring side.
   */
  private queueInitialProbe(deviceId: string): void {
    setImmediate(() => {
      this.monitoring?.checkRegisteredDevices([deviceId], null).catch(() => {
        // The scheduled scheduler retries; a failed first probe is not fatal.
      });
    });
  }

  listBranches() {
    return this.db.connection.prepare(`SELECT b.*, (SELECT COUNT(*) FROM devices d WHERE d.branch_id=b.id) AS device_count FROM branches b ORDER BY b.name COLLATE NOCASE`).all();
  }
  getBranch(id: string) {
    const row = this.db.connection.prepare('SELECT * FROM branches WHERE id=?').get(idParam(id));
    if (!row) throw new NotFoundException('Branch not found.');
    return row;
  }
  createBranch(input: Input, actorId: string) {
    const name = text(input.name, 'name', 120);
    if (!name) throw new BadRequestException('Branch name is required.');
    const id = randomUUID();
    try {
      this.atomic(() => {
        this.db.connection.prepare(`INSERT INTO branches (id,name,warehouse_id,manager_name,manager_phone,deputy_name,deputy_phone,link_1,link_2,link_3)
          VALUES (@id,@name,@warehouse_id,@manager_name,@manager_phone,@deputy_name,@deputy_phone,@link_1,@link_2,@link_3)`)
          .run({id,name,warehouse_id:optionalText(input.warehouseId,'warehouseId',80),manager_name:optionalText(input.managerName,'managerName',120),manager_phone:optionalText(input.managerPhone,'managerPhone',40),deputy_name:optionalText(input.deputyName,'deputyName',120),deputy_phone:optionalText(input.deputyPhone,'deputyPhone',40),link_1:optionalText(input.link1,'link1',500),link_2:optionalText(input.link2,'link2',500),link_3:optionalText(input.link3,'link3',500)});
        const iloTable = this.db.connection.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='branch_ilos'").get();
        if (iloTable) this.db.connection.prepare("INSERT OR IGNORE INTO branch_ilos(branch_id,name) VALUES(?,'iLO')").run(id);
        this.audit(actorId,'branch.created','branch',id);
      });
    } catch (error) { if (String(error).includes('UNIQUE')) throw new ConflictException('A branch with this name already exists.'); throw error; }
    return this.getBranch(id);
  }
  updateBranch(id: string, input: Input, actorId: string) {
    idParam(id); this.getBranch(id);
    const fields: Record<string,string> = {name:'name',warehouseId:'warehouse_id',managerName:'manager_name',managerPhone:'manager_phone',deputyName:'deputy_name',deputyPhone:'deputy_phone',link1:'link_1',link2:'link_2',link3:'link_3'};
    const limits: Record<string,number> = {name:120,warehouseId:80,managerName:120,managerPhone:40,deputyName:120,deputyPhone:40,link1:500,link2:500,link3:500};
    const sets:string[]=[]; const values:Record<string,string>={id};
    for (const [key,column] of Object.entries(fields)) if (input[key] !== undefined) { const value=text(input[key],key,limits[key]); if(key==='name'&&!value) throw new BadRequestException('Branch name is required.'); sets.push(column+'=@'+key); values[key]=value; }
    if (!sets.length) throw new BadRequestException('No supported fields supplied.');
    sets.push("updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    try { this.atomic(() => { this.db.connection.prepare('UPDATE branches SET '+sets.join(',')+' WHERE id=@id').run(values); this.audit(actorId,'branch.updated','branch',id); }); }
    catch(error) { if(String(error).includes('UNIQUE')) throw new ConflictException('A branch with this name already exists.'); throw error; }
    return this.getBranch(id);
  }
  deleteBranch(id: string, actorId: string) {
    idParam(id);
    return this.atomic(() => {
      this.getBranch(id);
      const count=(this.db.connection.prepare('SELECT COUNT(*) AS count FROM devices WHERE branch_id=?').get(id) as {count:number}).count;
      if(count) throw new ConflictException('Branch cannot be deleted while devices are assigned to it.');
      this.db.connection.prepare('DELETE FROM branches WHERE id=?').run(id);
      this.audit(actorId,'branch.deleted','branch',id); return {success:true};
    });
  }

  listDevices(branchId?: string, type?: string) {
    if(branchId) idParam(branchId);
    if(type && !/^(router|switch|access_point|nvr|camera|checkout|client|pos|server|printer|scale|pda|other)$/.test(type)) throw new BadRequestException('Invalid device type.');
    const where:string[]=[]; const values:Record<string,string>={};
    if(branchId){where.push('d.branch_id=@branchId');values.branchId=branchId;}
    if(type){where.push('d.device_type=@type');values.type=type;}
    return this.db.connection.prepare('SELECT d.*,b.name AS branch_name FROM devices d JOIN branches b ON b.id=d.branch_id '+(where.length?'WHERE '+where.join(' AND '):'')+' ORDER BY b.name,d.name').all(values);
  }
  createDevice(input: Input, actorId: string) {
    const branchId=idParam(text(input.branchId,'branchId',36));
    this.getBranch(branchId);
    const name=text(input.name,'name',160); if(!name) throw new BadRequestException('Device name is required.');
    const types=['router','switch','access_point','nvr','camera','checkout','client','pos','server','printer','scale','pda','other'];
    const type=text(input.deviceType,'deviceType',32); if(!types.includes(type)) throw new BadRequestException('Invalid device type.');
    // Status is measured by the monitoring probe, not chosen in the form. The
    // only value an operator may still send is 'maintenance' (pin the device
    // out of automatic updates). Anything else is rejected so the inventory
    // cannot record an unmeasured opinion.
    const pinnedStatus=this.operatorStatus(input.status);
    const vlan=input.managementVlan===undefined||input.managementVlan===null?null:Number(input.managementVlan);
    if(vlan!==null&&(!Number.isInteger(vlan)||vlan<1||vlan>4094)) throw new BadRequestException('managementVlan must be between 1 and 4094.');
    const id=randomUUID();
    const managementIp=optionalText(input.managementIp,'managementIp',64);
    return this.atomic(() => {
      if (type === 'router' && this.db.connection.prepare("SELECT 1 FROM devices WHERE branch_id=? AND device_type='router' LIMIT 1").get(branchId)) {
        throw new ConflictException('Each branch can have only one router.');
      }
      this.assertUniqueManagementIp(branchId,managementIp);
      this.db.connection.prepare(`INSERT INTO devices(id,branch_id,device_type,name,hostname,vendor,model,management_ip,mac_address,management_vlan,location,status,notes)
        VALUES(@id,@branchId,@type,@name,@hostname,@vendor,@model,@ip,@mac,@vlan,@location,@status,@notes)`).run({id,branchId,type,name,hostname:optionalText(input.hostname,'hostname',160),vendor:optionalText(input.vendor,'vendor',100),model:optionalText(input.model,'model',120),ip:managementIp,mac:optionalText(input.macAddress,'macAddress',32),vlan,location:optionalText(input.location,'location',160),status:pinnedStatus??'unknown',notes:optionalText(input.notes,'notes',2000)});
      this.audit(actorId,'device.created','device',id);
      // A new device with a usable management address is measured immediately
      // so it never appears in the inventory as an unexplained 'unknown'.
      const row=this.db.connection.prepare('SELECT * FROM devices WHERE id=?').get(id) as {management_ip?:string}|undefined;
      if(managementIp && validIpv4(managementIp) && pinnedStatus===null) this.queueInitialProbe(id);
      return row;
    });
  }
  listPorts(deviceId: string) {
    idParam(deviceId); this.requireSwitchDevice(deviceId);
    return this.db.connection.prepare('SELECT * FROM device_ports WHERE device_id=? ORDER BY port_number').all(deviceId);
  }
  createPort(deviceId: string, input: Input, actorId: string) {
    idParam(deviceId);
    const number=Number(input.portNumber); if(!Number.isInteger(number)||number<1||number>4096) throw new BadRequestException('portNumber must be between 1 and 4096.');
    const status=input.status===undefined?'unknown':text(input.status,'status',20);
    if(!['unknown','up','down'].includes(status)) throw new BadRequestException('Invalid port status.');
    const vlan=input.vlanId===undefined||input.vlanId===null?null:Number(input.vlanId);
    if(vlan!==null&&(!Number.isInteger(vlan)||vlan<1||vlan>4094)) throw new BadRequestException('vlanId must be between 1 and 4094.');
    const id=randomUUID();
    try { return this.atomic(() => {
      this.requireSwitchDevice(deviceId);
      this.db.connection.prepare('INSERT INTO device_ports(id,device_id,port_number,name,status,vlan_id,ip_address,details,source) VALUES(?,?,?,?,?,?,?,?,\'manual\')').run(id,deviceId,number,optionalText(input.name,'name',100),status,vlan,optionalText(input.ipAddress,'ipAddress',64),optionalText(input.details,'details',1000));
      this.audit(actorId,'device_port.created','device_port',id); return this.db.connection.prepare('SELECT * FROM device_ports WHERE id=?').get(id);
    }); } catch(error) { if(String(error).includes('UNIQUE')) throw new ConflictException('This port number already exists on the device.'); throw error; }
  }
  private assertUniqueManagementIp(branchId:string,managementIp:string,excludeId?:string) {
    if(!managementIp) return;
    const duplicate=this.db.connection.prepare(
      'SELECT 1 FROM devices WHERE branch_id=? AND management_ip=? AND management_ip<>\'\' AND id<>COALESCE(?,\'\') LIMIT 1'
    ).get(branchId,managementIp,excludeId??'');
    if(duplicate) throw new ConflictException('This management IP address is already assigned within the branch.');
  }
  private requireDevice(id:string) { const row=this.db.connection.prepare('SELECT id FROM devices WHERE id=?').get(id); if(!row) throw new NotFoundException('Device not found.'); }
  private requireSwitchDevice(id:string) { const row=this.db.connection.prepare('SELECT device_type FROM devices WHERE id=?').get(id) as {device_type:string}|undefined; if(!row) throw new NotFoundException('Device not found.'); if(row.device_type!=='switch') throw new BadRequestException('Manual ports can only be assigned to switch devices.'); }
  private audit(actorId:string,action:string,entity:string,id:string) {
    this.db.connection.prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id) VALUES(?,?,?,?,?)').run(randomUUID(),actorId,action,entity,id);
  }
}
