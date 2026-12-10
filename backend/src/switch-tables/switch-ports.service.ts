import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';

type Input = Record<string, unknown>;

export type SwitchPortRow = {
  id: string;
  device_id: string;
  port_number: number;
  name: string;
  status: 'unknown' | 'up' | 'down';
  vlan_id: number | null;
  ip_address: string;
  details: string;
  /**
   * `manual` — entered here; `device` — read from the switch by the console.
   *
   * `snmp` is kept for rows written by an older version and is never produced again.
   */
  source: 'manual' | 'device' | 'snmp';
  updated_at: string;
};

export type PortDiscovery = {
  deviceId: string;
  deviceName: string;
  host: string;
  sysName: string;
  sysDescr: string;
  discovered: {
    portNumber: number;
    name: string;
    status: 'up' | 'down';
    vlanId: number | null;
    details: string;
  }[];
  /** Ports that already existed manually and were therefore left untouched. */
  keptManual: number;
  checkedAt: string;
};

const PORT_FIELDS = ['portNumber', 'name', 'status', 'vlanId', 'ipAddress', 'details'] as const;
export const SWITCH_PORT_FIELDS = PORT_FIELDS;

const optionalText = (value: unknown, field: string, max: number): string => {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new BadRequestException(field + ' must be text.');
  const trimmed = value.trim();
  if (trimmed.length > max) throw new BadRequestException(field + ' is longer than ' + max + ' characters.');
  return trimmed;
};

const isIpv4 = (value: string): boolean => {
  const parts = value.split('.');
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
};

@Injectable()
export class SwitchPortsService {
  constructor(private readonly db: DatabaseService) {}

  /** Ports are only meaningful for a switch; every route checks this first. */
  private requireSwitch(deviceId: string): { id: string; name: string; host: string; branchId: string } {
    const row = this.db.connection
      .prepare('SELECT id, name, device_type, management_ip, branch_id FROM devices WHERE id=?')
      .get(deviceId) as { id: string; name: string; device_type: string; management_ip: string; branch_id: string } | undefined;
    if (!row) throw new NotFoundException('Device not found.');
    if (row.device_type !== 'switch') {
      throw new BadRequestException('Switch ports can only be managed for a device of type Switch.');
    }
    return { id: row.id, name: row.name, host: row.management_ip ?? '', branchId: row.branch_id };
  }

  list(deviceId: string): SwitchPortRow[] {
    this.requireSwitch(deviceId);
    const rows = this.db.connection
      .prepare('SELECT * FROM device_ports WHERE device_id=? ORDER BY port_number')
      .all(deviceId) as SwitchPortRow[];
    /**
     * Show the address that was resolved for a port, not only the one an operator
     * typed. `device_ports.ip_address` stays the operator's own note — it is what an
     * update writes — while a resolved address is joined in here so the map answers
     * "which IP is on this port" without anyone filling the field by hand.
     */
    const resolved = this.db.connection
      .prepare(
        `SELECT interface_name AS interfaceName, ip_address AS ip, mac, last_seen_at AS seen
           FROM switch_ip_bindings WHERE device_id = ? AND interface_name <> ''
           ORDER BY last_seen_at DESC`,
      )
      .all(deviceId) as { interfaceName: string; ip: string; mac: string; seen: string }[];
    if (!resolved.length) return rows;
    const byInterface = new Map<string, { ip: string; mac: string; seen: string }[]>();
    for (const entry of resolved) {
      const list = byInterface.get(entry.interfaceName) ?? [];
      list.push(entry);
      byInterface.set(entry.interfaceName, list);
    }
    return rows.map((row) => {
      const match = byInterface.get(row.name) ?? byInterface.get('Port ' + row.port_number) ?? [];
      if (!match.length) return row;
      return {
        ...row,
        // A typed address is a decision; a resolved one is an observation. The decision
        // wins until it is cleared, which is why the resolved list rides along.
        ip_address: row.ip_address || match[0].ip,
      };
    });
  }

  create(deviceId: string, input: Input, actorId: string): SwitchPortRow {
    this.requireSwitch(deviceId);
    const values = this.validate(input);
    const id = randomUUID();
    try {
      this.db.connection
        .prepare(
          'INSERT INTO device_ports(id,device_id,port_number,name,status,vlan_id,ip_address,details,source) VALUES(?,?,?,?,?,?,?,?,?)',
        )
        .run(id, deviceId, values.portNumber, values.name, values.status, values.vlanId, values.ipAddress, values.details, 'manual');
    } catch (error) {
      if (String(error).includes('UNIQUE')) throw new ConflictException('This port number already exists on the device.');
      throw error;
    }
    this.audit(actorId, 'switch_port.created', id, { portNumber: values.portNumber });
    return this.get(id);
  }

  update(deviceId: string, portId: string, input: Input, actorId: string): SwitchPortRow {
    this.requireSwitch(deviceId);
    const existing = this.get(portId);
    if (existing.device_id !== deviceId) throw new NotFoundException('Port not found on this device.');
    const values = this.validate({ ...existing, ...input, portNumber: input.portNumber ?? existing.port_number });
    try {
      this.db.connection
        .prepare(
          'UPDATE device_ports SET port_number=?, name=?, status=?, vlan_id=?, ip_address=?, details=?, updated_at=strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\') WHERE id=?',
        )
        .run(values.portNumber, values.name, values.status, values.vlanId, values.ipAddress, values.details, portId);
    } catch (error) {
      if (String(error).includes('UNIQUE')) throw new ConflictException('This port number already exists on the device.');
      throw error;
    }
    this.audit(actorId, 'switch_port.updated', portId, { portNumber: values.portNumber });
    return this.get(portId);
  }

  remove(deviceId: string, portId: string, actorId: string): { success: boolean } {
    this.requireSwitch(deviceId);
    const existing = this.get(portId);
    if (existing.device_id !== deviceId) throw new NotFoundException('Port not found on this device.');
    this.db.connection.prepare('DELETE FROM device_ports WHERE id=?').run(portId);
    this.audit(actorId, 'switch_port.deleted', portId, { portNumber: existing.port_number });
    return { success: true };
  }

  /**
   * Read the switch's interface table over SNMP and remember the result.
   *
   * Three rules matter here:
   *  - a port the operator entered by hand is never destroyed by a probe; it is
   *    kept and only its status/VLAN is refreshed, because the manual row may
   *    carry a cable or patch-panel note nothing on the switch knows about;
   *  - a port that disappeared from the switch is removed only when this same
   *    device previously recorded it from SNMP, never when it was manual;
   *  - a failed probe writes nothing at all, so a flaky network cannot wipe the
   *    inventory.
   */
  private get(portId: string): SwitchPortRow {
    const row = this.db.connection.prepare('SELECT * FROM device_ports WHERE id=?').get(portId) as SwitchPortRow | undefined;
    if (!row) throw new NotFoundException('Port not found.');
    return row;
  }

  private validate(input: Input) {
    const portNumber = Number(input.portNumber);
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 4096) {
      throw new BadRequestException('portNumber must be between 1 and 4096.');
    }
    const status = typeof input.status === 'string' ? input.status : 'unknown';
    if (!['unknown', 'up', 'down'].includes(status)) throw new BadRequestException('Invalid port status.');
    const vlanRaw = input.vlanId;
    const vlanId = vlanRaw === undefined || vlanRaw === null || vlanRaw === '' ? null : Number(vlanRaw);
    if (vlanId !== null && (!Number.isInteger(vlanId) || vlanId < 1 || vlanId > 4094)) {
      throw new BadRequestException('vlanId must be between 1 and 4094.');
    }
    const ipAddress = optionalText(input.ipAddress, 'ipAddress', 64);
    if (ipAddress && !isIpv4(ipAddress)) throw new BadRequestException('ipAddress must be an IPv4 address.');
    return {
      portNumber,
      name: optionalText(input.name, 'name', 100),
      status,
      vlanId,
      ipAddress,
      details: optionalText(input.details, 'details', 1000),
    };
  }

  /**
   * SNMP discovery, removed.
   *
   * Reported: *if SNMP is not needed at all, remove it.* The port table was already being read
   * from the console — the same session that logs in and runs `enable` — and the SNMP path was a
   * second way to learn the same thing that required a community string, an agent and UDP/161 to
   * be open. Keeping it as a button that could only fail was worse than removing it, so the
   * route stays (an older client must get an answer, not a 404) and it explains where the ports
   * actually come from.
   */
  async discover(deviceId: string): Promise<never> {
    this.requireSwitch(deviceId);
    throw new BadRequestException(
      'Ports are read from the switch itself now: open the terminal, log in, then press "Read switch" — ' +
        'the console collects the port table, the VLANs, the forwarding table and the addresses from that ' +
        'one session. SNMP is no longer used anywhere in this application.',
    );
  }

  private audit(actorId: string, action: string, entityId: string, details: Record<string, unknown>): void {
    this.db.connection
      .prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(), actorId, action, 'device_port', entityId, JSON.stringify(details));
  }
}
