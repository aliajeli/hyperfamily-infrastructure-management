import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';

type Input = Record<string, unknown>;
const validId = (id:string) => { if(!/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('Invalid resource id.'); return id; };
const value = (input:Input,key:string,max:number):string => {
  if(typeof input[key] !== 'string' || (input[key] as string).length>max) throw new BadRequestException(`${key} must be a string (max ${max}).`);
  return (input[key] as string).trim();
};

@Injectable()
export class InventoryMutationService {
  constructor(private readonly db:DatabaseService) {}
  private atomic<T>(operation:()=>T):T { return this.db.connection.transaction(operation)(); }
  private audit(actor:string,action:string,type:string,id:string) {
    this.db.connection.prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id) VALUES(?,?,?,?,?)').run(randomUUID(),actor,action,type,id);
  }
  private device(id:string) {
    validId(id); const row=this.db.connection.prepare('SELECT * FROM devices WHERE id=?').get(id) as Record<string,unknown>|undefined;
    if(!row) throw new NotFoundException('Device not found.'); return row;
  }
  private switchDevice(id:string) { const row=this.device(id); if(row.device_type!=='switch') throw new BadRequestException('Manual ports can only be assigned to switch devices.'); return row; }
  private port(id:string) {
    validId(id); const row=this.db.connection.prepare('SELECT * FROM device_ports WHERE id=?').get(id) as Record<string,unknown>|undefined;
    if(!row) throw new NotFoundException('Port not found.'); return row;
  }
  private assertUniqueManagementIp(branchId:string,managementIp:string,excludeId:string) {
    if(!managementIp) return;
    const duplicate=this.db.connection.prepare(
      'SELECT 1 FROM devices WHERE branch_id=? AND management_ip=? AND management_ip<>\'\' AND id<>? LIMIT 1'
    ).get(branchId,managementIp,excludeId);
    if(duplicate) throw new ConflictException('This management IP address is already assigned within the branch.');
  }
  updateDevice(id:string,input:Input,actor:string) {
    return this.atomic(()=>{
      const current=this.device(id);
      const fields:Record<string,{column:string,max:number}>={name:{column:'name',max:160},hostname:{column:'hostname',max:160},vendor:{column:'vendor',max:100},model:{column:'model',max:120},managementIp:{column:'management_ip',max:64},macAddress:{column:'mac_address',max:32},location:{column:'location',max:160},notes:{column:'notes',max:2000}};
      const sets:string[]=[]; const params:Record<string,unknown>={id};
      for(const [key,field] of Object.entries(fields)) if(input[key]!==undefined) { const v=value(input,key,field.max); if(key==='name'&&!v) throw new BadRequestException('Device name is required.'); sets.push(field.column+'=@'+key); params[key]=v; }
      if(input.deviceType!==undefined) { const v=value(input,'deviceType',32); if(!['router','switch','access_point','nvr','camera','checkout','client','pos','server','printer','scale','pda','other'].includes(v)) throw new BadRequestException('Invalid device type.'); sets.push('device_type=@deviceType'); params.deviceType=v; }
      if(input.status!==undefined) { const v=value(input,'status',20); if(!['unknown','maintenance'].includes(v)) throw new BadRequestException('Device status is measured automatically and cannot be set by hand. Send maintenance to pin a device out of automatic updates.'); sets.push('status=@status'); params.status=v; }
      if(input.managementVlan!==undefined) { const v=input.managementVlan===null?null:Number(input.managementVlan); if(v!==null&&(!Number.isInteger(v)||v<1||v>4094)) throw new BadRequestException('Invalid management VLAN.'); sets.push('management_vlan=@managementVlan'); params.managementVlan=v; }
      if(input.branchId!==undefined) { const branchId=validId(value(input,'branchId',36)); if(!this.db.connection.prepare('SELECT 1 FROM branches WHERE id=?').get(branchId)) throw new NotFoundException('Branch not found.'); sets.push('branch_id=@branchId'); params.branchId=branchId; }
      const targetBranchId=String(params.branchId??current.branch_id);
      const targetManagementIp=String(params.managementIp??current.management_ip??'');
      const targetType=String(params.deviceType??current.device_type);
      if (targetType === 'router' && this.db.connection.prepare("SELECT 1 FROM devices WHERE branch_id=? AND device_type='router' AND id<>? LIMIT 1").get(targetBranchId,id)) {
        throw new ConflictException('Each branch can have only one router.');
      }
      this.assertUniqueManagementIp(targetBranchId,targetManagementIp,id);
      if(!sets.length) throw new BadRequestException('No supported fields supplied.');
      sets.push("updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
      this.db.connection.prepare('UPDATE devices SET '+sets.join(',')+' WHERE id=@id').run(params);
      this.audit(actor,'device.updated','device',id); return this.device(id);
    });
  }
  deleteDevice(id:string,actor:string) {
    return this.atomic(()=>{
      this.device(id);
      this.db.connection.prepare('DELETE FROM devices WHERE id=?').run(id);
      this.audit(actor,'device.deleted','device',id); return {success:true};
    });
  }
  updatePort(deviceId:string,portId:string,input:Input,actor:string) {
    return this.atomic(()=>{
      this.switchDevice(deviceId); const port=this.port(portId);
      if(port.device_id!==deviceId) throw new NotFoundException('Port not found on this device.');
      const sets:string[]=[]; const params:Record<string,unknown>={id:portId};
      if(input.portNumber!==undefined) { const n=Number(input.portNumber); if(!Number.isInteger(n)||n<1||n>4096) throw new BadRequestException('portNumber must be between 1 and 4096.'); sets.push('port_number=@portNumber'); params.portNumber=n; }
      for(const [key,column,max] of [['name','name',100],['ipAddress','ip_address',64],['details','details',1000]] as const) if(input[key]!==undefined) { sets.push(column+'=@'+key); params[key]=value(input as Input,key,max); }
      if(input.status!==undefined) { const v=value(input,'status',20); if(!['unknown','up','down'].includes(v)) throw new BadRequestException('Invalid port status.'); sets.push('status=@status'); params.status=v; }
      if(input.vlanId!==undefined) { const v=input.vlanId===null?null:Number(input.vlanId); if(v!==null&&(!Number.isInteger(v)||v<1||v>4094)) throw new BadRequestException('Invalid VLAN.'); sets.push('vlan_id=@vlanId'); params.vlanId=v; }
      if(!sets.length) throw new BadRequestException('No supported fields supplied.');
      sets.push("updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
      try { this.db.connection.prepare('UPDATE device_ports SET '+sets.join(',')+' WHERE id=@id').run(params); }
      catch(error) { if(String(error).includes('UNIQUE')) throw new ConflictException('This port number already exists on the device.'); throw error; }
      this.audit(actor,'device_port.updated','device_port',portId);
      return this.port(portId);
    });
  }
  deletePort(deviceId:string,portId:string,actor:string) {
    return this.atomic(()=>{
      this.switchDevice(deviceId); const port=this.port(portId);
      if(port.device_id!==deviceId) throw new NotFoundException('Port not found on this device.');
      this.db.connection.prepare('DELETE FROM device_ports WHERE id=?').run(portId);
      this.audit(actor,'device_port.deleted','device_port',portId); return {success:true};
    });
  }
}
