import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { openSecret } from '../cameras/camera-crypto';
import { canonicalCiscoInterfaceName } from './adapters';

const snmp: any = require('net-snmp');

type StoredServices = {
  snmp_version: string;
  snmp_port: number;
  snmp_community_ciphertext: string;
  snmp_community_iv: string;
  snmp_community_tag: string;
  snmp_username: string;
  snmp_security_level: string;
  snmp_auth_ciphertext: string;
  snmp_auth_iv: string;
  snmp_auth_tag: string;
  snmp_privacy_ciphertext: string;
  snmp_privacy_iv: string;
  snmp_privacy_tag: string;
  snmp_context: string;
  snmp_timeout_ms: number;
};

type SnmpTableRow = Record<number, unknown>;

export type SnmpInterfaceSnapshot = {
  ifIndex: number;
  interfaceName: string;
  description: string;
  vlanId: number | null;
  speedMbps: number | null;
  adminStatus: 'up' | 'down' | 'unknown';
  operStatus: string;
  rxBytes: number | string | null;
  txBytes: number | string | null;
  rxPackets: number | null;
  txPackets: number | null;
  rxErrors: number | null;
  txErrors: number | null;
  rxDiscards: number | null;
  txDiscards: number | null;
};

function valueText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Buffer.isBuffer(value)) return value.toString('utf8').replace(/\0/g, '').trim();
  if (typeof value === 'bigint') return value.toString();
  return String(value);
}

function valueNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const number = Number(valueText(value));
  return Number.isFinite(number) ? number : null;
}

/**
 * node-net-snmp decodes Counter64 varbinds as the raw eight-byte BER payload.
 * Do not interpret that binary payload as UTF-8: preserve exact unsigned bits,
 * returning a decimal string once a value exceeds JavaScript's safe integer range.
 */
function counterValue(value: unknown): number | string | null {
  if (value === null || value === undefined) return null;
  let integer: bigint;
  if (Buffer.isBuffer(value)) {
    // BER may omit leading zero octets; a positive 64-bit value with its high
    // bit set may also carry one sign-protection zero octet.
    const bytes = value.length === 9 && value[0] === 0 ? value.subarray(1) : value;
    if (bytes.length < 1 || bytes.length > 8) return null;
    integer = BigInt('0x' + bytes.toString('hex'));
  } else if (typeof value === 'bigint') {
    integer = value;
  } else if (typeof value === 'string') {
    const normalized = value.trim();
    if (!/^\d+$/.test(normalized)) return null;
    integer = BigInt(normalized);
  } else if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    integer = BigInt(Math.trunc(value));
  } else {
    return null;
  }
  return integer <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(integer) : integer.toString();
}

function statusName(value: unknown): string {
  const status = valueNumber(value);
  if (status === 1) return 'up';
  if (status === 2) return 'down';
  if (status === 3) return 'testing';
  if (status === 5) return 'dormant';
  if (status === 6) return 'notPresent';
  if (status === 7) return 'lowerLayerDown';
  return 'unknown';
}

export function parseSnmpInterfaceTables(
  ifTable: Record<string, SnmpTableRow>,
  ifXTable: Record<string, SnmpTableRow>,
  bridgePortTable: Record<string, SnmpTableRow> = {},
  pvidTable: Record<string, SnmpTableRow> = {},
): SnmpInterfaceSnapshot[] {
  const vlanByIfIndex = new Map<number, number>();
  for (const [bridgePort, bridgeRow] of Object.entries(bridgePortTable)) {
    const ifIndex = valueNumber(bridgeRow[2]);
    const pvid = valueNumber(pvidTable[bridgePort]?.[1]);
    if (ifIndex === null || pvid === null) continue;
    if (Number.isInteger(pvid) && pvid >= 1 && pvid <= 4094) vlanByIfIndex.set(ifIndex, pvid);
  }
  return Object.entries(ifTable).map(([indexText, row]) => {
    const ifIndex = Number(indexText);
    const extended = ifXTable[indexText] ?? {};
    const interfaceName = valueText(extended[1]) || valueText(row[2]) || 'ifIndex-' + indexText;
    const highSpeed = valueNumber(extended[15]);
    const speedBits = valueNumber(row[5]);
    const speedMbps = highSpeed !== null && highSpeed > 0
      ? highSpeed
      : speedBits !== null && speedBits > 0 ? Math.round(speedBits / 1_000_000) : null;
    const rxUnicast = valueNumber(row[11]);
    const rxNonUnicast = valueNumber(row[12]);
    const txUnicast = valueNumber(row[17]);
    const txNonUnicast = valueNumber(row[18]);
    const admin = valueNumber(row[7]);
    const adminStatus: SnmpInterfaceSnapshot['adminStatus'] =
      admin === 1 ? 'up' : admin === 2 ? 'down' : 'unknown';
    return {
      ifIndex,
      interfaceName,
      description: valueText(row[2]),
      vlanId: vlanByIfIndex.get(ifIndex) ?? null,
      speedMbps,
      adminStatus,
      operStatus: statusName(row[8]),
      rxBytes: counterValue(extended[6]) ?? valueNumber(row[10]),
      txBytes: counterValue(extended[10]) ?? valueNumber(row[16]),
      rxPackets: rxUnicast === null && rxNonUnicast === null ? null : (rxUnicast ?? 0) + (rxNonUnicast ?? 0),
      txPackets: txUnicast === null && txNonUnicast === null ? null : (txUnicast ?? 0) + (txNonUnicast ?? 0),
      rxErrors: valueNumber(row[14]),
      txErrors: valueNumber(row[20]),
      rxDiscards: valueNumber(row[13]),
      txDiscards: valueNumber(row[19]),
    };
  }).sort((left, right) => left.ifIndex - right.ifIndex);
}

function getValues(session: any, oids: string[]): Promise<any[]> {
  return new Promise((resolve, reject) => {
    session.get(oids, (error: Error | null, varbinds: any[]) => {
      if (error) return reject(error);
      const invalid = (varbinds ?? []).find((binding) => snmp.isVarbindError(binding));
      if (invalid) return reject(new Error(snmp.varbindError(invalid)));
      resolve(varbinds ?? []);
    });
  });
}

function getTable(session: any, oid: string): Promise<Record<string, SnmpTableRow>> {
  return new Promise((resolve, reject) => {
    session.table(oid, 25, (error: Error | null, table: Record<string, SnmpTableRow>) => {
      if (error) return reject(error);
      resolve(table ?? {});
    });
  });
}

function sqliteCounter(value: number | string | null): number | bigint | null {
  if (value === null) return null;
  if (typeof value === 'string') {
    if (!/^\d+$/.test(value)) return null;
    const integer = BigInt(value);
    // SQLite INTEGER is signed 64-bit. Counter64 is unsigned; for the rare upper
    // half of its range, retain the closest representable signed maximum.
    return integer > 9_223_372_036_854_775_807n ? 9_223_372_036_854_775_807n : integer;
  }
  return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.round(value)));
}

export function isSnmpPollDue(lastPollAt: string, intervalSeconds: number, nowMs = Date.now()): boolean {
  const interval = Math.max(30, Math.min(3600, Math.floor(intervalSeconds || 60)));
  if (!lastPollAt) return true;
  const last = Date.parse(lastPollAt);
  return !Number.isFinite(last) || nowMs - last >= interval * 1000;
}


/**
 * Persist an SNMP observation without replacing the richer CLI-derived port inventory.
 *
 * switch_interfaces is the primary port model consumed by the port map and VLAN membership
 * views. SNMP is an additional observation source: it may omit Cisco switchport mode, native
 * VLAN, allowed VLANs, PoE, neighbor and MAC-table data. Therefore an SNMP refresh may add
 * an SNMP-only interface, but must never update an existing interface row.
 *
 * The complete latest SNMP sample lives in switch_snmp_interfaces and counters remain in
 * interface_snapshots. This also keeps the manual-vs-SNMP comparison independent.
 */
export function persistSnmpInterfaceSnapshot(
  db: DatabaseService,
  deviceId: string,
  interfaces: SnmpInterfaceSnapshot[],
  capturedAt: string,
): void {
  const insertInterface = db.connection.prepare(
    'INSERT INTO switch_interfaces (id,device_id,interface_name,port_index,description,interface_type,admin_status,oper_status,vlan_id,speed_mbps,observation_source,updated_at) ' +
    "VALUES (?,?,?,?,?,'ethernet',?,?,?,?,'snmp',?) ON CONFLICT(device_id,interface_name) DO NOTHING",
  );
  const snapshot = db.connection.prepare(
    'INSERT INTO interface_snapshots (id,device_id,interface_name,captured_at,rx_bytes,tx_bytes,rx_packets,tx_packets,rx_errors,tx_errors,rx_discards,tx_discards,oper_status) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  );
  const observationInsert = db.connection.prepare(
    'INSERT INTO switch_snmp_interfaces ' +
    '(device_id,interface_name,if_index,port_index,description,admin_status,oper_status,pvid,speed_mbps,captured_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?)',
  );
  const clearObservations = db.connection.prepare(
    'DELETE FROM switch_snmp_interfaces WHERE device_id = ?',
  );

  db.connection.transaction(() => {
    // Replace only the latest SNMP observation set. Never delete or rewrite CLI/MAC/VLAN rows.
    clearObservations.run(deviceId);
    for (const entry of interfaces) {
      const interfaceName = canonicalCiscoInterfaceName(entry.interfaceName).slice(0, 120);
      const digits = interfaceName.match(/(\\d+)\\s*$/);
      const portIndex = digits ? Number(digits[1]) : entry.ifIndex;
      const databaseOperStatus =
        entry.operStatus === 'up' ? 'up' : entry.operStatus === 'down' ? 'down' : 'unknown';

      observationInsert.run(
        deviceId,
        interfaceName,
        entry.ifIndex,
        portIndex,
        entry.description.slice(0, 240),
        entry.adminStatus,
        databaseOperStatus,
        entry.vlanId,
        entry.speedMbps,
        capturedAt,
      );
      // DO NOTHING on conflict is deliberate: the CLI record contains additional facts.
      insertInterface.run(
        randomUUID(),
        deviceId,
        interfaceName,
        portIndex,
        entry.description.slice(0, 240),
        entry.adminStatus,
        databaseOperStatus,
        entry.vlanId,
        entry.speedMbps,
        capturedAt,
      );
      snapshot.run(
        randomUUID(), deviceId, interfaceName, capturedAt,
        sqliteCounter(entry.rxBytes), sqliteCounter(entry.txBytes),
        sqliteCounter(entry.rxPackets), sqliteCounter(entry.txPackets),
        sqliteCounter(entry.rxErrors), sqliteCounter(entry.txErrors),
        sqliteCounter(entry.rxDiscards), sqliteCounter(entry.txDiscards),
        entry.operStatus,
      );
    }
  })();
}

@Injectable()
export class SwitchSnmpService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SwitchSnmpService.name);
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pollRunning = false;
  private readonly activeReads = new Set<string>();

  constructor(private readonly db: DatabaseService) {}

  onModuleInit(): void {
    if (this.pollTimer) return;
    // Polling is explicitly opt-in per switch; no scheduled network traffic occurs
    // for devices until an operator enables it in that switch's SNMP settings.
    this.pollTimer = setInterval(() => void this.pollDueDevices(), 5000);
    this.pollTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private async pollDueDevices(): Promise<void> {
    if (this.pollRunning) return;
    this.pollRunning = true;
    try {
      const rows = this.db.connection.prepare(
        `SELECT s.device_id AS deviceId,
                s.snmp_poll_interval_seconds AS intervalSeconds,
                s.snmp_poll_last_at AS lastPollAt
           FROM device_services s
           JOIN devices d ON d.id = s.device_id
          WHERE d.device_type = 'switch' AND s.snmp_poll_enabled = 1`,
      ).all() as { deviceId: string; intervalSeconds: number; lastPollAt: string }[];
      const now = Date.now();
      const due = rows.filter((row) => isSnmpPollDue(row.lastPollAt, row.intervalSeconds, now));
      if (!due.length) return;

      let cursor = 0;
      const worker = async () => {
        while (cursor < due.length) {
          const row = due[cursor++];
          // A manual read and an automatic poll must never overlap on one switch.
          if (this.activeReads.has(row.deviceId)) continue;
          this.activeReads.add(row.deviceId);
          try {
            await this.readDeviceCore(row.deviceId);
          } catch (cause) {
            const message = cause instanceof Error ? cause.message.toLowerCase() : '';
            const safeError = /timeout|timed out|no response/.test(message)
              ? 'SNMP agent timed out. Check UDP reachability and the switch SNMP ACL.'
              : /auth|digest|privacy|unknown user/.test(message)
                ? 'SNMP authentication failed. Verify the configured username and SHA/AES credentials.'
                : 'SNMP polling failed. Verify switch reachability and SNMP settings.';
            const failedAt = new Date().toISOString();
            this.db.connection.prepare(
              'UPDATE device_services SET snmp_poll_last_at = ?, snmp_poll_last_error = ? WHERE device_id = ?',
            ).run(failedAt, safeError, row.deviceId);
            this.logger.warn(`Scheduled SNMP poll failed for ${row.deviceId}: ${safeError}`);
          } finally {
            this.activeReads.delete(row.deviceId);
          }
        }
      };
      // Keep switch and service CPU/network usage bounded for a fleet of 100–500 devices.
      await Promise.all(Array.from({ length: Math.min(3, due.length) }, () => worker()));
    } catch (cause) {
      this.logger.error('The SNMP polling cycle could not be completed.', cause instanceof Error ? cause.stack : undefined);
    } finally {
      this.pollRunning = false;
    }
  }

  async readDevice(deviceId: string, actorId = '') {
    const key = String(deviceId);
    if (this.activeReads.has(key)) {
      throw new BadRequestException('An SNMP read is already running for this switch.');
    }
    this.activeReads.add(key);
    try {
      return await this.readDeviceCore(key, actorId);
    } finally {
      this.activeReads.delete(key);
    }
  }

  private async readDeviceCore(deviceId: string, actorId = '') {
    const device = this.db.connection
      .prepare("SELECT id, name, management_ip FROM devices WHERE id = ? AND device_type = 'switch'")
      .get(deviceId) as { id: string; name: string; management_ip: string } | undefined;
    if (!device) throw new NotFoundException('The switch was not found.');
    const config = this.db.connection
      .prepare('SELECT * FROM device_services WHERE device_id = ?')
      .get(deviceId) as StoredServices | undefined;
    if (!config) throw new BadRequestException('Configure SNMP settings for this switch first.');

    const version = config.snmp_version || '3';
    const port = Number(config.snmp_port || 161);
    const timeout = Math.min(15_000, Math.max(500, Number(config.snmp_timeout_ms || 3000)));
    let session: any;

    if (version === '3') {
      const username = String(config.snmp_username || '').trim();
      if (!username || !config.snmp_auth_ciphertext) {
        throw new BadRequestException('SNMPv3 is not configured. Set its username and authentication password.');
      }
      const authPassword = openSecret({
        ciphertext: config.snmp_auth_ciphertext,
        iv: config.snmp_auth_iv,
        tag: config.snmp_auth_tag,
      });
      const securityLevel = config.snmp_security_level || 'authPriv';
      if (securityLevel === 'authPriv' && !config.snmp_privacy_ciphertext) {
        throw new BadRequestException('SNMPv3 authPriv requires a privacy password.');
      }
      const user: Record<string, unknown> = {
        name: username,
        level: securityLevel === 'authNoPriv' ? snmp.SecurityLevel.authNoPriv : snmp.SecurityLevel.authPriv,
        authProtocol: snmp.AuthProtocols.sha,
        authKey: authPassword,
      };
      if (securityLevel === 'authPriv') {
        user.privProtocol = snmp.PrivProtocols.aes;
        user.privKey = openSecret({
          ciphertext: config.snmp_privacy_ciphertext,
          iv: config.snmp_privacy_iv,
          tag: config.snmp_privacy_tag,
        });
      }
      session = snmp.createV3Session(device.management_ip, user, {
        port,
        retries: 1,
        timeout,
        version: snmp.Version3,
        context: config.snmp_context || '',
      });
    } else if (version === '2c') {
      if (!config.snmp_community_ciphertext) {
        throw new BadRequestException('SNMPv2c read community is not configured.');
      }
      const community = openSecret({
        ciphertext: config.snmp_community_ciphertext,
        iv: config.snmp_community_iv,
        tag: config.snmp_community_tag,
      });
      session = snmp.createSession(device.management_ip, community, {
        port,
        retries: 1,
        timeout,
        version: snmp.Version2c,
      });
    } else {
      throw new BadRequestException('Only SNMPv3 and SNMPv2c are supported.');
    }

    const capturedAt = new Date().toISOString();
    try {
      const system = await getValues(session, [
        '1.3.6.1.2.1.1.1.0',
        '1.3.6.1.2.1.1.2.0',
        '1.3.6.1.2.1.1.3.0',
        '1.3.6.1.2.1.1.5.0',
        '1.3.6.1.2.1.1.6.0',
      ]);
      const ifTable = await getTable(session, '1.3.6.1.2.1.2.2');
      let ifXTable: Record<string, SnmpTableRow> = {};
      try {
        ifXTable = await getTable(session, '1.3.6.1.2.1.31.1.1.1');
      } catch {
        // IF-MIB remains available when the device restricts IF-X-MIB.
      }
      // Q-BRIDGE-MIB dot1qPvid is indexed by dot1dBasePort, not by ifIndex.
      // Join it through BRIDGE-MIB dot1dBasePortIfIndex; never assume equal indexes.
      let bridgePortTable: Record<string, SnmpTableRow> = {};
      let pvidTable: Record<string, SnmpTableRow> = {};
      try {
        bridgePortTable = await getTable(session, '1.3.6.1.2.1.17.1.4');
        pvidTable = await getTable(session, '1.3.6.1.2.1.17.7.1.4.5');
      } catch {
        // Keep IF-MIB counters even when BRIDGE/Q-BRIDGE-MIB is unavailable.
        bridgePortTable = {};
        pvidTable = {};
      }
      const interfaces = parseSnmpInterfaceTables(ifTable, ifXTable, bridgePortTable, pvidTable);
      if (!interfaces.length) throw new Error('The SNMP agent returned no IF-MIB interfaces.');

      persistSnmpInterfaceSnapshot(this.db, deviceId, interfaces, capturedAt);
      // A successful manual read also satisfies the next scheduled interval.
      this.db.connection.prepare(
        "UPDATE device_services SET snmp_poll_last_at = ?, snmp_poll_last_error = '' WHERE device_id = ?",
      ).run(capturedAt, deviceId);

      if (actorId) {
        this.db.connection
          .prepare('INSERT INTO audit_events (id, actor_user_id, action, entity_type, entity_id, details_json) VALUES (?, ?, ?, ?, ?, ?)')
          .run(randomUUID(), actorId, 'switch.snmp.read', 'device', deviceId, JSON.stringify({
            protocol: version,
            interfaces: interfaces.length,
            capturedAt,
          }));
      }

      return {
        deviceId,
        deviceName: device.name,
        protocol: version,
        capturedAt,
        system: {
          description: valueText(system[0]?.value),
          objectId: valueText(system[1]?.value),
          uptime: valueText(system[2]?.value),
          name: valueText(system[3]?.value),
          location: valueText(system[4]?.value),
        },
        interfaces,
      };
    } finally {
      session.close();
    }
  }
}
