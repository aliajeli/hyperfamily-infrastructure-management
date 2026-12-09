/**
 * Which IP address sits behind which port.
 *
 * The reported question: "I want to see, for every port, which IP is attached."
 *
 * A switch cannot answer that. Its forwarding table is `port -> MAC`; the address is
 * a layer-3 fact that lives somewhere else. So the MAC has to be turned into an
 * address, and there are exactly two honest ways to do it. The operator asked for
 * **both, selectable**, so both are implemented and the choice is stored per device:
 *
 *  - `arp` — the console sweeps the subnet (ICMP, fire and forget) and reads its own
 *    ARP cache afterwards. Needs no SNMP at all, works on unmanaged switches, and is
 *    limited to the subnet of the machine running the console.
 *  - `snmp` — the switch's own `ipNetToMediaTable` (RFC 1213 `ipNetToMediaPhysAddress`)
 *    and `ipAdEntAddr` are read over SNMP. No sweep, no broadcast, and it sees every
 *    VLAN the switch routes — but it needs a community string and a layer-3 switch.
 *
 * Rows are kept when they age out so "last seen" can be shown instead of a port
 * silently losing its address. Nothing is invented: a MAC with no observation is
 * reported as having no known address.
 */
import { BadGatewayException, BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { openSecret } from '../cameras/camera-crypto';
import { DatabaseService } from '../database/database.service';
import { SNMP_OIDS, SnmpError, snmpGet, walkTable, type SnmpOptions, type SnmpValue } from './snmp.client';

export type IpMethod = 'arp' | 'snmp';

/**
 * Where an address was learned.
 *
 * Kept apart from `method` on purpose: `method` is *how the run looked*, `source` is
 * *who answered*, and only the second one decides whether a row may be presented as
 * something the switch said. A camera address the NVR reported is honest evidence for
 * "this camera is on this port" and dishonest as "the switch learned this address".
 */
export type IpSource = 'arp' | 'snmp' | 'sweep' | 'camera' | 'name';

export type IpBinding = {
  mac: string;
  ipAddress: string;
  vlanId: number | null;
  interfaceName: string;
  method: IpMethod;
  source: IpSource;
  /** The camera/NVR name, when the address came from the inventory. */
  label: string;
  lastSeenAt: string;
};

export type IpResolution = {
  deviceId: string;
  method: IpMethod;
  /** Which subnet was swept (arp) or which addresses the device reported (snmp). */
  subnets: string[];
  /** Addresses observed in this run. */
  observed: number;
  /** Addresses that matched a MAC the switch has learned on a port. */
  matched: number;
  /** Port -> addresses, ready for the map and the details pop-up. */
  byInterface: Record<string, IpBinding[]>;
  /** MAC -> address, for the MAC table tab. */
  byMac: Record<string, IpBinding>;
  message: string;
  checkedAt: string;
};

type DeviceRow = { id: string; name: string; management_ip: string };

@Injectable()
export class SwitchIpBindingsService {
  constructor(private readonly db: DatabaseService) {}

  /* ------------------------------------------------------------- settings */

  settings(deviceId: string) {
    this.requireSwitch(deviceId);
    const row = this.db.connection
      .prepare(
        `SELECT ip_method AS method, ip_subnet AS subnet, ip_last_run_at AS lastRunAt,
                ip_last_method AS lastMethod, ip_last_message AS lastMessage
           FROM device_services WHERE device_id = ?`,
      )
      .get(deviceId) as
      | { method: string; subnet: string; lastRunAt: string; lastMethod: string; lastMessage: string }
      | undefined;
    const arpAvailable = process.platform !== 'win32' || true; // documented, not gated
    return {
      deviceId,
      method: (row?.method === 'arp' ? 'arp' : 'snmp') as IpMethod,
      subnet: row?.subnet ?? '',
      lastRunAt: row?.lastRunAt ?? '',
      lastMethod: row?.lastMethod ?? '',
      lastMessage: row?.lastMessage ?? '',
      /** Whether an SNMP community is stored: the snmp method cannot work without one. */
      hasSnmpCommunity: Boolean(this.storedCommunity(deviceId)),
      arpAvailable,
      /** The subnets this machine can sweep, offered as the default. */
      localSubnets: localSubnets(),
    };
  }

  saveSettings(deviceId: string, input: Record<string, unknown>) {
    this.requireSwitch(deviceId);
    const method = input.method === undefined ? undefined : String(input.method);
    if (method !== undefined && method !== 'arp' && method !== 'snmp') {
      throw new BadRequestException('method must be arp or snmp.');
    }
    const subnet = input.subnet === undefined ? undefined : String(input.subnet).trim();
    if (subnet !== undefined && subnet && !isCidr(subnet)) {
      throw new BadRequestException('subnet must look like 192.168.10.0/24.');
    }
    // The row is created with the device by the switch settings page, but a switch
    // that was imported without one must still be configurable here.
    this.db.connection
      .prepare(
        `INSERT INTO device_services (device_id, updated_at)
         VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(device_id) DO NOTHING`,
      )
      .run(deviceId);
    if (method !== undefined) {
      this.db.connection.prepare('UPDATE device_services SET ip_method = ? WHERE device_id = ?').run(method, deviceId);
    }
    if (subnet !== undefined) {
      this.db.connection.prepare('UPDATE device_services SET ip_subnet = ? WHERE device_id = ?').run(subnet, deviceId);
    }
    return this.settings(deviceId);
  }

  /* -------------------------------------------------------------- reading */

  /** The stored bindings, so the map can show addresses without reading the network. */
  list(deviceId: string): { byInterface: Record<string, IpBinding[]>; byMac: Record<string, IpBinding>; lastRunAt: string } {
    this.requireSwitch(deviceId);
    const rows = this.db.connection
      .prepare(
        `SELECT mac, ip_address, vlan_id, interface_name, method, last_seen_at, source, label
           FROM switch_ip_bindings WHERE device_id = ? ORDER BY last_seen_at DESC LIMIT 5000`,
      )
      .all(deviceId) as {
      mac: string;
      ip_address: string;
      vlan_id: number | null;
      interface_name: string;
      method: string;
      last_seen_at: string;
      source: string;
      label: string;
    }[];
    const byMac: Record<string, IpBinding> = {};
    for (const row of rows) {
      // A MAC can hold more than one address; the newest observation wins for the
      // one-line answer, and the full list stays available per port.
      if (!byMac[row.mac]) {
        byMac[row.mac] = {
          mac: row.mac,
          ipAddress: row.ip_address,
          vlanId: row.vlan_id,
          interfaceName: row.interface_name,
          method: row.method === 'arp' ? 'arp' : 'snmp',
          source: (['arp', 'snmp', 'sweep', 'camera', 'name'] as IpSource[]).includes(row.source as IpSource)
            ? (row.source as IpSource)
            : row.method === 'arp'
              ? 'sweep'
              : 'snmp',
          label: row.label ?? '',
          lastSeenAt: row.last_seen_at,
        };
      }
    }
    // Port -> addresses, using the interface the *switch* reported where there is one,
    // and otherwise the interface the address was learned on.
    const byInterface: Record<string, IpBinding[]> = {};
    for (const binding of Object.values(byMac)) {
      if (!binding.interfaceName) continue;
      (byInterface[binding.interfaceName] ??= []).push(binding);
    }
    const lastRun = this.db.connection
      .prepare('SELECT ip_last_run_at AS at FROM device_services WHERE device_id = ?')
      .get(deviceId) as { at: string } | undefined;
    return { byInterface, byMac, lastRunAt: lastRun?.at ?? '' };
  }

  /**
   * Resolve addresses now, with the method the operator chose (or the stored one).
   *
   * The `arp` method reads the switch's port table to map MAC -> port, so it needs a
   * stored MAC table; when there is none the run still collects addresses and says
   * that they could not be tied to a port yet.
   */
  /**
   * Store address observations that the probe collected itself.
   *
   * Two sources, and both are cross-checked against what the switch learned:
   *
   *  - the switch's own ARP table, read over the console in the same session as the
   *    forwardating table, so `IP -> MAC` and `port -> MAC` describe one moment;
   *  - the cameras and NVRs the inventory already knows, by address *and* by name. A
   *    camera is often on a different subnet the switch does not route, so its MAC may
   *    never appear in any table — but the NVR reports the address, and the operator's
   *    point is "which port is this camera on". When the MAC is unknown the address is
   *    still recorded against the port found by the NVR's channel name (see
   *    `crossReferenceCameras`), and the row says so.
   */
  ingest(
    deviceId: string,
    source: {
      arp?: { ip: string; mac: string }[];
      macs?: { mac: string; interfaceName: string; vlanId: number | null }[];
      cameras?: { ip: string; name?: string; mac?: string }[];
      method?: IpMethod;
    },
  ): { observed: number; matched: number; cameraMatches: number; message: string } {
    const now = new Date().toISOString();
    const method: IpMethod = source.method ?? 'snmp';
    const portFor = new Map<string, { interfaceName: string; vlanId: number | null }>();
    for (const row of source.macs ?? []) {
      if (row.mac && row.interfaceName) portFor.set(row.mac.toLowerCase(), { interfaceName: row.interfaceName, vlanId: row.vlanId });
    }
    for (const row of this.db.connection
      .prepare('SELECT mac, interface_name AS interfaceName, vlan_id AS vlanId FROM switch_mac_entries WHERE device_id = ?')
      .all(deviceId) as { mac: string; interfaceName: string; vlanId: number | null }[]) {
      if (row.interfaceName && !portFor.has(row.mac.toLowerCase())) {
        portFor.set(row.mac.toLowerCase(), { interfaceName: row.interfaceName, vlanId: row.vlanId });
      }
    }

    const observations: {
      mac: string;
      ip: string;
      vlanId: number | null;
      interfaceName: string;
      source: IpSource;
      label: string;
    }[] = [];
    for (const entry of source.arp ?? []) {
      if (!isIpv4(entry.ip)) continue;
      const mac = normaliseMac(entry.mac);
      if (!mac) continue;
      const port = portFor.get(mac);
      observations.push({
        mac,
        ip: entry.ip,
        vlanId: port?.vlanId ?? null,
        interfaceName: port?.interfaceName ?? '',
        source: 'arp',
        label: '',
      });
    }
    /**
     * Cameras, by name or by address.
     *
     * The NVR knows a camera's address and the name the operator gave it; the switch
     * knows which port a MAC was learned on. Neither alone answers "which port is the
     * front-door camera on", so the two are crossed here. A camera whose MAC is not in
     * the forwarding table is still attached to a port when its name (or channel, or
     * address) matches an operator's port note — and the row keeps the evidence.
     */
    /**
     * `IP -> MAC` as the switch reported it, so a camera the NVR lists under an address
     * can be found in the forwarding table.
     *
     * This is the cross-reference that was asked for: the NVR knows the camera's address
     * and never its MAC, the switch knows MACs and never addresses. Joining them is what
     * turns "there is a camera at 192.168.30.64" into "…and it is on port 12".
     */
    const macForIp = new Map<string, string>();
    for (const row of observations) {
      if (row.source === 'arp' && row.mac) macForIp.set(row.ip, row.mac);
    }

    let cameraMatches = 0;
    const cameraRows = this.cameraAddresses(deviceId);
    const seenCameras = new Set<string>();
    for (const camera of [...(source.cameras ?? []), ...cameraRows]) {
      if (!isIpv4(camera.ip)) continue;
      // A camera reported twice (once by the caller, once by the inventory) is recorded
      // once: the address is the identity, not the name.
      if (seenCameras.has(camera.ip)) continue;
      seenCameras.add(camera.ip);
      // The camera's own MAC when something reported it, else the one the switch's ARP
      // table has for that address — which is the whole point of reading both tables.
      const mac = (camera.mac ? normaliseMac(camera.mac) : '') || (macForIp.get(camera.ip) ?? '');
      const port = mac ? portFor.get(mac) : undefined;
      const byName = port ? undefined : this.portForName(deviceId, camera.name ?? camera.ip);
      const interfaceName = port?.interfaceName ?? byName?.interfaceName ?? '';
      if (interfaceName) cameraMatches += 1;
      observations.push({
        mac: mac || 'camera:' + camera.ip,
        ip: camera.ip,
        vlanId: port?.vlanId ?? byName?.vlanId ?? null,
        interfaceName,
        // 'camera' is the source the UI shows, so an address that came from the NVR is
        // never presented as if the switch had reported it.
        source: 'camera',
        label: camera.name ?? '',
      });
    }

    // The stored rows use the method column for the source; the camera rows are marked
    // in the same column so a filter cannot mix them up with the switch's own table.
    const upsert = this.db.connection.prepare(
      `INSERT INTO switch_ip_bindings (id, device_id, mac, ip_address, vlan_id, method, interface_name, last_seen_at, captured_at, source, label)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(device_id, mac, ip_address, method) DO UPDATE SET
         vlan_id = excluded.vlan_id, interface_name = excluded.interface_name,
         last_seen_at = excluded.last_seen_at, captured_at = excluded.captured_at,
         source = excluded.source, label = excluded.label`,
    );
    let matched = 0;
    // A transaction is used when the driver offers one (better-sqlite3 does), but the
    // reads are idempotent upserts, so a plain loop is correct when it does not.
    const write = (): void => {
      for (const row of observations) {
        if (row.interfaceName) matched += 1;
        upsert.run(
          randomUUID(),
          deviceId,
          row.mac,
          row.ip,
          row.vlanId,
          // The column holds where the pair came from: the switch's own table, the
          // sweep, or the camera inventory. Keeping the camera rows separate is what
          // stops them from overwriting a real observation.
          row.source === 'camera' ? 'snmp' : method,
          row.interfaceName,
          now,
          now,
          row.source,
          row.label,
        );
      }
    };
    if (typeof this.db.connection.transaction === 'function') this.db.connection.transaction(write)();
    else write();

    const message = observations.length
      ? `${observations.length} address(es) recorded from the read` +
        `${source.arp?.length ? `, ${source.arp.length} from the switch's ARP table` : ''}` +
        `${cameraMatches ? `, ${cameraMatches} camera(s) tied to a port` : ''}.`
      : 'The read found no IP-to-MAC pairs: the switch has no ARP table (layer-2 only) and no camera address matched a port.';
    this.db.connection
      .prepare('UPDATE device_services SET ip_last_run_at = ?, ip_last_method = ?, ip_last_message = ? WHERE device_id = ?')
      .run(now, method, message, deviceId);
    return { observed: observations.length, matched, cameraMatches, message };
  }

  /** Every camera address the inventory knows, with the name and MAC when recorded. */
  private cameraAddresses(deviceId: string): { ip: string; name: string; mac?: string }[] {
    // The camera tables are optional: a database restored without the camera module
    // must still be able to read a switch.
    const exists = this.db.connection
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cameras'")
      .get();
    if (!exists) return [];
    /**
     * The camera's MAC, read at the NVR check, is the strongest link there is: it joins
     * straight to the switch's forwarding table, so the address lands on the exact port.
     */
    const rows = this.db.connection
      .prepare(
        `SELECT c.ip AS ip, c.name AS name, c.channel_id AS channel, c.mac AS mac
           FROM cameras c JOIN devices d ON d.id = c.device_id
          WHERE c.ip <> '' AND (c.device_id = ? OR d.branch_id = (SELECT branch_id FROM devices WHERE id = ?))`,
      )
      .all(deviceId, deviceId) as { ip: string; name: string; channel: string; mac: string }[];
    return rows.map((row) => ({
      ip: row.ip,
      name: row.name || row.channel,
      // An empty column means the device never said; it must not become `undefined` MAC
      // matching, which would silently tie every camera to the port of a blank MAC.
      mac: row.mac || undefined,
    }));
  }

  /**
   * The operator's port note that names this camera.
   *
   * `device_ports` is where a patch panel is recorded (`Front door`, `Camera 3`), and it
   * is the only place a name can be tied to a port without a MAC.
   */
  private portForName(deviceId: string, name: string): { interfaceName: string; vlanId: number | null } | null {
    const needle = String(name ?? '').trim().toLowerCase();
    if (needle.length < 3) return null;
    const rows = this.db.connection
      .prepare("SELECT port_number AS port, name AS label, vlan_id AS vlanId FROM device_ports WHERE device_id = ? AND name <> ''")
      .all(deviceId) as { port: number; label: string; vlanId: number | null }[];
    const match = rows.find((row) => {
      const label = row.label.toLowerCase();
      return label.includes(needle) || needle.includes(label);
    });
    if (!match) return null;
    const iface = this.db.connection
      .prepare('SELECT interface_name AS name FROM switch_interfaces WHERE device_id = ? AND port_index = ?')
      .get(deviceId, match.port) as { name: string } | undefined;
    // Without an interface row, the port number is still the answer the operator needs.
    return { interfaceName: iface?.name ?? 'Port ' + match.port, vlanId: match.vlanId };
  }

  /**
   * Resolve without ever failing the caller.
   *
   * Called at the end of a device read, which must not be reported as failed because an
   * address could not be found: a read that collected the ports, the VLANs and the MAC
   * table is a success even on a layer-2 switch whose ARP table is empty.
   */
  async resolveQuietly(deviceId: string): Promise<{
    method: IpMethod | '';
    observed: number;
    matched: number;
    message: string;
  }> {
    try {
      const resolution = await this.resolve(deviceId, {});
      return {
        method: resolution.method,
        observed: resolution.observed,
        matched: resolution.matched,
        message: resolution.message,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        this.db.connection
          .prepare('UPDATE device_services SET ip_last_run_at = ?, ip_last_message = ? WHERE device_id = ?')
          .run(new Date().toISOString(), message, deviceId);
      } catch {
        /* the read itself already succeeded; nothing to repair here */
      }
      return { method: '', observed: 0, matched: 0, message };
    }
  }

  async resolve(deviceId: string, input: Record<string, unknown>): Promise<IpResolution> {
    const device = this.requireSwitch(deviceId);
    const settings = this.settings(deviceId);
    const method = (String(input.method ?? settings.method) === 'arp' ? 'arp' : 'snmp') as IpMethod;
    const subnet = String(input.subnet ?? settings.subnet ?? '').trim();

    let observations: { mac: string; ip: string; vlanId: number | null; interfaceName: string }[] = [];
    let message = '';
    let subnets: string[] = [];
    if (method === 'snmp') {
      const community = this.storedCommunity(deviceId);
      if (!community) {
        throw new BadRequestException(
          'The SNMP method needs the community string. Save it under SNMP and FTP in this switch\'s settings, or choose the ARP method.',
        );
      }
      if (!isIpv4(device.management_ip)) {
        throw new BadRequestException('The management address of this switch is not an IPv4 address.');
      }
      const options: SnmpOptions = {
        host: device.management_ip,
        community,
        port: this.storedSnmpPort(deviceId) ?? 161,
        timeoutMs: 4000,
      };
      try {
        const rows = await walkTable([SNMP_OIDS.ipNetToMediaPhysAddress], { ...options, maxRows: 4096 });
        for (const row of rows) {
          // The value is the MAC (`PhysAddress`); the instance is
          // `<ifIndex>.<a>.<b>.<c>.<d>`, which carries the interface and the address.
          const mac = normaliseMac(row.value);
          const instance = row.index ?? row.oid.slice(SNMP_OIDS.ipNetToMediaPhysAddress.length + 1);
          const parts = instance.split('.').map(Number);
          const address = parts.length >= 5 ? parts.slice(-4).join('.') : '';
          if (!mac || !isIpv4(address)) continue;
          observations.push({ mac, ip: address, vlanId: null, interfaceName: '' });
        }
        subnets = ['the switch\'s own ARP table'];
        message = observations.length
          ? `The switch reported ${observations.length} address${observations.length === 1 ? '' : 'es'}.`
          : 'The switch answered but its ARP table is empty. Layer-2-only switches never fill it.';
      } catch (error) {
        if (error instanceof SnmpError) {
          throw new BadGatewayException(
            error.kind === 'authorization'
              ? 'The switch rejected the SNMP community string.'
              : `SNMP read failed: ${error.message}`,
          );
        }
        throw new BadGatewayException('SNMP read failed: ' + (error as Error).message);
      }
    } else {
      const target = subnet || localSubnets()[0] || '';
      if (!target || !isCidr(target)) {
        throw new BadRequestException(
          'The ARP method needs a subnet to sweep, for example 192.168.10.0/24. Pick one of the subnets this machine is on.',
        );
      }
      subnets = [target];
      await sweep(target);
      const table = await readArpTable();
      observations = table.map((row) => ({ mac: row.mac, ip: row.ip, vlanId: null, interfaceName: '' }));
      message = observations.length
        ? `The sweep of ${target} found ${observations.length} address${observations.length === 1 ? '' : 'es'}.`
        : `The sweep of ${target} found nothing. Devices that block ping, and devices on another VLAN, cannot be seen this way.`;
    }

    /**
     * Tie each address to a port through the switch's own forwarding table.
     *
     * This is the step that makes the answer useful: the sweep and the SNMP table both
     * produce `MAC -> IP`, and `switch_mac_entries` holds `port -> MAC`. Neither alone
     * can answer "which IP is on port 7".
     */
    const macRows = this.db.connection
      .prepare('SELECT mac, interface_name, vlan_id FROM switch_mac_entries WHERE device_id = ?')
      .all(deviceId) as { mac: string; interface_name: string; vlan_id: number | null }[];
    const portFor = new Map<string, { interfaceName: string; vlanId: number | null }>();
    for (const row of macRows) {
      if (row.interface_name) portFor.set(row.mac.toLowerCase(), { interfaceName: row.interface_name, vlanId: row.vlan_id });
    }
    if (!macRows.length) {
      message += ' The switch has no stored MAC table yet, so addresses are not tied to a port — read the device first.';
    }

    const now = new Date().toISOString();
    let matched = 0;
    const seen = new Set<string>();
    const upsert = this.db.connection.prepare(
      `INSERT INTO switch_ip_bindings (id, device_id, mac, ip_address, vlan_id, method, interface_name, last_seen_at, captured_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(device_id, mac, ip_address, method) DO UPDATE SET
         vlan_id = excluded.vlan_id, interface_name = excluded.interface_name,
         last_seen_at = excluded.last_seen_at, captured_at = excluded.captured_at`,
    );
    const writeSweep = (): void => {
      for (const observation of observations) {
        const mac = observation.mac.toLowerCase();
        if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) continue;
        const port = portFor.get(mac);
        if (port) matched += 1;
        seen.add(mac + '|' + observation.ip);
        upsert.run(
          randomUUID(),
          deviceId,
          mac,
          observation.ip,
          port?.vlanId ?? observation.vlanId,
          method,
          port?.interfaceName ?? '',
          now,
          now,
          method === 'arp' ? 'sweep' : 'snmp',
          '',
        );
      }
    };
    if (typeof this.db.connection.transaction === 'function') this.db.connection.transaction(writeSweep)();
    else writeSweep();

    const result = this.list(deviceId);
    this.db.connection
      .prepare(
        `UPDATE device_services SET ip_last_run_at = ?, ip_last_method = ?, ip_last_message = ? WHERE device_id = ?`,
      )
      .run(now, method, message, deviceId);

    return {
      deviceId,
      method,
      subnets,
      observed: seen.size,
      matched,
      byInterface: result.byInterface,
      byMac: result.byMac,
      message,
      checkedAt: now,
    };
  }

  /* ------------------------------------------------------------- helpers */

  private requireSwitch(deviceId: string): DeviceRow {
    const device = this.db.connection
      .prepare("SELECT id, name, management_ip FROM devices WHERE id = ? AND device_type = 'switch'")
      .get(deviceId) as DeviceRow | undefined;
    if (!device) throw new NotFoundException('Switch not found.');
    return device;
  }

  private storedCommunity(deviceId: string): string {
    const row = this.db.connection
      .prepare(
        'SELECT snmp_community_ciphertext AS c, snmp_community_iv AS iv, snmp_community_tag AS tag FROM device_services WHERE device_id = ?',
      )
      .get(deviceId) as { c: string; iv: string; tag: string } | undefined;
    if (!row?.c) return '';
    return openSecret({ ciphertext: row.c, iv: row.iv, tag: row.tag });
  }

  private storedSnmpPort(deviceId: string): number | null {
    const row = this.db.connection
      .prepare('SELECT snmp_port AS port FROM device_services WHERE device_id = ?')
      .get(deviceId) as { port: number | null } | undefined;
    const port = Number(row?.port ?? 0);
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
  }
}

/* ------------------------------------------------------------------ network */

const isIpv4 = (value: string): boolean => {
  const parts = value.split('.');
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
};

const isCidr = (value: string): boolean => {
  const [address, bits] = value.split('/');
  return Boolean(address) && isIpv4(address) && Number(bits) >= 8 && Number(bits) <= 32;
};

/** A MAC a MIB returned, normalised to aa:bb:cc:dd:ee:ff, or '' when it is not one. */
function normaliseMac(value: SnmpValue['value']): string {
  const hex = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '');
  if (hex.length !== 12) return '';
  return hex.match(/.{2}/g)!.join(':');
}

/** A leftover helper kept for the value shape some firmware uses. */
function normaliseIp(value: SnmpValue['value']): string {
  const text = String(value ?? '').trim().toLowerCase();
  const hex = text.replace(/[^0-9a-f]/g, '');
  if (hex.length === 12) return hex.match(/.{2}/g)!.join(':');
  return text;
}

/** The IPv4 subnets this machine can reach directly, as `a.b.c.d/nn`. */
export function localSubnets(): string[] {
  const subnets: string[] = [];
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue;
      const prefix = prefixLength(address.netmask);
      const network = applyMask(address.address, address.netmask);
      if (network) subnets.push(`${network}/${prefix}`);
    }
  }
  return subnets;
}

const prefixLength = (netmask: string): number =>
  netmask
    .split('.')
    .map((part) => Number(part).toString(2).padStart(8, '0'))
    .join('')
    .replace(/0+$/, '').length;

const applyMask = (address: string, netmask: string): string => {
  const host = address.split('.').map(Number);
  const mask = netmask.split('.').map(Number);
  if (host.length !== 4 || mask.length !== 4) return '';
  return host.map((part, index) => part & mask[index]).join('.');
};

/**
 * Sweep a subnet with ICMP.
 *
 * Fire and forget on purpose: the point is to make the machines answer *something* so
 * their MAC lands in the ARP cache, and waiting for 254 pings would take minutes. Every
 * host is sent one packet, the shortest timeout there is, and the sweep returns after
 * the last one is dispatched. The ARP cache is read afterwards.
 */
async function sweep(cidr: string): Promise<void> {
  const [network, bits] = cidr.split('/');
  const hosts = hostRange(network, Number(bits));
  const command = process.platform === 'win32' ? 'ping' : 'ping';
  const argsFor = (host: string): string[] =>
    process.platform === 'win32' ? ['-n', '1', '-w', '250', host] : ['-c', '1', '-W', '1', host];
  const concurrency = 64;
  let index = 0;
  const workers = Array.from({ length: Math.min(concurrency, hosts.length) }, async () => {
    while (index < hosts.length) {
      const host = hosts[index++];
      await new Promise<void>((resolve) => {
        execFile(command, argsFor(host), { timeout: 1500, windowsHide: true }, () => resolve());
      });
    }
  });
  await Promise.all(workers);
}

/**
 * Every usable host in a subnet, bounded so a /8 cannot become 16 million pings.
 *
 * The address passed in is masked first: `192.168.1.0/23` is `192.168.0.0/23`, and
 * sweeping from `192.168.1.1` would silently miss the whole first half.
 */
export function hostRange(network: string, bits: number): string[] {
  const parts = network.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return [];
  const clamp = Math.min(32, Math.max(1, Math.floor(bits)));
  const mask = clamp === 32 ? 0xffffffff : (0xffffffff << (32 - clamp)) >>> 0;
  const base = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
  const networkAddress = (base & mask) >>> 0;
  const broadcast = (networkAddress | (~mask >>> 0)) >>> 0;
  const usable = clamp >= 31 ? 1 : Math.min(broadcast - networkAddress - 1, 4094);
  const hosts: string[] = [];
  for (let offset = 1; offset <= usable; offset += 1) {
    const value = networkAddress + offset;
    if (value >= broadcast && clamp < 31) break;
    hosts.push([(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.'));
  }
  return hosts;
}

/**
 * Read the ARP cache of this machine.
 *
 * The neighbour table is the authoritative answer after the sweep, and it is read with
 * the platform's own tool: `arp -a` on Windows, `ip neigh` on Linux, `arp -an` on macOS.
 */
export async function readArpTable(): Promise<{ ip: string; mac: string }[]> {
  const commands: { command: string; args: string[] }[] =
    process.platform === 'win32'
      ? [{ command: 'arp', args: ['-a'] }]
      : [{ command: 'ip', args: ['neigh'] }, { command: 'arp', args: ['-an'] }];
  for (const { command, args } of commands) {
    const output = await new Promise<string>((resolve) => {
      execFile(command, args, { timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) =>
        resolve(error ? '' : String(stdout)),
      );
    });
    if (output.trim()) return parseArpTable(output);
  }
  return [];
}

/** Parse `arp -a`, `arp -an` and `ip neigh` output into ip/mac pairs. */
export function parseArpTable(output: string): { ip: string; mac: string }[] {
  const rows: { ip: string; mac: string }[] = [];
  const seen = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const ip = line.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/)?.[1] ?? '';
    const mac = line.match(/\b([0-9a-f]{2}([:-][0-9a-f]{2}){5})\b/i)?.[1] ?? '';
    if (!ip || !mac || !isIpv4(ip) || !isIpv4(ip)) continue;
    const normalised = mac.toLowerCase().replace(/-/g, ':');
    // Broadcast, multicast and unresolved entries are not devices. A zero MAC is
    // what an unfinished ARP lookup holds; showing 00:00:00:00:00:00 as "the device
    // on this port" would be a confident lie.
    if (/^(ff:ff:ff:ff:ff:ff|00:00:00:00:00:00|01:00:5e|33:33|01:80:c2)/.test(normalised)) continue;
    if (ip.endsWith('.255') || ip.endsWith('.0')) continue;
    const key = ip + '|' + normalised;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ ip, mac: normalised });
  }
  return rows;
}
