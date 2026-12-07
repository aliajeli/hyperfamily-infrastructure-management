import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { openSecret } from '../cameras/camera-crypto';
import { DatabaseService } from '../database/database.service';
import {
  SNMP_OIDS,
  SnmpError,
  oidIndex,
  snmpGet,
  walkTable,
  type SnmpOptions,
  type SnmpValue,
} from './snmp.client';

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
  source: 'manual' | 'snmp';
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
  async discover(deviceId: string, input: Input, actorId: string): Promise<PortDiscovery> {
    const device = this.requireSwitch(deviceId);
    if (!device.host) {
      throw new BadRequestException('This switch has no management IP address, so it cannot be queried over SNMP.');
    }
    if (!isIpv4(device.host)) {
      throw new BadRequestException('The management address of this switch is not an IPv4 address.');
    }
    const community = this.community(input, deviceId);
    // The port is overridable so a switch on a non-standard agent port, and a
    // test agent on an unprivileged port, can both be queried.
    // Port precedence: the request wins (so a one-off probe can override), then
    // the port saved on the switch Settings page, then the default. The saved port
    // used to be ignored, which silently sent the request to 161 on a device
    // configured for another agent port.
    const options: SnmpOptions = {
      host: device.host,
      community,
      port: Number(input.port ?? this.storedPort(deviceId) ?? process.env.HYPERFAMILY_SNMP_PORT ?? 161),
      timeoutMs: 4000,
    };

    let interfaces: PortDiscovery['discovered'];
    let sysName = '';
    let sysDescr = '';
    try {
      const [name, descr, count] = await snmpGet([SNMP_OIDS.sysName, SNMP_OIDS.sysDescr, SNMP_OIDS.ifNumber], options);
      sysName = String(name?.value ?? '');
      sysDescr = String(descr?.value ?? '');
      const interfaceCount = Number(count?.value ?? 0);
      if (!Number.isInteger(interfaceCount) || interfaceCount < 1 || interfaceCount > 4096) {
        throw new BadRequestException('The switch reported an unusable interface count (' + String(count?.value) + ').');
      }
      interfaces = await this.readInterfaces(interfaceCount, options);
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      if (error instanceof SnmpError) {
        throw new BadRequestException(
          error.kind === 'authorization'
            ? 'The switch rejected the community string. Check the SNMP community configured on the device.'
            : error.kind === 'unreachable'
              ? 'The switch is not reachable over SNMP: ' + error.message
              : 'SNMP discovery failed: ' + error.message,
        );
      }
      throw new BadRequestException('SNMP discovery failed: ' + (error as Error).message);
    }

    const discovery = this.persist(deviceId, interfaces);
    this.audit(actorId, 'switch_port.discovered', deviceId, { ports: interfaces.length });
    return {
      deviceId,
      deviceName: device.name,
      host: device.host,
      sysName,
      sysDescr,
      discovered: interfaces,
      keptManual: discovery.keptManual,
      checkedAt: new Date().toISOString(),
    };
  }

  /**
   * Read `ifDescr`, `ifAlias`, `ifOperStatus` and the PVID for every interface.
   *
   * Physical interfaces are `ifType` 6 (ethernetCsmacd). Loopback, VLAN and
   * tunnel pseudo-interfaces are excluded, because listing "Vlan1" as a port in
   * a patch panel is misleading.
   */
  private async readInterfaces(count: number, options: SnmpOptions): Promise<PortDiscovery['discovered']> {
    const indices = Array.from({ length: count }, (_, index) => index + 1);
    // One walk for the whole table instead of one GET per column per port. The
    // previous shape sent six serial chains of `count` datagrams — 144 round
    // trips on a 24-port switch — so a slow or filtering device timed out during
    // discovery and looked like "SNMP does not work" even though a single GET
    // answered. A walk asks for a block at a time and stops at the table's end.
    const rows = await walkTable(
      [SNMP_OIDS.ifDescr, SNMP_OIDS.ifAlias, SNMP_OIDS.ifOperStatus, SNMP_OIDS.ifType, SNMP_OIDS.dot1qPvid, SNMP_OIDS.ifHighSpeed],
      { ...options, maxRows: Math.max(256, count * 8) },
    );
    // Split the walked varbinds back into per-column maps, keyed by ifIndex.
    const byColumn = new Map<string, Map<number, SnmpValue['value']>>();
    for (const row of rows) {
      const column = [SNMP_OIDS.ifDescr, SNMP_OIDS.ifAlias, SNMP_OIDS.ifOperStatus, SNMP_OIDS.ifType, SNMP_OIDS.ifHighSpeed, SNMP_OIDS.dot1qPvid].find(
        (candidate) => row.oid.startsWith(candidate + '.'),
      );
      if (!column) continue;
      // Prefer the instance suffix the walker recorded; fall back to the last arc.
      const numeric = Number(row.index ?? oidIndex(row.oid));
      if (!Number.isInteger(numeric)) continue;
      const index = numeric;
      if (!byColumn.has(column)) byColumn.set(column, new Map());
      byColumn.get(column)!.set(index, row.value);
    }
    const descr = byColumn.get(SNMP_OIDS.ifDescr) ?? new Map();
    const alias = byColumn.get(SNMP_OIDS.ifAlias) ?? new Map();
    const oper = byColumn.get(SNMP_OIDS.ifOperStatus) ?? new Map();
    const type = byColumn.get(SNMP_OIDS.ifType) ?? new Map();
    const pvid = byColumn.get(SNMP_OIDS.dot1qPvid) ?? new Map();
    const speed = byColumn.get(SNMP_OIDS.ifHighSpeed) ?? new Map();
    const ports: PortDiscovery['discovered'] = [];
    for (const index of indices) {
      const name = String(descr.get(index) ?? '').trim();
      const kind = Number(type.get(index));
      const status = Number(oper.get(index));
      // ifType 6 is ethernetCsmacd; when a device does not answer the type at all
      // the interface is still shown rather than silently dropped.
      if (Number.isFinite(kind) && kind !== 6) continue;
      if (!name && !Number.isFinite(status)) continue;
      const vlanValue = pvid.get(index);
      const vlan = Number(vlanValue);
      const speedValue = Number(speed.get(index));
      const alias10 = String(alias.get(index) ?? '').trim();
      ports.push({
        portNumber: index,
        // ifAlias is the operator-assigned description on real switches, so it
        // wins over the interface name ("GigabitEthernet0/1/1").
        name: (alias10 || name || 'Port ' + index).slice(0, 100),
        status: status === 1 ? 'up' : status === 2 ? 'down' : 'down',
        vlanId: Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094 ? vlan : null,
        details: [
          name && alias10 ? name : '',
          Number.isFinite(speedValue) && speedValue > 0 ? speedValue + ' Mb/s' : '',
        ].filter(Boolean).join(' · ').slice(0, 1000),
      });
    }
    if (ports.length === 0) {
      throw new BadRequestException('The switch answered, but no Ethernet interfaces were found in its MIB tables.');
    }
    return ports;
  }

  /**
   * Write a discovery result in one transaction: refresh manual rows, upsert
   * SNMP rows, and drop SNMP rows the switch no longer reports.
   */
  /**
   * Apply a discovery result. Public because the coexistence rules (a manual row
   * is never destroyed or renamed) are worth testing directly, without a socket.
   */
  persist(deviceId: string, ports: PortDiscovery['discovered']): { keptManual: number } {
    const now = new Date().toISOString();
    const existing = new Map<number, SwitchPortRow>();
    for (const row of this.list(deviceId)) existing.set(row.port_number, row);
    const seen = new Set<number>();
    let keptManual = 0;
    const upsertSnmp = this.db.connection.prepare(
      'INSERT INTO device_ports(id,device_id,port_number,name,status,vlan_id,ip_address,details,source,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?) ' +
        'ON CONFLICT(device_id,port_number) DO UPDATE SET name=excluded.name, status=excluded.status, vlan_id=excluded.vlan_id, ' +
        'details=excluded.details, source=excluded.source, updated_at=excluded.updated_at',
    );
    const upsertManual = this.db.connection.prepare(
      'UPDATE device_ports SET status=?, vlan_id=COALESCE(?, vlan_id), details=?, updated_at=? WHERE id=?',
    );
    this.db.connection.transaction(() => {
      for (const port of ports) {
        seen.add(port.portNumber);
        const row = existing.get(port.portNumber);
        if (row && row.source === 'manual') {
          // Keep the operator's name and note; refresh only measured facts.
          keptManual += 1;
          upsertManual.run(port.status, port.vlanId, row.details || port.details, now, row.id);
          continue;
        }
        upsertSnmp.run(randomUUID(), deviceId, port.portNumber, port.name, port.status, port.vlanId, row?.ip_address ?? '', port.details, 'snmp', now);
      }
      for (const [number, row] of existing) {
        if (seen.has(number)) continue;
        // Only ports this probe owned are removed; a manual row survives.
        if (row.source === 'snmp') this.db.connection.prepare('DELETE FROM device_ports WHERE id=?').run(row.id);
      }
    })();
    return { keptManual };
  }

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
   * The community string is a password: it is read from the request or the
   * stored value, never returned to the browser, and never written to the log.
   *
   * The stored community is set on the switch's Settings page and sealed like
   * every other credential, so an operator who already recorded it once does not
   * have to retype it for every discovery.
   */
  private community(input: Input, deviceId: string): string {
    const provided = typeof input.community === 'string' ? input.community.trim() : '';
    if (provided) return provided;
    const stored = this.storedCommunity(deviceId);
    if (stored) return stored;
    throw new BadRequestException(
      'An SNMP community string is required to query the switch. Save it on the switch Settings page, or send it with the request.',
    );
  }

  /** The SNMP port saved for this device, or null when none was saved. */
  private storedPort(deviceId: string): number | null {
    const row = this.db.connection
      .prepare('SELECT snmp_port AS port FROM device_services WHERE device_id = ?')
      .get(deviceId) as { port: number | null } | undefined;
    const port = Number(row?.port ?? 0);
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
  }

  /** The sealed community for a device, or '' when none was saved. */
  private storedCommunity(deviceId: string): string {
    const row = this.db.connection
      .prepare(
        'SELECT snmp_community_ciphertext AS c, snmp_community_iv AS iv, snmp_community_tag AS tag FROM device_services WHERE device_id = ?',
      )
      .get(deviceId) as { c: string; iv: string; tag: string } | undefined;
    if (!row?.c) return '';
    return openSecret({ ciphertext: row.c, iv: row.iv, tag: row.tag });
  }

  private audit(actorId: string, action: string, entityId: string, details: Record<string, unknown>): void {
    this.db.connection
      .prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(), actorId, action, 'device_port', entityId, JSON.stringify(details));
  }
}
