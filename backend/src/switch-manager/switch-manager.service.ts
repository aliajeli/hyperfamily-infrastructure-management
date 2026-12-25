import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openSecret, sealSecret } from '../cameras/camera-crypto';
import { DatabaseService } from '../database/database.service';
import {
  type Adapter,
  type ParsedMacEntry,
  type Capability,
  type InterfaceStats,
  type ParsedInterface,
  type PortSetting,
  parseCiscoSwitchport,
  parseCiscoErrDisabled,
  canonicalCiscoInterfaceName,
  parseCiscoEtherchannel,
  parseCiscoSpanningTree,
  parseCiscoPowerInline,
  parseCiscoPortSecurity,
  parseCiscoCdpNeighbors,
  parseCiscoLldpNeighbors,
  adapterFor,
  capabilitiesOf,
  commandFailed,
  detectAdapter,
  runFirstAccepted,
} from './adapters';
import { SwitchIpBindingsService } from '../switch-tables/switch-ip-bindings.service';
import { recordRemoteConfig, TransferUnsupported } from './config-recorder';
import { SshError, type ExecResult, type SshSession, type SshShellChannel, enterEnableMode, ensureCiscoPrivilege15, openSshSession, runConfigLines, runInShell } from './ssh.client';
import {
  DEFAULT_PROMPT,
  openDeviceRunner,
  promptFromScreen,
  redactSecret,
  stripCommandEcho,
  type DeviceRunner,
  type ExecMode,
} from './device-session';
import { DEFAULT_PORTS, normaliseProtocol, openTransport, type CliSession } from './transport';
import { TelnetError } from './telnet.client';

type Input = Record<string, unknown>;

/**
 * Decrypt the privileged-mode secret of a stored credential row.
 *
 * Read in exactly one place, so the value cannot leak through a payload by
 * accident: `getCredentials` reports only whether one exists.
 */
function enableSecretOf(row: unknown): string {
  const stored = row as { enable_ciphertext?: string; enable_iv?: string; enable_tag?: string } | undefined;
  if (!stored?.enable_ciphertext) return '';
  try {
    return openSecret({
      ciphertext: stored.enable_ciphertext,
      iv: stored.enable_iv ?? '',
      tag: stored.enable_tag ?? '',
    });
  } catch {
    return '';
  }
}

/**
 * The commands this device is known to answer, as typed by the operator.
 *
 * Reported need: log in by hand at the terminal, then press one button and collect everything.
 * A read still has to name a command, and a release that does not have the name the adapter
 * prefers answers `% Invalid input`. The operator has *already* typed a working one there, so
 * those lines are consulted when every known name is refused — and the accepted one is
 * remembered, which is what makes the next read work with no terminal at all.
 *
 * Kept out of the adapter: this is one device's own vocabulary, not a vendor's.
 */
function learnedFor(row: { learned?: string } | undefined): { prefix: string; command: string }[] {
  try {
    const parsed = JSON.parse(row?.learned || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry: { prefix?: unknown; command?: unknown }) =>
        typeof entry?.prefix === 'string' && typeof entry?.command === 'string' && entry.command.length <= 80,
    ) as { prefix: string; command: string }[];
  } catch {
    return [];
  }
}

/**
 * Everything the device said after the command it was sent.
 *
 * On a session the console opened, the channel is fresh and its output starts at the command.
 * On the operator's own session the screen already holds history, and the command's answer is
 * what follows the last line that echoes that command. Without this, an earlier refusal was
 * reported against a later command — which is exactly what made a read of a hand-logged-in
 * session collect nothing from a device that had answered perfectly.
 */
function restAfterEcho(output: string, command: string): string {
  if (!command.trim()) return output;
  const lines = output.split(/\r?\n/);
  const echo = lines
    .map((line, index) => ({ line: line.trim(), index }))
    .filter((entry) => entry.line === command.trim())
    .pop();
  if (!echo) return output;
  return lines.slice(echo.index + 1).join('\n');
}

/**
 * Turn a transport failure into the answer the operator can read.
 *
 * Reported: a telnet vty that asks for an account answered `{"statusCode":500,
 * "message":"Internal server error"}`. The client's sentence — the one that names the
 * missing account and says to log in at the terminal — was written, logged, and then
 * dropped by the framework, because `TelnetError` and `SshError` are not HTTP
 * exceptions. Every message this service builds is meant to be shown, so a transport
 * failure leaves as a 400 carrying that message.
 *
 * Anything that is already an HTTP exception, or not an error at all, is passed
 * through untouched: this must not turn a `BadRequestException` into a different one.
 */
function asHttpFailure(error: unknown): unknown {
  if (error instanceof HttpException) return error;
  if (error instanceof TelnetError || error instanceof SshError) {
    return new BadRequestException(error.message);
  }
  return error;
}

/**
 * Compare two port names the way an operator counts ports.
 *
 * `Gi1/0/2` comes before `Gi1/0/10`, and a chassis the device reports as `1/0/9`
 * comes before `1/0/10`. Numbers inside the name are compared as numbers, and the
 * text around them as text, so a switch with two stacks still sorts sensibly.
 */
export function compareInterfaceNames(left: string, right: string): number {
  // A row with no interface (the switch's own CPU address) is not port 0: it goes
  // last, where a reader looks for it, not first.
  if (!left) return right ? 1 : 0;
  if (!right) return -1;
  const parts = (value: string) => value.match(/\d+|\D+/g) ?? [value];
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const one = a[index];
    const other = b[index];
    const numeric = /^\d+$/.test(one) && /^\d+$/.test(other);
    const diff = numeric ? Number(one) - Number(other) : one.localeCompare(other, undefined, { numeric: false });
    if (diff !== 0) return diff;
  }
  return a.length - b.length || left.localeCompare(right);
}

/**
 * What a caller inside the service gets to use.
 *
 * Looks like an SSH session, but the exec behind it may be running through an
 * interactive shell, so nothing that calls it has to know which one this device
 * needed.
 */
/** What one read collected, whichever session ran it. */
export type DeviceRead = {
  adapter: Adapter;
  identify: { model: string; version: string };
  interfaces: ParsedInterface[] | null;
  vlans: { vlanId: number; name: string; status: string }[] | null;
  stats: Record<string, InterfaceStats>;
  portSourceCommand: string;
  portNote: string;
  macEntries: ParsedMacEntry[] | null;
  macCommand: string;
  macNote: string;
  arpEntries: { ip: string; mac: string }[] | null;
};

export type RunnerSession = {
  /**
   * The device's answer plus what the transport can say about it: whether the wait
   * expired, whether the switch paged, and how long it took. A caller that only
   * looks at `output` cannot tell a truncated read from an empty device.
   */
  exec(command: string, timeoutMs?: number): Promise<ExecResult>;
  shell(columns: number, rows: number): ReturnType<SshSession['shell']>;
  hostKey: SshSession['hostKey'];
};

/**
 * Every switch in this deployment is a Cisco IOS-XE device.
 *
 * Reported requirement: *make the vendor Cisco IOS-XE in every place*. The product is installed on
 * one fleet, and a vendor field that could be set to something else was a way to read a Cisco
 * device with another release's commands and get an empty port table for the trouble. The id is
 * kept in one place so nothing can drift apart: the credential rows are written with it, a value
 * from an old client is normalised to it rather than refused, and the command library and the
 * snippet form read it from here.
 *
 * Detection still exists in the adapters (a banner says what the hardware is), but the *choice* is
 * no longer offered: there is only one.
 */
export const SWITCH_VENDOR_ID = 'cisco_iosxe';
export const SWITCH_VENDOR_LABEL = 'Cisco IOS-XE';

/**
 * The vendor id for whatever a client sent.
 *
 * An old client, a CSV import or a stored row may still name another adapter. Rather than refusing
 * a save over a field the operator never chose, the value is folded to the one vendor this product
 * supports — the device is a Cisco IOS-XE switch either way, and `adapterFor` would have reported
 * it after the first read.
 */
export function normaliseVendor(_value: unknown): string {
  return SWITCH_VENDOR_ID;
}

/** How many addresses one port's cell carries; the rest are counted by `byInterface`. */
const MACS_PER_PORT = 24;

export const CREDENTIAL_FIELDS = [
  'username', 'password', 'protocol', 'sshPort', 'vendor', 'execMode', 'clearHostKey',
  'enableSecret', 'clearEnableSecret',
] as const;

export const OPERATION_FIELDS = ['action', 'interfaces', 'value', 'note'] as const;
/**
 * `terminalSessionId` asks for the change to be made *over that session*.
 *
 * Reported requirement: a change on one port has to be visible in the mini terminal, on the
 * session that is already logged in and in `enable` — so the preview names the terminal instead of
 * opening a second connection the operator cannot see.
 */
export const PREVIEW_FIELDS = ['action', 'interfaces', 'value', 'terminalSessionId'] as const;

/**
 * Normalize legacy inventory vendor text to the only supported switch platform.
 * Switch Manager is intentionally scoped to Cisco IOS-XE; old imported labels
 * cannot select a different command family.
 */
export function vendorFromInventory(_vendor: string): string {
  return SWITCH_VENDOR_ID;
}

export type SwitchSummary = {
  deviceId: string;
  branchId: string;
  branchName: string;
  name: string;
  vendor: string;
  vendorLabel: string;
  /** The adapter the inventory implies, before the device was read. */
  declaredVendor: string;
  model: string;
  ipAddress: string;
  status: string;
  protocol: string;
  sshPort: number;
  hasCredentials: boolean;
  /** Whether a privileged-mode ("enable") secret is stored. Never the secret itself. */
  hasEnableSecret: boolean;
  hostKeyPinned: boolean;
  adapter: string;
  capabilitiesAvailable: boolean;
  /** Where the port counts come from: the device itself, or operator-entered rows. */
  portSource: 'device' | 'manual' | 'none';
  portCounts: { total: number; connected: number; disconnected: number; disabled: number; poe: number };
  lastProbeAt: string;
};

/**
 * What one session learned about the device, carried back to the caller.
 *
 * The probe result, the stored read status and the "why is this switch not
 * working" explanation are all built from this, so they cannot disagree with each
 * other or with a concurrent read of another device.
 */
export type SessionDiagnostics = {
  mode: 'exec' | 'shell';
  /** 'prompt' when the device's own prompt proved privilege, 'exec' when nothing could. */
  verification: 'prompt' | 'exec';
  privileged: boolean;
  enableOutput: string;
  /** The text vendor detection ran on; empty when the vendor was chosen explicitly. */
  banner: string;
};

export type OperationPreview = {
  previewId: string;
  operationId: string;
  deviceId: string;
  action: string;
  adapter: string;
  interfaces: string[];
  commands: string[];
  previous: Record<string, string>;
  warnings: string[];
  /** True when a capability or state means the operation must not run. */
  blocked: string[];
  expiresAt: string;
};

type PreviewEntry = OperationPreview & {
  expiresAtMs: number;
  /** The exact value the operator confirmed; replayed per interface on execution. */
  setting: PortSetting;
  /**
   * The session the change runs over, when it was previewed from a terminal.
   *
   * Reported requirement: a change on a port is made *in the mini terminal*, on the session that is
   * already logged in and already in `enable` — so the login, the enable and every command it runs
   * are on that one screen. Set by `previewOperation` when the caller supplies a session; absent for
   * a change made from the port map, which opens its own session.
   */
  overTerminal?: SshShellChannel;
  /** Lock keyboard input for the duration of a structured operation on the borrowed terminal. */
  lockInput?: () => () => void;
  /** Put each command on that terminal's screen before it is sent. */
  note?: (line: string) => void;
};

export type OperationDetail = {
  interfaceName: string;
  status: 'succeeded' | 'failed' | 'skipped';
  message: string;
  output: string;
  verified: string;
};

type DeviceRow = {
  id: string;
  branch_id: string;
  name: string;
  device_type: string;
  vendor: string;
  model: string;
  management_ip: string;
  status: string;
  hostname: string;
  location: string;
  branch_name?: string;
};

type CredentialRow = {
  device_id: string;
  username: string;
  password_ciphertext: string;
  password_iv: string;
  password_tag: string;
  protocol: string;
  ssh_port: number;
  vendor: string;
  host_key_base64: string;
  host_key_algorithm: string;
  updated_at: string;
};

type InterfaceRow = {
  id: string;
  device_id: string;
  interface_name: string;
  port_index: number;
  description: string;
  interface_type: string;
  admin_status: string;
  oper_status: string;
  vlan_id: number | null;
  speed_mbps: number | null;
  duplex: string;
  poe_supported: number;
  poe_enabled: number;
  poe_power_mw: number | null;
  last_status_change: string;
  switchport_mode: string;
  native_vlan_id: number | null;
  allowed_vlans: string;
  voice_vlan_id: number | null;
  err_disabled: number;
  err_disabled_reason: string;
  port_channel: string;
  stp_state: string;
  port_security_enabled: number;
  port_security_violation: string;
  stp_role: string;
  poe_device: string;
  poe_class: string;
  poe_max_power_mw: number | null;
  neighbor_name: string;
  neighbor_port: string;
  neighbor_platform: string;
  neighbor_address: string;
  neighbor_protocol: string;
  observation_source: 'unknown' | 'cli' | 'snmp';
  updated_at: string;
};

/** Which stored setting each action needs, and the capability it depends on. */
const ACTION_CAPABILITY: Record<string, Capability> = {
  enable: 'portEnable',
  disable: 'portDisable',
  restart: 'portDisable',
  description: 'description',
  vlan: 'vlans',
  speed: 'speed',
  duplex: 'duplex',
  poe: 'poe',
};

const PREVIEW_TTL_MS = 5 * 60 * 1000;
const PROBE_TIMEOUT_MS = 30_000;

const uuid = (id: string): string => {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('Invalid resource id.');
  return id;
};

const isIpv4 = (value: string): boolean => {
  const parts = value.split('.');
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
};

const groupPorts = (interfaces: { operStatus: string; adminStatus: string; poeSupported: boolean }[]) => {
  const counts = { total: 0, connected: 0, disconnected: 0, disabled: 0, poe: 0 };
  for (const entry of interfaces) {
    counts.total += 1;
    if (entry.adminStatus === 'down') counts.disabled += 1;
    else if (entry.operStatus === 'up') counts.connected += 1;
    else counts.disconnected += 1;
    if (entry.poeSupported) counts.poe += 1;
  }
  return counts;
};

/**
 * A device's own words when its **command authorization** (AAA / TACACS) refuses the
 * account — not when a line was malformed.
 *
 * Reported: a port change failed with `% Invalid input detected at '^' marker.` on
 * commands that are plainly valid (`show running-config`, `configure terminal`,
 * `interface …`, `no shutdown`), while `Command authorization failed.` answered others —
 * the wire carried exactly the previewed commands (proven byte for byte), and this is
 * how a switch answers when the command set for the account does not include the
 * command, or the session's privilege is below it. The message has to say that: the raw
 * `% Invalid input` reads like the app sent a broken command, and the operator then
 * hunts for a typo that does not exist.
 *
 * Returns the explanation to append, or `null` when the output is an ordinary failure.
 */
function authorizationRefusal(text: string): string | null {
  const marker = /Command authorization failed|% Authorization failed|% Invalid input detected/i;
  if (!marker.test(text)) return null;
  const line = text
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => marker.test(entry));
  return (
    `The switch refused it with "${(line ?? '').slice(0, 160)}" — that is the device's own ` +
    'command authorization (AAA) answering, not a wrong line: a switch prints exactly this when ' +
    'the TACACS/ACS command set for this account does not include the command, or the ' +
    "session's privilege is below it. The commands were sent as previewed. Add them to this " +
    'account’s command set — `configure terminal`, `interface …`, `shutdown`/`no shutdown`, ' +
    '`exit` — or run the change with an account that may configure the ' +
    'switch, then try again.'
  );
}

/**
 * Switch Manager.
 *
 * The inventory stays in `devices`; this service adds the device's own view of
 * its ports, and every configuration change goes through the same three steps:
 * preview the exact commands, confirm them, then verify the resulting state by
 * reading the device again. A command that was accepted by the CLI but did not
 * change the state is reported as failed.
 */
@Injectable()
export class SwitchManagerService {
  private readonly logger = new Logger('SwitchManager');
  /**
   * What the last probe read from the device, kept so the outcome can be stored
   * with the capabilities. Without it the UI can only say "generic" and an
   * operator cannot tell a real unknown vendor from a device that never answered.
   */
  /**
   * Why a read produced what it produced, carried by the session that performed it.
   *
   * This used to be four fields on the service instance. That is one shared box for
   * every device and every concurrent request: the probe wrote it, the next request
   * read it, and a read that never reached the device inherited the explanation of
   * an older one — or nothing. The result was an operator staring at a failed read
   * with no message, which is precisely the state this type exists to end.
   */
  private lastDetection: { detected: boolean; banner: string } = { detected: true, banner: '' };
  /** Whether the last session reached privileged mode, and what enable printed. */
  private lastPrivileged = true;
  private lastEnableOutput = '';
  private lastBanner = '';
  private readonly previews = new Map<string, PreviewEntry>();
  /** One configuration session per device at a time, so commands cannot interleave. */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly db: DatabaseService,
    /**
     * IP per port: used by a device read.
     *
     * Reported: the addresses should be collected by the read itself, not by a second
     * button. A read is the one moment the switch's forwarding table is guaranteed
     * fresh, which is what ties an address to a port, so the resolution happens here.
     */
    private readonly ipBindings: SwitchIpBindingsService,
  ) {}

  /* ------------------------------------------------------------ inventory */

  private requireSwitch(deviceId: string): DeviceRow {
    const row = this.db.connection
      .prepare(
        `SELECT d.id, d.branch_id, d.name, d.device_type, d.vendor, d.model, d.management_ip,
                d.status, d.hostname, d.location
           FROM devices d WHERE d.id = ?`,
      )
      .get(uuid(deviceId)) as DeviceRow | undefined;
    if (!row) throw new NotFoundException('Device not found.');
    if (row.device_type !== 'switch') {
      throw new BadRequestException('Switch Manager only accepts devices of type Switch.');
    }
    return row;
  }

  private credentialRow(deviceId: string): CredentialRow | undefined {
    return this.db.connection.prepare('SELECT * FROM device_credentials WHERE device_id = ?').get(deviceId) as
      | CredentialRow
      | undefined;
  }

  private capabilityRow(deviceId: string) {
    return this.db.connection
      .prepare(
        `SELECT adapter, detected_model, detected_version, capabilities_json, detected_at, detection_banner,
                last_result, last_message, last_detail, last_output, last_probe_at
           FROM device_capabilities WHERE device_id = ?`,
      )
      .get(deviceId) as
      | {
          adapter: string;
          detected_model: string;
          detected_version: string;
          capabilities_json: string;
          detected_at: string;
          detection_banner: string;
          last_result: string;
          last_message: string;
          last_detail: string;
          last_output: string;
          last_probe_at: string;
        }
      | undefined;
  }

  private interfaceRows(deviceId: string): InterfaceRow[] {
    return this.db.connection
      .prepare('SELECT * FROM switch_interfaces WHERE device_id = ? ORDER BY port_index, interface_name')
      .all(deviceId) as InterfaceRow[];
  }

  private manualPortCount(deviceId: string): number {
    return (
      this.db.connection.prepare('SELECT COUNT(*) AS count FROM device_ports WHERE device_id = ?').get(deviceId) as {
        count: number;
      }
    ).count;
  }

  /** All switches, in the shape the grouped list needs. Never invents a device. */
  listSwitches(): { branches: { branchId: string; branchName: string; switches: SwitchSummary[] }[]; total: number } {
    const devices = this.db.connection
      .prepare(
        `SELECT d.*, b.name AS branch_name FROM devices d
           JOIN branches b ON b.id = d.branch_id
          WHERE d.device_type = 'switch'
          ORDER BY b.name COLLATE NOCASE, d.name COLLATE NOCASE`,
      )
      .all() as DeviceRow[];

    const byBranch = new Map<string, { branchId: string; branchName: string; switches: SwitchSummary[] }>();
    for (const device of devices) {
      const interfaces = this.interfaceRows(device.id);
      const credentials = this.credentialRow(device.id);
      const capability = this.capabilityRow(device.id);
      // What the device is, in order of evidence: what it reported when read,
      // what the operator chose for the connection, then what the inventory says.
      const declaredVendor =
        credentials && credentials.vendor !== 'auto'
          ? credentials.vendor
          : vendorFromInventory(device.vendor) || 'generic';
      const adapter = adapterFor(capability?.adapter ?? declaredVendor);
      const manual = interfaces.length === 0 ? this.manualPortCount(device.id) : 0;
      const counts =
        interfaces.length > 0
          ? groupPorts(
              interfaces.map((entry) => ({
                operStatus: entry.oper_status,
                adminStatus: entry.admin_status,
                poeSupported: entry.poe_supported === 1,
              })),
            )
          : { total: manual, connected: 0, disconnected: 0, disabled: 0, poe: 0 };
      const summary: SwitchSummary = {
        deviceId: device.id,
        branchId: device.branch_id,
        branchName: device.branch_name ?? '',
        name: device.name,
        vendor: credentials && credentials.vendor !== 'auto' ? credentials.vendor : device.vendor,
        vendorLabel: adapter.label,
        declaredVendor,
        model: device.model,
        ipAddress: device.management_ip,
        status: device.status,
        protocol: credentials?.protocol ?? '',
        sshPort: credentials?.ssh_port ?? 22,
        hasCredentials: Boolean(credentials && credentials.username),
        hasEnableSecret: Boolean((credentials as { enable_ciphertext?: string } | undefined)?.enable_ciphertext),
        hostKeyPinned: Boolean(credentials?.host_key_base64),
        adapter: capability?.adapter ?? adapter.id,
        capabilitiesAvailable: Boolean(capability),
        portSource: interfaces.length > 0 ? 'device' : manual > 0 ? 'manual' : 'none',
        portCounts: counts,
        lastProbeAt: capability?.detected_at ?? '',
      };
      const group = byBranch.get(device.branch_id) ?? {
        branchId: device.branch_id,
        branchName: device.branch_name ?? '',
        switches: [],
      };
      group.switches.push(summary);
      byBranch.set(device.branch_id, group);
    }

    const branches = [...byBranch.values()].sort((left, right) =>
      left.branchName.localeCompare(right.branchName, undefined, { sensitivity: 'base' }),
    );
    return { branches, total: devices.length };
  }

  detail(deviceId: string) {
    const device = this.requireSwitch(deviceId);
    const branch = this.db.connection.prepare('SELECT name FROM branches WHERE id = ?').get(device.branch_id) as
      | { name: string }
      | undefined;
    const credentials = this.credentialRow(device.id);
    const capability = this.capabilityRow(device.id);
    const adapter = capability?.adapter ? adapterFor(capability.adapter) : adapterFor(credentials?.vendor ?? 'auto');
    const interfaces = this.interfaceRows(device.id);
    const detected = capability ? (JSON.parse(capability.capabilities_json) as Record<string, boolean>) : capabilitiesOf(adapter);
    return {
      device: {
        id: device.id,
        name: device.name,
        hostname: device.hostname,
        vendor: credentials && credentials.vendor !== 'auto' ? credentials.vendor : device.vendor,
        model: capability?.detected_model || device.model,
        ipAddress: device.management_ip,
        location: device.location,
        status: device.status,
        branchId: device.branch_id,
        branchName: branch?.name ?? '',
      },
      connection: {
        protocol: credentials?.protocol ?? 'ssh',
        sshPort: credentials?.ssh_port ?? 22,
        username: credentials?.username ?? '',
        hasPassword: Boolean(credentials?.password_ciphertext),
        /** Whether a privileged-mode secret is stored. Never the secret itself. */
        hasEnableSecret: Boolean((credentials as { enable_ciphertext?: string } | undefined)?.enable_ciphertext),
        /** The transport measured on the last read: auto until one has happened. */
        execMode: (credentials as { exec_mode?: string } | undefined)?.exec_mode ?? 'auto',
        vendorChoice: credentials?.vendor ?? 'auto',
        hostKeyPinned: Boolean(credentials?.host_key_base64),
        hostKeyAlgorithm: credentials?.host_key_algorithm ?? '',
        hostKeyFingerprint: this.fingerprint(credentials?.host_key_base64 ?? ''),
        credentialsUpdatedAt: credentials?.updated_at ?? '',
      },
      capabilities: {
        adapter: capability?.adapter ?? adapter.id,
        adapterLabel: adapterFor(capability?.adapter ?? adapter.id).label,
        detected: detected as Record<Capability, boolean>,
        detectedAt: capability?.detected_at ?? '',
        detectedVersion: capability?.detected_version ?? '',
        /**
         * True when the device's own banner matched an adapter. False means the
         * read succeeded but the vendor was not recognised, which is a different
         * problem from an unreadable device and needs a different answer.
         */
        vendorDetected: Boolean(capability) && (capability?.adapter ?? '') !== 'generic',
        /** The text the detection ran on, so "generic" can be explained. */
        detectionBanner: capability?.detection_banner ?? '',
        supportedActions: Object.entries(ACTION_CAPABILITY)
          .filter(([action, capabilityName]) =>
            Boolean(detected[capabilityName]) && (action !== 'restart' || Boolean(detected.portEnable)),
          )
          .map(([action]) => action),
      },
      portCounts:
        interfaces.length > 0
          ? groupPorts(
              interfaces.map((entry) => ({
                operStatus: entry.oper_status,
                adminStatus: entry.admin_status,
                poeSupported: entry.poe_supported === 1,
              })),
            )
          : { total: 0, connected: 0, disconnected: 0, disabled: 0, poe: 0 },
      portSource: interfaces.length > 0 ? 'device' : 'manual',
      /**
       * How the last read of this device went, kept with the device rather than in
       * the response of the request that performed it. That is the difference
       * between an operator being told why the switch is unreadable and being shown
       * an empty port map with no explanation at all.
       */
      lastRead: {
        result: (capability as { last_result?: string } | undefined)?.last_result ?? '',
        message: (capability as { last_message?: string } | undefined)?.last_message ?? '',
        detail: (capability as { last_detail?: string } | undefined)?.last_detail ?? '',
        output: ((capability as { last_output?: string } | undefined)?.last_output ?? '').slice(0, 2000),
        at: (capability as { last_probe_at?: string } | undefined)?.last_probe_at ?? '',
      },
    };
  }

  /* --------------------------------------------------------- device services */

  /**
   * The device_services row, which now holds only what a read itself uses.
   *
   * Reported: *the FTP account is not used either, so remove it.* It was not: this application
   * reads a configuration and a firmware version over the console, and nothing transfers files
   * over FTP. The account, its port and its password had no reader left, so nothing is offered,
   * stored or returned any more — only the columns a read writes (`ip_method`,
   * `learned_commands_json`, the last-run report) remain in the table, so a database written by an
   * older version keeps working without a rebuild.
   */
  private serviceRow(deviceId: string): Record<string, unknown> | undefined {
    return this.db.connection.prepare('SELECT * FROM device_services WHERE device_id = ?').get(deviceId) as
      | Record<string, unknown>
      | undefined;
  }

  getServices(deviceId: string) {
    this.requireSwitch(deviceId);
    const row = this.serviceRow(deviceId);
    const version = String(row?.snmp_version ?? '3');
    const hasCommunity = Boolean(row?.snmp_community_ciphertext);
    const hasAuthPassword = Boolean(row?.snmp_auth_ciphertext);
    const hasPrivacyPassword = Boolean(row?.snmp_privacy_ciphertext);
    return {
      snmp: {
        supported: true,
        configured: version === '2c' ? hasCommunity : Boolean(row?.snmp_username && hasAuthPassword),
        version,
        port: Number(row?.snmp_port ?? 161),
        username: String(row?.snmp_username ?? ''),
        securityLevel: String(row?.snmp_security_level ?? 'authPriv'),
        authProtocol: String(row?.snmp_auth_protocol ?? 'sha'),
        hasAuthPassword,
        privacyProtocol: String(row?.snmp_privacy_protocol ?? 'aes'),
        hasPrivacyPassword,
        hasCommunity,
        context: String(row?.snmp_context ?? ''),
        timeoutMs: Number(row?.snmp_timeout_ms ?? 3000),
        pollEnabled: Number(row?.snmp_poll_enabled ?? 0) === 1,
        pollIntervalSeconds: Number(row?.snmp_poll_interval_seconds ?? 60),
        lastPollAt: String(row?.snmp_poll_last_at ?? ''),
        lastPollError: String(row?.snmp_poll_last_error ?? ''),
      },
      updatedAt: String(row?.updated_at ?? row?.ip_last_run_at ?? ''),
    };
  }

  saveServices(deviceId: string, input: Input, actorId: string) {
    this.requireSwitch(deviceId);
    const existing = this.serviceRow(deviceId);
    const version = String(input.snmpVersion ?? existing?.snmp_version ?? '3');
    if (version !== '3' && version !== '2c') throw new BadRequestException('SNMP version must be 3 or 2c.');
    const port = Number(input.snmpPort ?? existing?.snmp_port ?? 161);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BadRequestException('SNMP port must be between 1 and 65535.');
    const timeoutMs = Number(input.snmpTimeoutMs ?? existing?.snmp_timeout_ms ?? 3000);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 15000) {
      throw new BadRequestException('SNMP timeout must be between 500 and 15000 milliseconds.');
    }

    const username = String(input.snmpUsername ?? existing?.snmp_username ?? '').trim();
    const securityLevel = String(input.snmpSecurityLevel ?? existing?.snmp_security_level ?? 'authPriv');
    const authProtocol = String(input.snmpAuthProtocol ?? existing?.snmp_auth_protocol ?? 'sha');
    const privacyProtocol = String(input.snmpPrivacyProtocol ?? existing?.snmp_privacy_protocol ?? 'aes');
    const context = String(input.snmpContext ?? existing?.snmp_context ?? '').trim().slice(0, 128);
    const pollEnabledInput = input.snmpPollEnabled ?? existing?.snmp_poll_enabled ?? 0;
    let pollEnabled: number;
    if (pollEnabledInput === true || pollEnabledInput === 1) pollEnabled = 1;
    else if (pollEnabledInput === false || pollEnabledInput === 0) pollEnabled = 0;
    else throw new BadRequestException('SNMP polling enabled must be a boolean.');
    const pollIntervalSeconds = Number(
      input.snmpPollIntervalSeconds ?? existing?.snmp_poll_interval_seconds ?? 60,
    );
    if (!Number.isInteger(pollIntervalSeconds) || pollIntervalSeconds < 30 || pollIntervalSeconds > 3600) {
      throw new BadRequestException('SNMP polling interval must be between 30 and 3600 seconds.');
    }
    if (version === '3') {
      if (!username || username.length > 32) throw new BadRequestException('SNMPv3 username must contain 1–32 characters.');
      if (securityLevel !== 'authPriv' && securityLevel !== 'authNoPriv') throw new BadRequestException('SNMPv3 security level must be authPriv or authNoPriv.');
      if (authProtocol !== 'sha') throw new BadRequestException('Only SHA authentication is enabled for SNMPv3.');
      if (securityLevel === 'authPriv' && privacyProtocol !== 'aes') throw new BadRequestException('Only AES privacy is enabled for SNMPv3.');
      const authPassword = String(input.snmpAuthPassword ?? '');
      const privacyPassword = String(input.snmpPrivacyPassword ?? '');
      if (!authPassword && !existing?.snmp_auth_ciphertext) throw new BadRequestException('SNMPv3 authentication password is required.');
      if (securityLevel === 'authPriv' && !privacyPassword && !existing?.snmp_privacy_ciphertext) {
        throw new BadRequestException('SNMPv3 authPriv requires a privacy password.');
      }
      if (authPassword && authPassword.length < 8) throw new BadRequestException('SNMPv3 authentication password must be at least 8 characters.');
      if (privacyPassword && privacyPassword.length < 8) throw new BadRequestException('SNMPv3 privacy password must be at least 8 characters.');
    } else {
      const communityValue = String(input.snmpCommunity ?? '');
      if (!communityValue && !existing?.snmp_community_ciphertext) throw new BadRequestException('SNMPv2c read community is required.');
    }

    const auth = input.snmpAuthPassword ? sealSecret(String(input.snmpAuthPassword)) : null;
    const privacy = input.snmpPrivacyPassword ? sealSecret(String(input.snmpPrivacyPassword)) : null;
    const community = input.snmpCommunity ? sealSecret(String(input.snmpCommunity)) : null;
    this.db.connection.prepare(
      'INSERT INTO device_services (device_id,snmp_port,snmp_version,snmp_username,snmp_security_level,' +
      'snmp_auth_protocol,snmp_auth_ciphertext,snmp_auth_iv,snmp_auth_tag,snmp_privacy_protocol,' +
      'snmp_privacy_ciphertext,snmp_privacy_iv,snmp_privacy_tag,snmp_community_ciphertext,' +
      'snmp_community_iv,snmp_community_tag,snmp_context,snmp_timeout_ms,snmp_poll_enabled,' +
      'snmp_poll_interval_seconds,snmp_poll_last_at,snmp_poll_last_error,updated_at) ' +
      "VALUES (@deviceId,@port,@version,@username,@securityLevel,@authProtocol,@authCiphertext,@authIv,@authTag," +
      "@privacyProtocol,@privacyCiphertext,@privacyIv,@privacyTag,@communityCiphertext,@communityIv,@communityTag," +
      "@context,@timeoutMs,@pollEnabled,@pollIntervalSeconds,'','',strftime('%Y-%m-%dT%H:%M:%fZ','now')) " +
      'ON CONFLICT(device_id) DO UPDATE SET snmp_port=excluded.snmp_port,snmp_version=excluded.snmp_version,' +
      'snmp_username=excluded.snmp_username,snmp_security_level=excluded.snmp_security_level,' +
      'snmp_auth_protocol=excluded.snmp_auth_protocol,' +
      'snmp_auth_ciphertext=CASE WHEN @authProvided=1 THEN excluded.snmp_auth_ciphertext ELSE device_services.snmp_auth_ciphertext END,' +
      'snmp_auth_iv=CASE WHEN @authProvided=1 THEN excluded.snmp_auth_iv ELSE device_services.snmp_auth_iv END,' +
      'snmp_auth_tag=CASE WHEN @authProvided=1 THEN excluded.snmp_auth_tag ELSE device_services.snmp_auth_tag END,' +
      'snmp_privacy_protocol=excluded.snmp_privacy_protocol,' +
      'snmp_privacy_ciphertext=CASE WHEN @privacyProvided=1 THEN excluded.snmp_privacy_ciphertext ELSE device_services.snmp_privacy_ciphertext END,' +
      'snmp_privacy_iv=CASE WHEN @privacyProvided=1 THEN excluded.snmp_privacy_iv ELSE device_services.snmp_privacy_iv END,' +
      'snmp_privacy_tag=CASE WHEN @privacyProvided=1 THEN excluded.snmp_privacy_tag ELSE device_services.snmp_privacy_tag END,' +
      'snmp_community_ciphertext=CASE WHEN @communityProvided=1 THEN excluded.snmp_community_ciphertext ELSE device_services.snmp_community_ciphertext END,' +
      'snmp_community_iv=CASE WHEN @communityProvided=1 THEN excluded.snmp_community_iv ELSE device_services.snmp_community_iv END,' +
      'snmp_community_tag=CASE WHEN @communityProvided=1 THEN excluded.snmp_community_tag ELSE device_services.snmp_community_tag END,' +
      'snmp_context=excluded.snmp_context,snmp_timeout_ms=excluded.snmp_timeout_ms,' +
      'snmp_poll_enabled=excluded.snmp_poll_enabled,' +
      'snmp_poll_interval_seconds=excluded.snmp_poll_interval_seconds,updated_at=excluded.updated_at',
    ).run({
      deviceId, port, version, username, securityLevel, authProtocol, privacyProtocol, context, timeoutMs,
      authCiphertext: auth?.ciphertext ?? '', authIv: auth?.iv ?? '', authTag: auth?.tag ?? '',
      privacyCiphertext: privacy?.ciphertext ?? '', privacyIv: privacy?.iv ?? '', privacyTag: privacy?.tag ?? '',
      communityCiphertext: community?.ciphertext ?? '', communityIv: community?.iv ?? '', communityTag: community?.tag ?? '',
      pollEnabled, pollIntervalSeconds,
      authProvided: auth ? 1 : 0, privacyProvided: privacy ? 1 : 0, communityProvided: community ? 1 : 0,
    });
    this.audit(actorId, 'switch.snmp.settings.updated', deviceId, { version, port, securityLevel });
    return this.getServices(deviceId);
  }

  /* ---------------------------------------------------------- credentials */

  getCredentials(deviceId: string) {
    this.requireSwitch(deviceId);
    const row = this.credentialRow(deviceId);
    if (!row) return null;
    // The password is not part of this payload, at all, for any caller.
    return {
      username: row.username,
      protocol: row.protocol,
      sshPort: row.ssh_port,
      vendor: row.vendor,
      hostKeyPinned: Boolean(row.host_key_base64),
      hostKeyAlgorithm: row.host_key_algorithm,
      hostKeyFingerprint: this.fingerprint(row.host_key_base64),
      hasPassword: Boolean(row.password_ciphertext),
      /** Whether a privileged-mode secret is stored. The secret itself never leaves. */
      hasEnableSecret: Boolean((row as { enable_ciphertext?: string }).enable_ciphertext),
      // How commands are driven on this device, as measured last time.
      execMode: (row as { exec_mode?: string }).exec_mode ?? 'auto',
      updatedAt: row.updated_at,
    };
  }

  saveCredentials(deviceId: string, input: Input, actorId: string) {
    const device = this.requireSwitch(deviceId);
    const existing = this.credentialRow(deviceId);

    const username = input.username === undefined ? existing?.username ?? '' : String(input.username).trim();
    if (username.length > 120) throw new BadRequestException('username is longer than 120 characters.');
    if (username && !/^[A-Za-z0-9._@\\-]+$/.test(username)) {
      throw new BadRequestException('username contains characters a switch CLI would reject.');
    }

    /**
     * The vendor is not a choice any more.
     *
     * Every switch here is a Cisco IOS-XE device, so an old form, a stored row or an import that
     * names something else is folded to it instead of being refused: refusing would make a switch
     * unsavable over a field the operator never picked.
     */
    const vendor =
      input.vendor === undefined ? normaliseVendor(existing?.vendor) : normaliseVendor(input.vendor);

    // SSH or telnet. Both are driven through the same session object, so the rest of
    // this file does not care which one answered; see `transport.ts`.
    const protocol = input.protocol === undefined ? existing?.protocol ?? 'ssh' : String(input.protocol).toLowerCase();
    if (protocol !== 'ssh' && protocol !== 'telnet') {
      throw new BadRequestException('protocol must be ssh or telnet.');
    }

    /**
     * The stored port follows the protocol when the operator changed the protocol and
     * did not name a port: keeping 22 for telnet would connect to the SSH listener or
     * to nothing at all. An explicitly supplied port always wins.
     */
    const protocolChanged = Boolean(existing && existing.protocol !== protocol);
    const sshPort =
      input.sshPort === undefined
        ? protocolChanged || !existing
          ? DEFAULT_PORTS[protocol]
          : existing.ssh_port
        : Number(input.sshPort);
    if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) {
      throw new BadRequestException('sshPort must be between 1 and 65535.');
    }

    if (device.management_ip && !isIpv4(device.management_ip) && device.management_ip.includes(':') === false) {
      // The terminal connects to this exact value; an unbracketed host:port form
      // would be ambiguous, so it is rejected before it is stored.
      throw new BadRequestException('The device address must be an IPv4 address or a hostname.');
    }

    const execModeInput = input.execMode === undefined ? existing ? (existing as { exec_mode?: string }).exec_mode ?? 'auto' : 'auto' : String(input.execMode);
    if (!['auto', 'exec', 'shell'].includes(execModeInput)) {
      throw new BadRequestException('execMode must be auto, exec or shell.');
    }

    const enableSecret = typeof input.enableSecret === 'string' ? input.enableSecret : '';
    if (enableSecret.length > 256) {
      throw new BadRequestException('enableSecret is longer than 256 characters.');
    }
    const clearEnableSecret = input.clearEnableSecret === true;

    const clearHostKey = input.clearHostKey === true;
    const passwordProvided = typeof input.password === 'string' && input.password.length > 0;
    if (passwordProvided && String(input.password).length > 512) {
      throw new BadRequestException('password is longer than 512 characters.');
    }
    /**
     * A telnet login does not need a username, and must not be forced to have one.
     *
     * Reported: the form asked for a username and a password even when telnet was the chosen
     * connection type. A vty with `password …` / `login` — and plenty of console servers and
     * serial-to-Ethernet boxes — authenticates with a line password only; a username typed
     * there is read as the password and refused (`% Authentication failed`). So for telnet,
     * an empty username is a valid configuration: the password alone is the credential.
     * SSH still needs the account, and losing that is still "clear the credentials".
     */
    if (!username && protocol !== 'telnet') {
      // Without a username the credentials are removed rather than stored empty.
      this.db.connection.prepare('DELETE FROM device_credentials WHERE device_id = ?').run(deviceId);
      this.audit(actorId, 'switch.credentials.cleared', deviceId);
      return null;
    }
    if (!passwordProvided && !existing?.password_ciphertext) {
      throw new BadRequestException('A password is required when no password is stored yet.');
    }

    const sealed = passwordProvided ? sealSecret(String(input.password)) : null;
    const sealedEnable = enableSecret ? sealSecret(enableSecret) : null;
    const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
    this.db.connection
      .prepare(
        `INSERT INTO device_credentials
           (device_id, username, password_ciphertext, password_iv, password_tag, protocol, ssh_port, vendor,
            host_key_base64, host_key_algorithm, exec_mode,
            enable_ciphertext, enable_iv, enable_tag, created_at, updated_at)
         VALUES (@deviceId, @username, @ciphertext, @iv, @tag, @protocol, @sshPort, @vendor, @hostKey, @hostKeyAlgorithm,
                 @execMode, @enableCiphertext, @enableIv, @enableTag, ${now}, ${now})
         ON CONFLICT(device_id) DO UPDATE SET
           username = excluded.username,
           password_ciphertext = CASE WHEN @passwordProvided = 1 THEN excluded.password_ciphertext ELSE password_ciphertext END,
           password_iv = CASE WHEN @passwordProvided = 1 THEN excluded.password_iv ELSE password_iv END,
           password_tag = CASE WHEN @passwordProvided = 1 THEN excluded.password_tag ELSE password_tag END,
           protocol = excluded.protocol,
           ssh_port = excluded.ssh_port,
           vendor = excluded.vendor,
           host_key_base64 = excluded.host_key_base64,
           host_key_algorithm = excluded.host_key_algorithm,
           exec_mode = excluded.exec_mode,
           enable_ciphertext = CASE
             WHEN @clearEnableSecret = 1 THEN ''
             WHEN @enableProvided = 1 THEN excluded.enable_ciphertext
             ELSE enable_ciphertext END,
           enable_iv = CASE
             WHEN @clearEnableSecret = 1 THEN ''
             WHEN @enableProvided = 1 THEN excluded.enable_iv
             ELSE enable_iv END,
           enable_tag = CASE
             WHEN @clearEnableSecret = 1 THEN ''
             WHEN @enableProvided = 1 THEN excluded.enable_tag
             ELSE enable_tag END,
           updated_at = ${now}`,
      )
      .run({
        deviceId,
        username,
        ciphertext: sealed?.ciphertext ?? existing?.password_ciphertext ?? '',
        iv: sealed?.iv ?? existing?.password_iv ?? '',
        tag: sealed?.tag ?? existing?.password_tag ?? '',
        protocol,
        sshPort,
        vendor,
        hostKey: clearHostKey ? '' : existing?.host_key_base64 ?? '',
        hostKeyAlgorithm: clearHostKey ? '' : existing?.host_key_algorithm ?? '',
        execMode: execModeInput,
        enableCiphertext: sealedEnable?.ciphertext ?? (existing as { enable_ciphertext?: string })?.enable_ciphertext ?? '',
        enableIv: sealedEnable?.iv ?? (existing as { enable_iv?: string })?.enable_iv ?? '',
        enableTag: sealedEnable?.tag ?? (existing as { enable_tag?: string })?.enable_tag ?? '',
        enableProvided: sealedEnable ? 1 : 0,
        clearEnableSecret: clearEnableSecret ? 1 : 0,
        passwordProvided: passwordProvided ? 1 : 0,
      });

    // A different vendor choice invalidates the detected capabilities: they were
    // measured with the previous adapter and must not be reused.
    if (existing && existing.vendor !== vendor) {
      this.db.connection.prepare('DELETE FROM device_capabilities WHERE device_id = ?').run(deviceId);
    }
    this.audit(actorId, 'switch.credentials.saved', deviceId, {
      vendor,
      protocol,
      sshPort,
      execMode: execModeInput,
      enableSecret: clearEnableSecret ? 'cleared' : Boolean(sealedEnable),
    });
    return this.getCredentials(deviceId);
  }

  /* ---------------------------------------------------------------- probe */

  private credentialsFor(deviceId: string): {
    target: { host: string; port: number; username: string; password: string; protocol: string };
    vendor: string;
    execMode: ExecMode;
    enableSecret: string;
    hostKey: { algorithm: string; base64: string } | null;
  } {
    const device = this.requireSwitch(deviceId);
    const row = this.credentialRow(deviceId);
    /**
     * A telnet switch may authenticate with a line password and no account at all.
     *
     * Reported: the form asked for a username even for telnet. A vty with `password …` /
     * `login`, and many console servers, have no username to give; requiring one made a
     * working device unreadable. SSH still requires the account.
     */
    const protocolOfRow = normaliseProtocol((row as { protocol?: string } | undefined)?.protocol);
    if (!row || (!row.username && protocolOfRow !== 'telnet')) {
      throw new BadRequestException(
        protocolOfRow === 'telnet'
          ? 'Register the telnet password for this switch before connecting to it.'
          : 'Register SSH credentials for this switch before connecting to it.',
      );
    }
    if (!device.management_ip) {
      throw new BadRequestException('The switch has no management address in the inventory.');
    }
    const password = openSecret({ ciphertext: row.password_ciphertext, iv: row.password_iv, tag: row.password_tag });
    if (!password) throw new BadRequestException('The stored password could not be read; re-enter it.');
    const storedMode = String((row as { exec_mode?: string }).exec_mode ?? 'auto');
    /**
     * Telnet has no exec channel, so a stored `exec` on a telnet device is not a
     * preference that can be honoured — it is stale, from an SSH setup. Reporting it as
     * `shell` keeps the setting, the read and the settings page telling the same story.
     */
    const protocol = protocolOfRow;
    const execMode: ExecMode =
      protocol === 'telnet' ? 'shell' : storedMode === 'exec' || storedMode === 'shell' ? storedMode : 'auto';
    return {
      target: {
        host: device.management_ip,
        port: row.ssh_port,
        username: row.username,
        password,
        protocol,
      },
      // The privileged-mode secret, decrypted only for the duration of a session.
      enableSecret: enableSecretOf(row),
      vendor: row.vendor,
      execMode,
      hostKey: row.host_key_base64 ? { algorithm: row.host_key_algorithm, base64: row.host_key_base64 } : null,
    };
  }

  /** Open a session and pin the host key on first use. Used by probe and operations. */
  private async withSession<T>(
    deviceId: string,
    allowFirstUse: boolean,
    run: (session: RunnerSession, adapter: Adapter) => Promise<T>,
  ): Promise<{ value: T; diagnostics: SessionDiagnostics }> {
    const credentials = this.credentialsFor(deviceId);
    let session: CliSession;
    try {
      session = (
        await openTransport(
          // The enable secret goes in here rather than only into the runner: on telnet
          // the login handshake is the single reader of the stream, so the `enable`
          // step happens there and the prompt it lands on is a fact, not a race.
          { ...credentials.target, hostKey: credentials.hostKey, enableSecret: credentials.enableSecret },
          { allowFirstUse, readyTimeoutMs: 15_000 },
        )
      ).session;
    } catch (error) {
      /**
       * A refused telnet login falls back to SSH once.
       *
       * Reported three times: "telnet says the credentials are wrong". A Cisco image
       * can accept the same account over SSH while telnet is disabled on the vty lines
       * (`transport input ssh` only), in which case every telnet attempt is refused no
       * matter what is stored — and the operator is told the password is wrong. Before
       * giving up, the session is opened over SSH with the same credentials. When that
       * works the read succeeds and says which transport actually answered; when it
       * does not, the telnet error is the one reported, because that is what was asked
       * for.
       */
      /**
       * A telnet login refused while the *device's own* authentication backend is
       * unreachable is not a wrong password.
       *
       * Reported with a real configuration: `aaa authentication login telnet group
       * tacacs+ local` plus `line vty 0 4 / login authentication telnet`. Every telnet
       * login is then checked against the TACACS+ server first; when that server cannot be
       * reached, the login fails before the local account is ever consulted, and the
       * device says `% Authentication failed`. SSH on the same box may use a different
       * method list (`aaa authentication login ssh group tacacs+ local`, or the default),
       * so it is worth trying — and worth saying why, because the fix is on the network,
       * not in the stored password.
       */
      const refusal = (error as Error).message;
      const aaaSuspect = /tacacs|radius|aaa|authentication backend/i.test(refusal);
      /**
       * A stalled telnet login falls back to SSH as well as a refused one.
       *
       * Reported with a real switch: telnet stops at the login for longer than any client
       * will wait, because the vty's method list asks a TACACS+ server first. The device is
       * not refusing the account — it is waiting — and SSH on the same box may use a
       * different method list (`aaa authentication login ssh …`, or the default), so it can
       * answer immediately. Trying it costs one connection attempt and turns a dead end into
       * a working session, with the log naming why.
       */
      const kind = (error as { kind?: string }).kind;
      const refusedOverTelnet =
        credentials.target.protocol === 'telnet' && (kind === 'auth' || kind === 'timeout');
      let fallback: CliSession | undefined;
      if (refusedOverTelnet) {
        try {
          fallback = (
            await openTransport(
              { ...credentials.target, protocol: 'ssh', port: DEFAULT_PORTS.ssh, hostKey: credentials.hostKey, enableSecret: credentials.enableSecret },
              { allowFirstUse, readyTimeoutMs: 15_000 },
            )
          ).session;
        } catch (sshError) {
          this.logger.warn(`Telnet was refused and SSH did not answer either: ${(sshError as Error).message}`);
        }
      }
      if (!fallback) {
        this.recordConnectionFailure(deviceId, error);
        throw asHttpFailure(error);
      }
      this.logger.warn(
        (aaaSuspect
          ? 'Telnet refused the login and the device names an authentication server (TACACS+/RADIUS); '
          : 'Telnet refused the login; ') + 'the session was opened over SSH instead.',
      );
      session = fallback;
    }

    // Telnet has no host key, so there is nothing to pin; the branch is skipped by
    // the protocol itself rather than by a null check that would also hide an SSH
    // device that presented no key.
    if (!credentials.hostKey && session.hostKey) {
      // Trust on first use: the key is pinned now, and any other key is refused
      // from this point on.
      this.db.connection
        .prepare('UPDATE device_credentials SET host_key_base64 = ?, host_key_algorithm = ? WHERE device_id = ?')
        .run(session.hostKey.base64, session.hostKey.algorithm, deviceId);
    }

    // A device with no exec channel still has an interactive shell, which is what
    // the terminal has been using all along. The runner picks whichever works and
    // reports which one did, so it can be remembered below.
    let runner: Awaited<ReturnType<typeof openDeviceRunner>>;
    try {
      runner = await openDeviceRunner(session, credentials.execMode, undefined, {
        enableSecret: credentials.enableSecret,
      });
    } catch (error) {
      session.close();
      this.recordConnectionFailure(deviceId, error);
      throw asHttpFailure(error);
    }
    if (credentials.execMode === 'auto') {
      // Remember the measurement so the next read does not repeat the probe. This
      // is a fact about the device, not a preference, so it is written back.
      this.db.connection
        .prepare('UPDATE device_credentials SET exec_mode = ? WHERE device_id = ? AND exec_mode = ?')
        .run(runner.mode, deviceId, 'auto');
    }
    // Carried back to the caller with this session's own result. A device that never
    // reached privileged mode is why it answers "invalid input" to every command.
    const diagnostics: SessionDiagnostics = {
      mode: runner.mode,
      verification: runner.verification,
      privileged: runner.privileged,
      enableOutput: runner.enableOutput,
      banner: '',
    };

    const adapted: RunnerSession = {
      exec: async (command, timeoutMs) => {
        const result = await runner.exec(command, timeoutMs);
        // A shell echoes the command back; an exec channel does not. Stripping the
        // echo here means every caller (probe, operations, verification, the
        // command box) sees the same text either way.
        return runner.mode === 'shell' && command
          ? { ...result, output: stripCommandEcho(result.output, command) }
          : result;
      },
      shell: (columns, rows) => session.shell(columns, rows),
      hostKey: session.hostKey,
    };

    try {
      let adapter: Adapter;
      if (credentials.vendor === 'auto') {
        const banner = await adapted.exec('', 8_000).catch(() => ({ output: '', exitCode: null }));
        // `show version` is read always, not only when the banner is empty. A
        // device can greet with nothing but its prompt (`switch>`), which contains
        // no platform at all, and the previous "banner first, show version only if
        // blank" order therefore classified an IOS-XE switch as unrecognized.
        const version = (await adapted.exec('show version', 12_000).catch(() => ({ output: '', exitCode: null }))).output;
        const text = [version, banner.output].filter((part) => part.trim()).join('\n');
        adapter = detectAdapter(text);
        // Remember what was actually seen. Without it the UI can only say
        // "generic", and nobody can tell a wrong vendor from an unreadable one.
        diagnostics.banner = text.slice(0, 2000);
      } else {
        adapter = adapterFor(credentials.vendor);
      }
      for (const command of adapter.prepareCommands) {
        await adapted.exec(command, 8_000).catch(() => ({ output: '', exitCode: null }));
      }
      return { value: await run(adapted, adapter), diagnostics };
    } finally {
      runner.close();
    }
  }

  /**
   * A device whose key is pinned must present exactly that key. A device that has
   * never been seen may present a key once, which is then pinned; from then on a
   * different key is refused. There is no setting that skips a mismatch.
   */
  private firstUsePending(deviceId: string): boolean {
    return !this.credentialRow(deviceId)?.host_key_base64;
  }

  /** The SHA256 fingerprint an operator can compare with `ssh-keyscan`. */
  private fingerprint(base64: string): string {
    if (!base64) return '';
    return 'SHA256:' + createHash('sha256').update(Buffer.from(base64, 'base64')).digest('base64').replace(/=+$/, '');
  }

  /**
   * Turn a session's own account of itself into one sentence, or nothing.
   *
   * Reported bug this exists for: every capability green, the switch answering in
   * the terminal, and the read still failed with no message shown anywhere. The
   * read *had* collected nothing, but nothing said so. A read that reached the
   * device and learned nothing is an incomplete read, and it has to be named:
   * unprivileged, silent transport, unrecognised vendor, or no ports parsed.
   */
  private describeReadProblem(
    read: {
      adapter: Adapter;
      interfaces: ParsedInterface[] | null;
      vlans: { vlanId: number }[] | null;
      portNote?: string;
    },
    diagnostics: SessionDiagnostics,
  ): string {
    const note = read.portNote ? ` ${read.portNote}` : '';
    /**
     * What the device actually answered decides first. A switch that needs no
     * enable step never reaches a `#` prompt on an exec channel, so a session can
     * report "unknown privilege" and still have read every port — saying
     * "unprivileged" there would be a new lie in place of the old silence.
     */
    const readSomething = (read.interfaces?.length ?? 0) > 0;
    if (readSomething) return '';
    if (!diagnostics.privileged) {
      const lines = diagnostics.enableOutput.trim().split(/\r?\n/).filter(Boolean);
      const said = (lines[lines.length - 1] ?? '').slice(-120);
      const transcript = diagnostics.enableOutput;
      /**
       * Three different things look the same from here, and telling them apart is
       * the whole point of reporting this at all:
       *
       *  - the switch asked for a password and refused what was sent;
       *  - the switch never asked, so it has no enable step (or refuses `enable`);
       *  - there is no secret stored, so `enable` was never sent.
       */
      const asked = /(password|passwd|secret)\s*[:：]/i.test(transcript);
      const refused = /bad secrets|access denied|incorrect password|authentication failed/i.test(transcript);
      const reason = refused
        ? `The switch asked for a password and refused the one stored${said ? ` (last line: "${said}")` : ''}.`
        : !asked
          ? `The switch never asked for a password — it answered${said ? ` "${said}"` : ' nothing'} — so it is refusing the session for another reason.`
          : 'The switch asked for a password but the session never reached the privileged prompt.';
      return (
        'The connection stayed unprivileged, so the switch refused every command. ' +
        `${reason} Set the enable secret in the connection settings, or set Command transport to ` +
        '“Detect automatically” so the app can answer the prompt over a shell.'
      );
    }
    if (diagnostics.verification === 'exec' && read.interfaces === null) {
      return (
        'The commands ran over the SSH exec channel and the switch returned nothing, which cannot be ' +
        'verified from here. Set Command transport to "Detect automatically" so the app can drive an ' +
        'interactive shell instead, then read again.'
      );
    }
    if (read.adapter.id === 'generic') {
      return (
        'The device answered but its banner matched no known vendor, so ports cannot be parsed. ' +
        'Confirm that the device is Cisco IOS-XE and review its connection settings before reading again.'
      );
    }
    if (read.interfaces && read.interfaces.length === 0) {
      return (
        `The switch answered, but no interfaces could be read from its port table.${note}` +
        ' This is reported as a device answer, not as a connection problem.'
      );
    }
    return '';
  }

  /**
   * Test the connection, step by step, and report what actually happened.
   *
   * Reported repeatedly: "telnet still fails" — with a message that names the last step but
   * not the ones before it, so the next question (is it the network, the login, privileged
   * mode, or the command?) cannot be answered from the screen. This runs the same steps a
   * read runs, one at a time, and stops nothing: a step that fails is reported with the
   * device's own words, and the steps after it are marked as not reached. Nothing is
   * written to the device and nothing needs SNMP: `show version` and `show clock` are
   * read-only commands over the console session.
   */
  /**
   * Collect the switch's data from a terminal session the operator already opened.
   *
   * Reported requirement: open the terminal from inside the app, log in, run `enable`, and
   * then press one button to have the console read the switch over *that* session. It is the
   * only path that works when the login itself is the obstacle — the operator can solve it by
   * hand (a TACACS+ fallback, a slow `enable`, a vty quirk) and the read then uses the session
   * that is already proven to work, instead of opening a second one that would fail the same
   * way.
   *
   * The read itself is `readDevice()` — the same commands, fallbacks and parsers as a normal
   * probe — and the result is stored by `storeDeviceRead()`, so every page shows it exactly as
   * if the console had connected on its own.
   */
  async readFromTerminal(
    deviceId: string,
    actorId: string,
    target: {
      channel: SshShellChannel;
      deviceName: string;
      protocol: string;
      privileged: boolean | null;
      /**
       * Receives every command before it is sent.
       *
       * Reported requirement: *all entered commands must be visible in the mini terminal.* The
       * device echoes what it receives on a normal vty, but not on every firmware. The read
       * therefore says what it is about to send, and the terminal prints it — so the screen
       * is the same whether the device echoes or not.
       */
      note?: (line: string) => void;
    },
    options: { refreshStats?: boolean } = {},
  ): Promise<{
    deviceId: string;
    deviceName: string;
    adapter: string;
    adapterLabel: string;
    model: string;
    version: string;
    interfaces: number | null;
    vlans: number | null;
    macEntries: number | null;
    macSourceCommand: string;
    macNote: string;
    portSourceCommand: string;
    portNote: string;
    problem: string;
    privileged: boolean;
    durationMs: number;
    addresses: { method: string; observed: number; matched: number; message: string };
  }> {
    this.requireSwitch(deviceId);
    const startedAt = Date.now();
    const credential = this.credentialRow(deviceId);
    /**
     * The vendor, from the stored choice or from the switch itself.
     *
     * `auto` is resolved by one `show version` over the same channel — the same command a
     * normal path uses — so a switch nobody has classified is still read with the right
     * adapter rather than the generic one.
     */
    let adapter = credential?.vendor && credential.vendor !== 'auto' ? adapterFor(credential.vendor) : adapterFor('auto');
    if (adapter.id === 'generic') {
      target.note?.('show version');
      const banner = await runInShell(target.channel, 'show version', DEFAULT_PROMPT, 12_000).catch(() => null);
      if (banner?.output) adapter = detectAdapter(banner.output);
    }
    // Paging off, through the session the operator is looking at.
    for (const command of adapter.prepareCommands) {
      target.note?.(command);
      await runInShell(target.channel, command, DEFAULT_PROMPT, 8_000).catch(() => null);
    }
    /**
     * The prompt this device is showing, read from the operator's own screen.
     *
     * Reported: *the read on the terminal the operator logged in by hand collects nothing.* A
     * console-opened session starts on a fresh line, so waiting for "a prompt" is enough. The
     * operator's session does not: the screen already holds the echo of what was typed, the
     * answer to it, and the prompt that closed it. Waiting for "a prompt" therefore matched the
     * *previous* one — the tail of the hand-typed session was read as the first command's output,
     * and an earlier `% Invalid input` was reported against a later, perfectly good command.
     *
     * The screen says what the prompt is (`Switch#`, `core-sw-1>`), and waiting for that exact
     * line after each command makes the read exact. Falls back to the general shape when the
     * screen does not end in a prompt.
     */
    const prompt = promptFromScreen(target.channel.recent());

    const session: RunnerSession = {
      exec: async (command, timeoutMs) => {
        target.note?.(command);
        const result = await runInShell(target.channel, command, prompt, timeoutMs ?? PROBE_TIMEOUT_MS);
        /**
         * The echo of this command, not what the screen held before it.
         *
         * A refusal is answered against the command that produced it: the output is cut at the
         * last line that repeats what was sent, so `% Invalid input` from an earlier command can
         * never be read as this one's answer.
         */
        const output = restAfterEcho(stripCommandEcho(result.output, command), command);
        return { ...result, output };
      },
      shell: async () => target.channel,
      hostKey: null,
    };
    const learned = learnedFor(
      this.db.connection
        .prepare('SELECT learned_commands_json AS learned FROM device_services WHERE device_id = ?')
        .get(deviceId) as { learned?: string } | undefined,
    );
    const read = await this.readDevice(session, adapter, { refreshStats: options.refreshStats, learned });
    const stored = await this.storeDeviceRead(deviceId, actorId, read, {
      mode: 'shell',
      verification: 'prompt',
      // The operator's own `enable` is the proof here; the commands' answers are the check.
      privileged: target.privileged !== false,
      enableOutput: '',
      banner: '',
      source: 'terminal',
    });
    return {
      deviceId,
      deviceName: target.deviceName,
      adapter: read.adapter.id,
      adapterLabel: read.adapter.label,
      model: read.identify.model,
      version: read.identify.version,
      interfaces: read.interfaces?.length ?? null,
      vlans: read.vlans?.length ?? null,
      macEntries: read.macEntries?.length ?? null,
      macSourceCommand: read.macCommand,
      macNote: read.macNote,
      portSourceCommand: read.portSourceCommand,
      portNote: read.portNote,
      problem: stored.problem,
      privileged: target.privileged !== false,
      durationMs: Date.now() - startedAt,
      addresses: stored.addresses,
    };
  }

  async testConnection(deviceId: string): Promise<{
    deviceId: string;
    protocol: string;
    host: string;
    port: number;
    ok: boolean;
    steps: { step: string; ok: boolean; detail: string; durationMs: number }[];
    message: string;
  }> {
    const device = this.requireSwitch(deviceId);
    const credentials = this.credentialsFor(deviceId);
    const steps: { step: string; ok: boolean; detail: string; durationMs: number }[] = [];
    const port = credentials.target.port || DEFAULT_PORTS[normaliseProtocol(credentials.target.protocol)];
    const base = {
      deviceId,
      protocol: normaliseProtocol(credentials.target.protocol),
      host: credentials.target.host,
      port,
    };
    const failed = (message: string) => ({
      ...base,
      ok: false,
      steps,
      message,
    });

    // Step 1 — a session, which is the login itself.
    const started = Date.now();
    let session: CliSession;
    try {
      session = (
        await openTransport(
          { ...credentials.target, hostKey: credentials.hostKey, enableSecret: credentials.enableSecret },
          { allowFirstUse: true,
            /**
             * A longer patience than a read uses.
             *
             * Reported with the real switch: telnet went quiet for 15 s at the login and the
             * test called it a failure — while `aaa authentication login … group tacacs+
             * local` makes the device *wait* for the server before it falls back to the local
             * account (typically a few seconds per attempt, several attempts). Waiting the
             * server's own timeout out is the difference between "telnet is broken" and
             * "telnet logs in, slowly, because of the method list".
             */
            readyTimeoutMs: 45_000,
          },
        )
      ).session;
      steps.push({
        step: 'Reach the device and log in',
        ok: true,
        detail: `Signed in over ${base.protocol === 'telnet' ? 'telnet' : 'SSH'} as ${credentials.target.username}.`,
        durationMs: Date.now() - started,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The connection failed.';
      steps.push({
        step: 'Reach the device and log in',
        ok: false,
        detail: message,
        durationMs: Date.now() - started,
      });
      /**
       * Which transport it was matters for the next action, so the summary names it: a
       * telnet login refusal is an account/vty problem, a network error is the path.
       */
      /**
       * A login that *stalls* is reported as waiting, not as a wrong password.
       *
       * Reported, with this exact output on a real switch: telnet went quiet at the login
       * and the device stopped answering. `aaa authentication login … group tacacs+ local`
       * makes it ask the TACACS+ server first and only then the local account, so a server
       * that is down turns every login into a wait. Nothing the client can send changes
       * that; what it can do is say how long it waited, name the two possibilities (the
       * server is unreachable, or the device waits and then falls back), and send the
       * operator to the one screen that settles it — the running configuration.
       */
      const waited = Math.round((Date.now() - started) / 1000);
      const stalled = /did not answer|went quiet|in time/i.test(message);
      return failed(
        stalled
          ? `${base.protocol === 'telnet' ? 'Telnet' : 'SSH'} went quiet at the login for ${waited} s: ` +
            'the device accepted the connection but never asked for — or answered — a password. ' +
            'The usual cause is the vty method list: `aaa authentication login telnet group tacacs+ local` ' +
            'asks the TACACS+/RADIUS server first, so when that host cannot be reached the device waits ' +
            'instead of checking the local account. Two things settle it: the server 192.168.14.21 (or ' +
            'whatever `tacacs server` names) must be reachable, or the vty must check the local account ' +
            'first — `aaa authentication login telnet local group tacacs+`, or `login local` on the ' +
            '`line vty` lines. Nothing on this side can make the switch skip a configured server.'
          : `${base.protocol === 'telnet' ? 'Telnet' : 'SSH'} did not let us in: ${message}`,
      );
    }

    // Step 2 — privileged mode, which the console session already tried during login.
    const privilege = (session as unknown as {
      privilege?: { connected: boolean; enableAttempted: boolean; output: string };
    }).privilege;
    steps.push({
      step: 'Privileged mode (enable)',
      ok: privilege ? privilege.connected : true,
      detail: privilege
        ? privilege.connected
          ? 'The prompt ended in #, so commands are accepted.'
          : privilege.enableAttempted
            ? `The device would not enter privileged mode. ${privilege.output.slice(-300)}`.trim()
            : 'Already privileged on login.'
        : 'Privilege is settled when the first command runs.',
      durationMs: 0,
    });

    // Step 3 — one harmless command, then the one the port table needs.
    /**
     * The commands the test runs, and why there are only two.
     *
     * Reported: a working telnet session on a Catalyst running 12.2 answered the test's
     * `show clock` with `% Invalid input`, so a healthy connection was reported as a failed
     * step. `show clock` is not an IS exec command on that release. `show version` exists on
     * every IOS, is read-only, identifies the device and proves the session is privileged
     * (an unprivileged session refuses it) — so it is the first command, and the port table
     * is the second. Both are read with the chosen vendor's own command names.
     */
    const vendor = credentials.vendor === 'auto' ? SWITCH_VENDOR_ID : credentials.vendor;
    const adapter = adapterFor(vendor);
    const commands: { step: string; command: string }[] = [
      { step: 'Identify the device', command: adapter.commands.identify },
      { step: 'Read the port table', command: adapter.commands.interfaces ?? 'show ip interface brief' },
    ];
    let message = 'The connection works: the device logged in and answered its commands.';
    for (const item of commands) {
      const at = Date.now();
      try {
        const result = await session.exec(item.command, 25_000);
        const text = result.output.trim();
        const refused = /% ?(Invalid input|Incomplete command|Ambiguous command|Unknown command)/i.test(text);
        const note =
          result.failed === 'timeout'
            ? 'The device never returned its prompt for this command.'
            : refused
              ? text.split(/\r?\n/).find((line) => line.trim())?.trim() ?? 'The device refused the command.'
              : text
                ? `${text.split(/\r?\n/).length} line(s), first: ${text.split(/\r?\n/)[0].slice(0, 120)}`
                : 'The device answered with nothing.';
        const ok = !refused && result.failed !== 'timeout' && Boolean(text);
        steps.push({ step: item.step, ok, detail: `${item.command} → ${note}`, durationMs: Date.now() - at });
        if (!ok) {
          message =
            item.step === 'Identify the device'
              ? 'The login worked, but the device refuses even `show version` — the session is not privileged (no enable secret stored), so every command will be refused.'
              : `The device answered "${item.command}" with: ${note}`;
          break;
        }
      } catch (error) {
        steps.push({
          step: item.step,
          ok: false,
          detail: error instanceof Error ? error.message : 'The command failed.',
          durationMs: Date.now() - at,
        });
        message = `The device stopped answering at "${item.command}".`;
        break;
      }
    }
    session.close();

    this.db.connection
      .prepare(
        `INSERT INTO switch_operations (id, device_id, action, interfaces_json, commands_json, result, message, finished_at)
         VALUES (?,?,?,?,?,?,?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`,
      )
      .run(randomUUID(), deviceId, 'test', '[]', '[]', steps.every((step) => step.ok) ? 'succeeded' : 'failed', message.slice(0, 2000));

    return { ...base, ok: steps.every((step) => step.ok), steps, message };
  }

  private recordConnectionFailure(deviceId: string, error: unknown): void {
    const kind = error instanceof SshError ? error.kind : 'network';
    const message = error instanceof Error ? error.message : 'Connection failed.';
    /**
     * Stored on the device as well as in the activity log. A connection failure
     * used to exist only as a row in a tab the operator had no reason to open, so
     * the details page looked exactly as it had before the attempt: no ports, no
     * error, nothing to read. Now the next page load can say what happened.
     */
    this.db.connection
      .prepare(
        `INSERT INTO device_capabilities (device_id, last_result, last_message, last_detail, last_output, last_probe_at)
         VALUES (?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(device_id) DO UPDATE SET last_result=excluded.last_result, last_message=excluded.last_message,
           last_detail=excluded.last_detail, last_output=excluded.last_output, last_probe_at=excluded.last_probe_at`,
      )
      .run(deviceId, 'failed', message, kind, '');
    this.db.connection
      .prepare(
        `INSERT INTO switch_operations (id, device_id, action, interfaces_json, commands_json, result, message, finished_at)
         VALUES (?,?,?,?,?,?,?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`,
      )
      .run(randomUUID(), deviceId, 'probe', '[]', '[]', 'failed', `[${kind}] ${message}`);
  }

  /**
   * Read the device and store what it reported. Interface rows are merged, not
   * replaced, so a port that vanished from the listing keeps its history until
   * an operator removes it, and operator-entered `device_ports` data is never
   * overwritten by the probe.
   */
  /**
   * Read everything the adapter can ask for, over a session the caller owns.
   *
   * Extracted from `probe()` so a read can also run on a session the operator drove by hand —
   * the terminal that is already logged in and already in `enable`. The commands, fallbacks
   * and notes are identical in both paths; only the owner of the session differs, and that is
   * the whole point of this split.
   */
  private async readDevice(
    session: RunnerSession,
    adapter: Adapter,
    options: { refreshStats?: boolean; learned?: { prefix: string; command: string }[] } = {},
  ): Promise<DeviceRead> {
    /**
     * The names to try, in order: the adapter's own, then the operator's.
     *
     * A line the operator typed and this device accepted is evidence about *this* device, so it
     * is used for a table the adapter could not name. The same verb comes first in a family
     * (`show mac …` and `show mac-address-table` are one family, and so are `show interfaces …`
     * and an operator's `show port-status`), which is what makes the match work on a release
     * whose table has a name no adapter lists. Tried only after the adapter's own names, and
     * each candidate has to parse with the table's own parser to be used, so a name from another
     * table is ignored rather than trusted.
     */
    const extraNames = (command: string | undefined): string[] => {
      const family = String(command ?? '').trim().toLowerCase().split(/\s+/).slice(0, 2).join(' ');
      const verb = family.split(' ')[0];
      /** Only the adapter's own name is excluded: the learned ones are exactly what is missing. */
      const known = new Set([command].filter(Boolean).map((name) => String(name).toLowerCase()));
      const candidates = (options.learned ?? []).filter((entry) => entry.command.toLowerCase().split(/\s+/)[0] === verb);
      // The exact family first, then the rest of the verb's commands.
      candidates.sort((left, right) => Number(right.prefix === family) - Number(left.prefix === family));
      return candidates
        .filter((entry) => entry.command.toLowerCase() !== family)
        .map((entry) => entry.command)
        .filter((name, index, all) => all.indexOf(name) === index && !known.has(name.toLowerCase()))
        .slice(0, 4);
    };
    const parse = <T>(output: string, parser: ((text: string) => T) | undefined): T | null => {
      if (!parser || !output.trim()) return null;
      try {
        return parser(output);
      } catch (error) {
        this.logger.warn(`Adapter ${adapter.id} could not parse output: ${(error as Error).message}`);
        return null;
      }
    };

  let identify: { model: string; version: string } = { model: '', version: '' };
  if (adapter.commands.identify) {
    const { output } = await session.exec(adapter.commands.identify, PROBE_TIMEOUT_MS);
    identify = parse(output, adapter.parseIdentify) ?? identify;
    if (commandFailed(output, adapter)) identify = { model: '', version: '' };
  }

  /**
   * The port table, with a second command behind it.
   *
   * Reported: `show vlan brief` parsed 10 VLANs while `show interfaces status`
   * produced 0 interfaces in the same session, after 63 s. Either the table
   * shape was not the one this build uses, or the pager cut it short. Rather
   * than conclude "no ports", a different command with a different shape is
   * asked. What each command actually returned is recorded, because the next
   * question is always "which one failed, and why".
   */
  let interfaces: ParsedInterface[] | null = null;
  let portSourceCommand = '';
  let portNote = '';
  if (adapter.commands.interfaces) {
    const primary = await session.exec(adapter.commands.interfaces, PROBE_TIMEOUT_MS);
    const rejected = commandFailed(primary.output, adapter);
    const parsed = rejected ? null : parse(primary.output, adapter.parseInterfaces);
    if (parsed && parsed.length > 0) {
      interfaces = parsed;
      portSourceCommand = adapter.commands.interfaces;
    } else {
      portNote =
        `${adapter.commands.interfaces} returned ${rejected ? 'an error' : `${primary.output.trim() ? 'text with no parsable rows' : 'nothing'}`}` +
        `${primary.durationMs ? ` after ${primary.durationMs} ms` : ''}` +
        `${primary.paged ? ' (the switch paged its output)' : ''}` +
        `${primary.failed === 'timeout' ? ' and the wait expired before the prompt came back' : ''}.`;
    }
    /**
     * The operator's own port-table command, when the adapter's two names were refused.
     *
     * Reported need: press one button on a session logged in by hand. A release whose port table
     * is called something this adapter does not list is exactly the case where the operator's
     * typing is the only clue to the right name.
     */
    if (!interfaces || interfaces.length === 0) {
      for (const name of extraNames(adapter.commands.interfaces ?? adapter.commands.interfacesFallback)) {
        const tried = await session.exec(name, PROBE_TIMEOUT_MS);
        if (process.env.HF_DEBUG_LEARNED) process.stderr.write(`DBG tried ${name} fail=${commandFailed(tried.output, adapter)} out=${JSON.stringify(tried.output)}\n`);
        const parsed = commandFailed(tried.output, adapter) ? null : parse(tried.output, adapter.parseInterfaces);
        if (parsed && parsed.length > 0) {
          interfaces = parsed;
          portSourceCommand = name;
          portNote += ` ${name} was used: it was typed on this switch in the terminal and accepted.`;
          break;
        }
      }
    }
    if ((!interfaces || interfaces.length === 0) && adapter.commands.interfacesFallback && adapter.parseInterfacesFallback) {
      const fallback = await session.exec(adapter.commands.interfacesFallback, PROBE_TIMEOUT_MS);
      const fallbackParsed = commandFailed(fallback.output, adapter)
        ? null
        : parse(fallback.output, adapter.parseInterfacesFallback);
      if (fallbackParsed && fallbackParsed.length > 0) {
        interfaces = fallbackParsed;
        portSourceCommand = adapter.commands.interfacesFallback;
        portNote += ` ${adapter.commands.interfacesFallback} did return ${fallbackParsed.length} interfaces, so those were used.`;
      } else {
        portNote += ` ${adapter.commands.interfacesFallback} returned nothing usable either.`;
      }
    }
  }

  if (interfaces?.length) {
    // Cisco exposes the actual err-disabled cause in a separate read-only table.
    // Keep the port state separate from ordinary administratively-down interfaces.
    try {
      const disabled = await session.exec('show interfaces status err-disabled', PROBE_TIMEOUT_MS);
      if (!commandFailed(disabled.output, adapter)) {
        const reasons = parseCiscoErrDisabled(disabled.output);
        for (const port of interfaces) {
          const reason = reasons[canonicalCiscoInterfaceName(port.name)];
          if (reason) {
            port.errDisabled = true;
            port.errDisabledReason = reason;
          }
        }
      }
    } catch (error) {
      this.logger.debug('IOS-XE err-disabled detail read was unavailable: ' + (error instanceof Error ? error.message : 'unknown error'));
    }

    // The full IOS-XE switchport stanza is the authoritative source for access/trunk,
    // native/allowed/voice VLAN information. A failed optional command must not
    // discard the successfully parsed status table.
    try {
      const switchport = await session.exec('show interfaces switchport', PROBE_TIMEOUT_MS);
      if (!commandFailed(switchport.output, adapter)) {
        const details = parseCiscoSwitchport(switchport.output);
        for (const port of interfaces) {
          const info = details[canonicalCiscoInterfaceName(port.name)];
          if (!info) continue;
          port.switchportMode = info.switchportMode;
          port.nativeVlanId = info.nativeVlanId;
          port.allowedVlans = info.allowedVlans;
          port.voiceVlanId = info.voiceVlanId;
          if (info.accessVlanId !== null && info.switchportMode === 'access') port.vlanId = info.accessVlanId;
        }
      }
    } catch (error) {
      this.logger.debug('IOS-XE switchport detail read was unavailable: ' + (error instanceof Error ? error.message : 'unknown error'));
    }

    // Optional operational enrichment. Each command is independent: unsupported output
    // must not discard the primary interface table or prevent the remaining reads.
    let etherChannelAvailable = false;
    let spanningTreeAvailable = false;
    let powerInlineAvailable = false;
    let portSecurityAvailable = false;
    let neighborReadAvailable = false;
    try {
      const output = await session.exec('show etherchannel summary', PROBE_TIMEOUT_MS);
      if (!commandFailed(output.output, adapter)) {
        etherChannelAvailable = true;
        const channels = parseCiscoEtherchannel(output.output);
        for (const port of interfaces) port.portChannel = channels[canonicalCiscoInterfaceName(port.name)] ?? '';
      }
    } catch (error) {
      this.logger.debug('IOS-XE EtherChannel details were unavailable: ' + (error instanceof Error ? error.message : 'unknown error'));
    }
    try {
      const output = await session.exec('show spanning-tree', PROBE_TIMEOUT_MS);
      if (!commandFailed(output.output, adapter)) {
        spanningTreeAvailable = true;
        const states = parseCiscoSpanningTree(output.output);
        for (const port of interfaces) {
          const info = states[canonicalCiscoInterfaceName(port.name)];
          port.stpState = info?.state ?? '';
          port.stpRole = info?.role ?? '';
        }
      }
    } catch (error) {
      this.logger.debug('IOS-XE spanning-tree details were unavailable: ' + (error instanceof Error ? error.message : 'unknown error'));
    }
    try {
      const output = await session.exec('show power inline', PROBE_TIMEOUT_MS);
      if (!commandFailed(output.output, adapter)) {
        powerInlineAvailable = true;
        const supplies = parseCiscoPowerInline(output.output);
        for (const port of interfaces) {
          const info = supplies[canonicalCiscoInterfaceName(port.name)];
          port.poeSupported = Boolean(info);
          port.poeEnabled = info?.enabled ?? false;
          port.poePowerMw = info?.powerMw ?? null;
          port.poeMaxPowerMw = info?.maxPowerMw ?? null;
          port.poeDevice = info?.device ?? '';
          port.poeClass = info?.deviceClass ?? '';
        }
      }
    } catch (error) {
      this.logger.debug('IOS-XE PoE details were unavailable: ' + (error instanceof Error ? error.message : 'unknown error'));
    }
    try {
      const output = await session.exec('show port-security', PROBE_TIMEOUT_MS);
      if (!commandFailed(output.output, adapter)) {
        portSecurityAvailable = true;
        const security = parseCiscoPortSecurity(output.output);
        for (const port of interfaces) {
          const finding = security[canonicalCiscoInterfaceName(port.name)];
          port.portSecurityEnabled = Boolean(finding);
          port.portSecurityViolation = finding ?? '';
        }
      }
    } catch (error) {
      this.logger.debug('IOS-XE port-security details were unavailable: ' + (error instanceof Error ? error.message : 'unknown error'));
    }

    let cdpNeighbors: ReturnType<typeof parseCiscoCdpNeighbors> = {};
    let lldpNeighbors: ReturnType<typeof parseCiscoLldpNeighbors> = {};
    try {
      const output = await session.exec('show cdp neighbors detail', PROBE_TIMEOUT_MS);
      if (!commandFailed(output.output, adapter)) {
        neighborReadAvailable = true;
        cdpNeighbors = parseCiscoCdpNeighbors(output.output);
      }
    } catch (error) {
      this.logger.debug('IOS-XE CDP neighbor details were unavailable: ' + (error instanceof Error ? error.message : 'unknown error'));
    }
    try {
      const output = await session.exec('show lldp neighbors detail', PROBE_TIMEOUT_MS);
      if (!commandFailed(output.output, adapter)) {
        neighborReadAvailable = true;
        lldpNeighbors = parseCiscoLldpNeighbors(output.output);
      }
    } catch (error) {
      this.logger.debug('IOS-XE LLDP neighbor details were unavailable: ' + (error instanceof Error ? error.message : 'unknown error'));
    }
    if (neighborReadAvailable) {
      for (const port of interfaces) {
        const key = canonicalCiscoInterfaceName(port.name);
        const cdp = cdpNeighbors[key];
        const lldp = lldpNeighbors[key];
        const preferred = lldp?.name ? lldp : cdp;
        const fallback = preferred === lldp ? cdp : lldp;
        port.neighborName = preferred?.name || fallback?.name || '';
        port.neighborPort = preferred?.port || fallback?.port || '';
        port.neighborPlatform = preferred?.platform || fallback?.platform || '';
        port.neighborAddress = preferred?.address || fallback?.address || '';
        port.neighborProtocol = cdp && lldp ? 'CDP + LLDP' : lldp ? 'LLDP' : cdp ? 'CDP' : '';
      }
    }
    for (const port of interfaces) {
      port.etherChannelAvailable = etherChannelAvailable;
      port.spanningTreeAvailable = spanningTreeAvailable;
      port.powerInlineAvailable = powerInlineAvailable;
      port.portSecurityAvailable = portSecurityAvailable;
      port.neighborReadAvailable = neighborReadAvailable;
    }
  }

  /**
   * The forwarding table, read in the same session as the ports.
   *
   * Reported: this was the one capability that stayed grey. It had never been
   * implemented — `macTable` existed in the capability list only so the UI could
   * show it as unsupported — so no amount of fixing the connection could turn it
   * green. It is read here, next to the port table, and stored as a snapshot.
   */
  let macEntries: ParsedMacEntry[] | null = null;
  /**
   * The forwarding table, under whichever name this release answers to.
   *
   * Reported on a Catalyst running 12.2: the table exists, but `show mac address-table`
   * is not a command on that release — the read was sending a name the device rejects
   * and storing "no entries". The accepted command is kept in `macCommand` so the read
   * can say which one it used.
   */
  let macCommand = '';
  let macNote = '';
  if (adapter.parseMacTable && adapter.capabilities.has('macTable')) {
    const accepted = await runFirstAccepted(
      session,
      [adapter.commands.macTable, ...(adapter.commands.macTableAlternatives ?? []), ...extraNames(adapter.commands.macTable)],
      adapter,
      PROBE_TIMEOUT_MS,
    );
    if (accepted) {
      macCommand = accepted.command;
      const parsed = parse(accepted.output, adapter.parseMacTable);
      if (parsed) macEntries = parsed;
      else macNote = `'${accepted.command}' answered, but nothing in the reply looked like a MAC table.`;
    } else {
      /**
       * Every name was refused. Saying so is the point: the previous behaviour stored
       * an empty table and reported nothing, which looked like a switch with no
       * addresses behind its ports instead of a read that failed its command.
       */
      macNote =
        'The forwarding table could not be read: ' +
        [adapter.commands.macTable, ...(adapter.commands.macTableAlternatives ?? [])].filter(Boolean).join(' and ') +
        ' were both refused by the device.';
    }
  }

  /**
   * The switch's own IP-to-MAC table, read in the same session.
   *
   * Reported: the IP of a port is still empty, and the cameras are not found. The
   * forwarding table gives `port -> MAC`; the ARP table is the only layer-3 fact a
   * switch can add, and reading it here means the addresses belong to the same
   * snapshot as the ports. It is read with the ports rather than guessed from an SNMP
   * community that may not be configured at all.
   */
  let arpEntries: { ip: string; mac: string }[] | null = null;
  if (adapter.parseArpTable) {
    const accepted = await runFirstAccepted(
      session,
      [adapter.commands.arpTable, ...(adapter.commands.arpTableAlternatives ?? []), ...extraNames(adapter.commands.arpTable)],
      adapter,
      PROBE_TIMEOUT_MS,
    );
    if (accepted) {
      const parsed = parse(accepted.output, adapter.parseArpTable);
      if (parsed) arpEntries = parsed;
    }
  }

  let vlans = null as { vlanId: number; name: string; status: string }[] | null;
  const vlanNames = [adapter.commands.vlans, ...extraNames(adapter.commands.vlans)].filter(Boolean) as string[];
  for (const [index, name] of vlanNames.entries()) {
    const { output } = await session.exec(name, PROBE_TIMEOUT_MS);
    if (commandFailed(output, adapter)) continue;
    const parsed = parse(output, adapter.parseVlans);
    if (parsed) {
      vlans = parsed;
      if (index > 0) portNote = `${name} was used for the VLAN list: it was typed on this switch in the terminal and accepted. ${portNote}`.trim();
      break;
    }
  }

  const stats: Record<string, InterfaceStats> = {};
  if (options.refreshStats && adapter.commands.stats && interfaces && adapter.capabilities.has('statistics')) {
    // Statistics are read for the interfaces that exist, in batches, so a
    // 48-port switch does not open 48 channels at once.
    for (const entry of interfaces.slice(0, 96)) {
      try {
        const { output } = await session.exec(adapter.commands.stats(entry.name), PROBE_TIMEOUT_MS);
        if (commandFailed(output, adapter)) continue;
        const parsed = adapter.parseStats ? adapter.parseStats(output) : null;
        if (parsed) stats[entry.name] = parsed;
      } catch {
        // A single unreadable counter must not fail the whole probe.
      }
    }
  }
    return { adapter, identify, interfaces, vlans, stats, portSourceCommand, portNote, macEntries, macCommand, macNote, arpEntries };
  }

  /**
   * Store one read, whichever session produced it.
   *
   * Identical for a read the console ran itself and for a read taken from the terminal the
   * operator drove by hand — the ports, VLANs, forwarding table, counters, the activity row
   * and the IP-per-port join all land in the same tables, so the pages cannot tell the two
   * apart (and should not).
   */
  private async storeDeviceRead(
    deviceId: string,
    actorId: string,
    read: DeviceRead,
    diagnostics: SessionDiagnostics & { source?: string },
  ): Promise<{ problem: string; addresses: { method: string; observed: number; matched: number; message: string }; result: DeviceRead }> {
    const result = read;
  /** Why this read produced what it produced; empty when everything worked. */
  const problem = this.describeReadProblem(read, diagnostics);

  const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  this.db.connection.transaction(() => {
    const capabilities = capabilitiesOf(result.adapter);
    this.db.connection
      .prepare(
        `INSERT INTO device_capabilities
           (device_id, adapter, detected_model, detected_version, capabilities_json, detected_at, detection_banner,
            last_result, last_message, last_detail, last_output, last_probe_at)
         VALUES (?,?,?,?,?,${now},?,?,?,?,?,${now})
         ON CONFLICT(device_id) DO UPDATE SET adapter=excluded.adapter, detected_model=excluded.detected_model,
           detected_version=excluded.detected_version, capabilities_json=excluded.capabilities_json,
           detected_at=excluded.detected_at, detection_banner=excluded.detection_banner,
           last_result=excluded.last_result, last_message=excluded.last_message, last_detail=excluded.last_detail,
           last_output=excluded.last_output, last_probe_at=excluded.last_probe_at`,
      )
      .run(
        deviceId,
        result.adapter.id,
        result.identify.model || this.requireSwitch(deviceId).model,
        result.identify.version,
        JSON.stringify(capabilities),
        // Kept for every adapter, not only `generic`: a wrong vendor is easier to
        // recognise from what the device actually printed than from its name.
        diagnostics.banner ? diagnostics.banner.slice(0, 2000) : '',
        problem ? 'incomplete' : 'ok',
        problem,
        // The privileged-mode explanation is the one an operator can act on.
        diagnostics.privileged ? '' : 'privilege',
        diagnostics.enableOutput.slice(0, 2000),
      );

    if (result.interfaces) {
      const upsert = this.db.connection.prepare(
        `INSERT INTO switch_interfaces
           (id, device_id, interface_name, port_index, description, interface_type, admin_status, oper_status,
            vlan_id, speed_mbps, duplex, poe_supported, poe_enabled, poe_power_mw, last_status_change,
            switchport_mode, native_vlan_id, allowed_vlans, voice_vlan_id, err_disabled, err_disabled_reason,
            port_channel, stp_state, port_security_enabled, port_security_violation,
            stp_role, poe_device, poe_class, poe_max_power_mw,
            neighbor_name, neighbor_port, neighbor_platform, neighbor_address, neighbor_protocol,
            observation_source, updated_at)
         VALUES (@id,@deviceId,@name,@portIndex,@description,@type,@admin,@oper,@vlan,@speed,@duplex,@poeSupported,@poeEnabled,@poePower,@lastChange,
           @switchportMode,@nativeVlan,@allowedVlans,@voiceVlan,@errDisabled,@errDisabledReason,
           @portChannel,@stpState,@portSecurityEnabled,@portSecurityViolation,
           @stpRole,@poeDevice,@poeClass,@poeMaxPower,@neighborName,@neighborPort,@neighborPlatform,@neighborAddress,@neighborProtocol,@observationSource,${now})
         ON CONFLICT(device_id, interface_name) DO UPDATE SET
           port_index=excluded.port_index,
           description=excluded.description,
           interface_type=excluded.interface_type,
           admin_status=excluded.admin_status,
           oper_status=excluded.oper_status,
           vlan_id=excluded.vlan_id,
           speed_mbps=excluded.speed_mbps,
           duplex=excluded.duplex,
           last_status_change=excluded.last_status_change,
           switchport_mode=excluded.switchport_mode,
           native_vlan_id=excluded.native_vlan_id,
           allowed_vlans=excluded.allowed_vlans,
           voice_vlan_id=excluded.voice_vlan_id,
           err_disabled=excluded.err_disabled,
           err_disabled_reason=excluded.err_disabled_reason,
           port_channel=CASE WHEN @etherChannelAvailable=1 THEN excluded.port_channel ELSE switch_interfaces.port_channel END,
           stp_state=CASE WHEN @spanningTreeAvailable=1 THEN excluded.stp_state ELSE switch_interfaces.stp_state END,
           stp_role=CASE WHEN @spanningTreeAvailable=1 THEN excluded.stp_role ELSE switch_interfaces.stp_role END,
           poe_supported=CASE WHEN @powerInlineAvailable=1 THEN excluded.poe_supported ELSE switch_interfaces.poe_supported END,
           poe_enabled=CASE WHEN @powerInlineAvailable=1 THEN excluded.poe_enabled ELSE switch_interfaces.poe_enabled END,
           poe_power_mw=CASE WHEN @powerInlineAvailable=1 THEN excluded.poe_power_mw ELSE switch_interfaces.poe_power_mw END,
           poe_device=CASE WHEN @powerInlineAvailable=1 THEN excluded.poe_device ELSE switch_interfaces.poe_device END,
           poe_class=CASE WHEN @powerInlineAvailable=1 THEN excluded.poe_class ELSE switch_interfaces.poe_class END,
           poe_max_power_mw=CASE WHEN @powerInlineAvailable=1 THEN excluded.poe_max_power_mw ELSE switch_interfaces.poe_max_power_mw END,
           port_security_enabled=CASE WHEN @portSecurityAvailable=1 THEN excluded.port_security_enabled ELSE switch_interfaces.port_security_enabled END,
           port_security_violation=CASE WHEN @portSecurityAvailable=1 THEN excluded.port_security_violation ELSE switch_interfaces.port_security_violation END,
           neighbor_name=CASE WHEN @neighborReadAvailable=1 THEN excluded.neighbor_name ELSE switch_interfaces.neighbor_name END,
           neighbor_port=CASE WHEN @neighborReadAvailable=1 THEN excluded.neighbor_port ELSE switch_interfaces.neighbor_port END,
           neighbor_platform=CASE WHEN @neighborReadAvailable=1 THEN excluded.neighbor_platform ELSE switch_interfaces.neighbor_platform END,
           neighbor_address=CASE WHEN @neighborReadAvailable=1 THEN excluded.neighbor_address ELSE switch_interfaces.neighbor_address END,
           neighbor_protocol=CASE WHEN @neighborReadAvailable=1 THEN excluded.neighbor_protocol ELSE switch_interfaces.neighbor_protocol END,
           observation_source=excluded.observation_source,
           updated_at=${now}`,
      );
      const existing = new Map(this.interfaceRows(deviceId).map((row) => [row.interface_name, row]));
      for (const entry of result.interfaces) {
        const previous = existing.get(entry.name);
        upsert.run({
          id: previous?.id ?? randomUUID(),
          deviceId,
          name: entry.name,
          portIndex: Number.isFinite(entry.portIndex) ? entry.portIndex : 0,
          description: entry.description.slice(0, 240),
          type: /^(?:Po|Port-?channel)\d+/i.test(entry.name)
            ? 'port-channel'
            : /sfp|te|uplink/i.test(entry.name)
              ? 'uplink'
              : 'ethernet',
          admin: entry.adminStatus,
          oper: entry.operStatus,
          vlan: entry.vlanId,
          speed: entry.speedMbps,
          duplex: entry.duplex,
          poeSupported: entry.poeSupported ? 1 : 0,
          poeEnabled: entry.poeEnabled ? 1 : 0,
          poePower: entry.poePowerMw,
          lastChange: entry.lastStatusChange.slice(0, 64),
          switchportMode: entry.switchportMode ?? 'unknown',
          nativeVlan: entry.nativeVlanId ?? null,
          allowedVlans: entry.allowedVlans ?? '',
          voiceVlan: entry.voiceVlanId ?? null,
          errDisabled: entry.errDisabled ? 1 : 0,
          errDisabledReason: entry.errDisabledReason ?? '',
          portChannel: entry.portChannel ?? '',
          stpState: entry.stpState ?? '',
          portSecurityEnabled: entry.portSecurityEnabled ? 1 : 0,
          portSecurityViolation: entry.portSecurityViolation ?? '',
          stpRole: entry.stpRole ?? '',
          poeDevice: entry.poeDevice ?? '',
          poeClass: entry.poeClass ?? '',
          poeMaxPower: entry.poeMaxPowerMw ?? null,
          neighborName: entry.neighborName ?? '',
          neighborPort: entry.neighborPort ?? '',
          neighborPlatform: entry.neighborPlatform ?? '',
          neighborAddress: entry.neighborAddress ?? '',
          neighborProtocol: entry.neighborProtocol ?? '',
          observationSource: 'cli',
          etherChannelAvailable: entry.etherChannelAvailable ? 1 : 0,
          spanningTreeAvailable: entry.spanningTreeAvailable ? 1 : 0,
          powerInlineAvailable: entry.powerInlineAvailable ? 1 : 0,
          portSecurityAvailable: entry.portSecurityAvailable ? 1 : 0,
          neighborReadAvailable: entry.neighborReadAvailable ? 1 : 0,
        });
      }
    }

    /**
     * The forwarding table is a snapshot, so it is replaced rather than merged:
     * an entry that aged out on the switch must disappear here, and a MAC that
     * moved to another port must not leave a stale row claiming the old one.
     */
    if (result.macEntries) {
      this.db.connection.prepare('DELETE FROM switch_mac_entries WHERE device_id = ? AND source = ?').run(deviceId, 'device');
      const macInsert = this.db.connection.prepare(
        `INSERT OR REPLACE INTO switch_mac_entries
           (id, device_id, mac, vlan_id, interface_name, entry_type, source, captured_at)
         VALUES (?,?,?,?,?,?, 'device', ${now})`,
      );
      const seen = new Set<string>();
      for (const entry of result.macEntries) {
        const key = `${entry.mac}|${entry.vlanId ?? ''}|${entry.interfaceName}`;
        if (seen.has(key)) continue;
        seen.add(key);
        macInsert.run(
          randomUUID(),
          deviceId,
          entry.mac.slice(0, 32),
          entry.vlanId,
          entry.interfaceName.slice(0, 120),
          entry.entryType,
        );
      }
    }

    if (result.vlans) {
      const vlanUpsert = this.db.connection.prepare(
        `INSERT INTO switch_vlans (id, device_id, vlan_id, name, status, updated_at)
         VALUES (?,?,?,?,?,${now})
         ON CONFLICT(device_id, vlan_id) DO UPDATE SET name=excluded.name, status=excluded.status, updated_at=${now}`,
      );
      const seen = new Set<number>();
      for (const vlan of result.vlans) {
        vlanUpsert.run(randomUUID(), deviceId, vlan.vlanId, vlan.name.slice(0, 120), vlan.status);
        seen.add(vlan.vlanId);
      }
      // A VLAN that is gone from the device is removed, unless an interface still
      // references it (the interface row is the stronger evidence).
      const referenced = new Set(
        (this.db.connection.prepare('SELECT DISTINCT vlan_id FROM switch_interfaces WHERE device_id = ? AND vlan_id IS NOT NULL').all(deviceId) as { vlan_id: number }[])
          .map((row) => row.vlan_id),
      );
      for (const row of this.db.connection.prepare('SELECT vlan_id FROM switch_vlans WHERE device_id = ?').all(deviceId) as { vlan_id: number }[]) {
        if (!seen.has(row.vlan_id) && !referenced.has(row.vlan_id)) {
          this.db.connection.prepare('DELETE FROM switch_vlans WHERE device_id = ? AND vlan_id = ?').run(deviceId, row.vlan_id);
        }
      }
    }

    for (const [name, stats] of Object.entries(result.stats)) {
      this.db.connection
        .prepare(
          `INSERT INTO interface_snapshots
             (id, device_id, interface_name, rx_bytes, tx_bytes, rx_packets, tx_packets, rx_errors, tx_errors, rx_discards, tx_discards, oper_status)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          randomUUID(), deviceId, name, stats.rxBytes, stats.txBytes, stats.rxPackets, stats.txPackets,
          stats.rxErrors, stats.txErrors, stats.rxDiscards, stats.txDiscards,
          this.interfaceRows(deviceId).find((row) => row.interface_name === name)?.oper_status ?? 'unknown',
        );
    }

    /**
     * The read appears in Activity.
     *
     * Reported: the Activity tab showed nothing at all after a read that failed.
     * A probe only wrote an audit event, and the Activity tab lists operations —
     * so the one place an operator looks for "what happened when I pressed read"
     * was empty, and a failed read left no trace anyone could look at later. The
     * outcome, the reason and the command that produced the ports are recorded
     * with the read itself.
     */
    this.db.connection
      .prepare(
        `INSERT INTO switch_operations
           (id, device_id, actor_user_id, action, interfaces_json, commands_json, result, message, details_json, finished_at)
         VALUES (?,?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`,
      )
      .run(
        randomUUID(),
        deviceId,
        actorId || null,
        'probe',
        JSON.stringify((result.interfaces ?? []).map((entry) => entry.name).slice(0, 200)),
        // Only the command that produced the ports is worth recording; the rest is
        // noise in a row an operator reads in a table cell.
        JSON.stringify([result.portSourceCommand].filter(Boolean)),
        problem ? 'failed' : 'succeeded',
        (problem ||
          `${result.interfaces?.length ?? 0} interfaces and ${result.vlans?.length ?? 0} VLANs read` +
            `${result.macEntries ? `, ${result.macEntries.length} MAC entries` : ''}` +
            `${result.portSourceCommand ? ` via ${result.portSourceCommand}` : ''}`).slice(0, 2000),
        JSON.stringify(
          (result.interfaces ?? []).slice(0, 200).map((entry) => ({
            interfaceName: entry.name,
            status: problem ? 'failed' : 'succeeded',
            message: '',
            output: '',
            verified: '',
          })),
        ),
      );

    this.audit(actorId, 'switch.probed', deviceId, {
      adapter: result.adapter.id,
      interfaces: result.interfaces?.length ?? 0,
      vlans: result.vlans?.length ?? 0,
      stats: Object.keys(result.stats).length,
    });
  })();

  /**
   * IP per port, collected as part of the read.
   *
   * Two sources are merged, in this order of authority:
   *
   *  1. the switch's own ARP table, read in the same session as the port table, so the
   *     address and the port describe one moment;
   *  2. the cameras and NVRs already in the inventory, whose addresses the switch may
   *     never route — a camera on another subnet is still "on this port".
   *
   * No SNMP: reported as an unnecessary dependency, it was removed. The subnet sweep that
   * remains reads the switch's ARP cache over the same console session, so per-port
   * addresses need no community string and no second protocol.
   *
   * A failure here never fails the read: the ports, VLANs and MAC table that were just
   * collected are what the operator asked for.
   */
  let addresses: { method: string; observed: number; matched: number; message: string };
  try {
    const summary = this.ipBindings.ingest(deviceId, {
      arp: read.arpEntries ?? [],
      method: 'arp',
    });
    /**
     * A read that supplies its own pairs needs nothing else.
     *
     * Reported: "can this be read over telnet and SSH without SNMP at all?" It can, and the
     * answer has to be visible in the code: the console already gives the ports, the VLANs,
     * the forwarding table and — over the same session — `show ip arp`. The sweep runs only
     * when the session brought back no pairs at all, which is a switch whose ARP cache is
     * empty, not a switch that needs a different protocol.
     */
    addresses = summary.observed
      ? { method: 'arp', ...summary }
      : { ...(await this.ipBindings.resolveQuietly(deviceId)), matched: summary.matched + 0 };
  } catch (error) {
    addresses = { method: '', observed: 0, matched: 0, message: (error as Error).message };
  }

    return { problem, addresses, result };
  }

  async probe(deviceId: string, actorId: string, options: { refreshStats?: boolean } = {}) {
    const device = this.requireSwitch(deviceId);
    const startedAt = Date.now();
    const capabilitiesRow = this.capabilityRow(deviceId);
    const allowFirstUse = this.firstUsePending(deviceId);

    const learned = learnedFor(
      this.db.connection
        .prepare('SELECT learned_commands_json AS learned FROM device_services WHERE device_id = ?')
        .get(deviceId) as { learned?: string } | undefined,
    );
    const sessionResult = await this.withSession(deviceId, allowFirstUse, async (session, adapter) =>
      this.readDevice(session, adapter, { refreshStats: options.refreshStats, learned }),
    );


    // Unwrapped here rather than at every use below: the read half is what gets
    // stored, the diagnostics half is what explains it.
    const diagnostics = sessionResult.diagnostics;
    const stored = await this.storeDeviceRead(deviceId, actorId, sessionResult.value, diagnostics);
    const { problem, addresses } = stored;
    const result = stored.result;

    // A successful probe is evidence the device is reachable; the monitoring
    // probe owns the device status, so it is left alone here.

    return {
      deviceId,
      /**
       * False when the session stayed at the unprivileged prompt. Every command
       * is refused there, and the operator needs to be told to add the enable
       * secret rather than left with a device that "returns nothing".
       */
      privileged: diagnostics.privileged,
      enableOutput: diagnostics.enableOutput.slice(0, 600),
      /** The transport this read actually used, so Settings shows the measurement. */
      mode: diagnostics.mode,
      /**
       * Empty when the read worked. Otherwise the sentence that says what went
       * wrong — a silent failure was the reported bug, so it is part of the
       * result rather than something the UI has to infer.
       */
      problem,
      adapter: result.adapter.id,
      adapterLabel: result.adapter.label,
      model: result.identify.model,
      version: result.identify.version,
      capabilities: capabilitiesOf(result.adapter),
      interfaces: result.interfaces?.length ?? null,
      vlans: result.vlans?.length ?? null,
      /** Rows in the forwarding table, null when the vendor does not offer one. */
      macEntries: result.macEntries?.length ?? null,
      /** The command that produced the forwarding table, and why it may be empty. */
      macSourceCommand: result.macCommand,
      macNote: result.macNote,
      statisticsCollected: Object.keys(result.stats).length,
      /** Which command produced the port list, and what the other one said. */
      portSourceCommand: result.portSourceCommand,
      portNote: result.portNote,
      durationMs: Date.now() - startedAt,
      /** What the address pass found, so the page can say it without a second call. */
      addresses: {
        method: addresses.method,
        observed: addresses.observed,
        matched: addresses.matched,
        message: addresses.message,
      },
      previouslyDetected: Boolean(capabilitiesRow),
      hostKey: {
        pinned: Boolean(this.credentialRow(deviceId)?.host_key_base64),
        fingerprint: this.fingerprint(this.credentialRow(deviceId)?.host_key_base64 ?? ''),
      },
    };
  }

  /* ----------------------------------------------------------- interfaces */

  listInterfaces(deviceId: string) {
    this.requireSwitch(deviceId);
    const rows = this.interfaceRows(deviceId);
    const snmpRows = this.db.connection
      .prepare(
        'SELECT interface_name, description, admin_status, oper_status, pvid, speed_mbps, captured_at ' +
        'FROM switch_snmp_interfaces WHERE device_id = ?',
      )
      .all(deviceId) as {
      interface_name: string;
      description: string;
      admin_status: string;
      oper_status: string;
      pvid: number | null;
      speed_mbps: number | null;
      captured_at: string;
    }[];
    const snmpByName = new Map(
      snmpRows.map((entry) => [canonicalCiscoInterfaceName(entry.interface_name).toLowerCase(), entry]),
    );
    const macs = this.db.connection
      .prepare('SELECT port_number, name, status, vlan_id, ip_address, details, source FROM device_ports WHERE device_id = ?')
      .all(deviceId) as {
        port_number: number;
        name: string;
        status: 'unknown' | 'up' | 'down';
        vlan_id: number | null;
        ip_address: string;
        details: string;
        source: 'manual' | 'snmp';
      }[];
    /**
     * The addresses behind each interface.
     *
     * A read collects them, but the port map has to show them without opening a pop-up
     * per socket, so they travel with the interface rows. The list is small (one entry
     * per device that answered) and a port with no address simply has none.
     */
    const bindings = this.db.connection
      .prepare(
        `SELECT interface_name AS interfaceName, ip_address AS ip, mac, vlan_id AS vlanId, method,
                source, label, last_seen_at AS seen
           FROM switch_ip_bindings WHERE device_id = ? AND interface_name <> ''
           ORDER BY last_seen_at DESC`,
      )
      .all(deviceId) as {
      interfaceName: string;
      ip: string;
      mac: string;
      vlanId: number | null;
      method: string;
      source: string;
      label: string;
      seen: string;
    }[];
    const addressesFor = new Map<string, typeof bindings>();
    for (const binding of bindings) {
      const key = canonicalCiscoInterfaceName(binding.interfaceName).toLowerCase();
      const list = addressesFor.get(key) ?? [];
      list.push(binding);
      addressesFor.set(key, list);
    }
    return rows.map((row) => {
      const snmp = snmpByName.get(canonicalCiscoInterfaceName(row.interface_name).toLowerCase());
      const cliObserved = row.observation_source === 'cli';
      // CLI remains authoritative for switchport/VLAN semantics. SNMP fills gaps for an
      // SNMP-only row or for fields the CLI has genuinely left unknown.
      const adminStatus = cliObserved ? row.admin_status : snmp?.admin_status ?? row.admin_status;
      const operStatus = cliObserved ? row.oper_status : snmp?.oper_status ?? row.oper_status;
      // For an SNMP-only interface, a null PVID in the latest snapshot means "not reported".
      // Do not keep an older value from a previous SNMP poll; CLI VLAN data remains authoritative.
      const vlanId = cliObserved ? row.vlan_id : snmp ? snmp.pvid : row.vlan_id;
      const description = row.description || snmp?.description || '';
      const speedMbps = row.speed_mbps ?? snmp?.speed_mbps ?? null;
      return ({
      id: row.id,
      interfaceName: row.interface_name,
      portIndex: row.port_index,
      description,
      interfaceType: row.interface_type,
      adminStatus,
      operStatus,
      vlanId,
      speedMbps,
      duplex: row.duplex,
      poeSupported: row.poe_supported === 1,
      poeEnabled: row.poe_enabled === 1,
      poePowerMw: row.poe_power_mw,
      lastStatusChange: row.last_status_change,
      switchportMode: row.switchport_mode,
      nativeVlanId: row.native_vlan_id,
      allowedVlans: row.allowed_vlans,
      voiceVlanId: row.voice_vlan_id,
      errDisabled: row.err_disabled === 1,
      errDisabledReason: row.err_disabled_reason,
      portChannel: row.port_channel,
      stpState: row.stp_state,
      portSecurityEnabled: row.port_security_enabled === 1,
      portSecurityViolation: row.port_security_violation,
      stpRole: row.stp_role,
      poeDevice: row.poe_device,
      poeClass: row.poe_class,
      poeMaxPowerMw: row.poe_max_power_mw,
      neighborName: row.neighbor_name,
      neighborPort: row.neighbor_port,
      neighborPlatform: row.neighbor_platform,
      neighborAddress: row.neighbor_address,
      neighborProtocol: row.neighbor_protocol,
      observationSource: row.observation_source,
      updatedAt: row.updated_at,
      /** Operator-entered metadata for the matching port number, when present. */
      manual: (() => {
        const manual = macs.find((entry) => entry.port_number === row.port_index && entry.source === 'manual');
        return manual ? {
          port_number: manual.port_number,
          name: manual.name,
          status: manual.status,
          vlan_id: manual.vlan_id,
          ip_address: manual.ip_address,
          details: manual.details,
        } : null;
      })(),
      /**
       * Addresses resolved for this port by the last read, newest first.
       *
       * Separate from `manual.ip_address` on purpose: a typed address is a decision,
       * a resolved one is an observation, and the map shows both without confusing
       * them. Empty means nothing answered for this port, not that the port is empty.
       */
      addresses: (addressesFor.get(canonicalCiscoInterfaceName(row.interface_name).toLowerCase()) ?? []).map((binding) => ({
        ip: binding.ip,
        mac: binding.mac,
        vlanId: binding.vlanId,
        method: binding.method === 'arp' ? 'arp' : 'snmp',
        /** Who answered, which is not the same question as which run collected it. */
        source: binding.source || (binding.method === 'arp' ? 'sweep' : 'snmp'),
        /** The camera or NVR name, when the address came from the inventory. */
        label: binding.label || '',
        lastSeenAt: binding.seen,
      })),
    });
    });
  }

  /**
   * Compare the operator-maintained port inventory with the latest SNMP observation.
   * This method is read-only. Differences are review items, never automatic updates.
   */
  compareManualWithSnmp(deviceId: string) {
    this.requireSwitch(deviceId);
    const manualRows = this.db.connection.prepare(
      "SELECT port_number, name, status, vlan_id, ip_address, details FROM device_ports WHERE device_id = ? AND source = 'manual' ORDER BY port_number",
    ).all(deviceId) as {
      port_number: number;
      name: string;
      status: 'unknown' | 'up' | 'down';
      vlan_id: number | null;
      ip_address: string;
      details: string;
    }[];
    const observedRows = this.db.connection.prepare(
      'SELECT interface_name, port_index, admin_status, oper_status, pvid AS vlan_id, captured_at AS updated_at ' +
      'FROM switch_snmp_interfaces WHERE device_id = ? ORDER BY port_index, interface_name',
    ).all(deviceId) as {
      interface_name: string;
      port_index: number;
      admin_status: string;
      oper_status: string;
      vlan_id: number | null;
      updated_at: string;
    }[];
    const ready = observedRows.length > 0;
    const byPort = new Map<number, typeof observedRows>();
    for (const observed of observedRows) {
      const entries = byPort.get(observed.port_index) ?? [];
      entries.push(observed);
      byPort.set(observed.port_index, entries);
    }
    type Difference = 'status' | 'vlan' | 'missing-snmp' | 'missing-manual' | 'ambiguous';
    type ComparisonItem = {
      portNumber: number;
      interfaceName: string;
      manual: { name: string; status: string; vlanId: number | null; ipAddress: string; details: string } | null;
      observed: { adminStatus: string; operStatus: string; vlanId: number | null; source: 'snmp'; updatedAt: string } | null;
      differences: Difference[];
    };
    const items: ComparisonItem[] = [];
    const matched = new Set<string>();
    const manualPayload = (row: typeof manualRows[number]) => ({
      name: row.name,
      status: row.status,
      vlanId: row.vlan_id,
      ipAddress: row.ip_address,
      details: row.details,
    });
    const observedPayload = (row: typeof observedRows[number]) => ({
      adminStatus: row.admin_status,
      operStatus: row.oper_status,
      vlanId: row.vlan_id,
      source: 'snmp' as const,
      updatedAt: row.updated_at,
    });
    if (ready) {
      for (const manual of manualRows) {
        const candidates = byPort.get(manual.port_number) ?? [];
        if (candidates.length === 0) {
          items.push({
            portNumber: manual.port_number,
            interfaceName: '',
            manual: manualPayload(manual),
            observed: null,
            differences: ['missing-snmp'],
          });
          continue;
        }
        if (candidates.length > 1) {
          items.push({
            portNumber: manual.port_number,
            interfaceName: candidates.map((entry) => entry.interface_name).join(', '),
            manual: manualPayload(manual),
            observed: null,
            differences: ['ambiguous'],
          });
          continue;
        }
        const observed = candidates[0];
        matched.add(observed.interface_name);
        const differences: Difference[] = [];
        if (manual.status !== 'unknown' && observed.oper_status !== 'unknown' && manual.status !== observed.oper_status) {
          differences.push('status');
        }
        if (manual.vlan_id !== null && observed.vlan_id !== null && manual.vlan_id !== observed.vlan_id) {
          differences.push('vlan');
        }
        items.push({
          portNumber: manual.port_number,
          interfaceName: observed.interface_name,
          manual: manualPayload(manual),
          observed: observedPayload(observed),
          differences,
        });
      }
      for (const observed of observedRows) {
        if (matched.has(observed.interface_name)) continue;
        if (manualRows.some((manual) => manual.port_number === observed.port_index)) continue;
        items.push({
          portNumber: observed.port_index,
          interfaceName: observed.interface_name,
          manual: null,
          observed: observedPayload(observed),
          differences: ['missing-manual'],
        });
      }
    }
    const discrepancyCount = items.filter((item) => item.differences.length > 0).length;
    return {
      deviceId,
      ready,
      message: ready
        ? 'Comparison uses the latest SNMP observation. Manual inventory was not modified.'
        : 'No SNMP observations are available yet. Save SNMP credentials and run Read SNMP first.',
      manualCount: manualRows.length,
      observedCount: observedRows.length,
      matchedCount: items.filter((item) => item.differences.length === 0).length,
      discrepancyCount,
      checkedAt: observedRows.reduce((latest, item) => item.updated_at > latest ? item.updated_at : latest, ''),
      items: items.sort((left, right) => left.portNumber - right.portNumber || left.interfaceName.localeCompare(right.interfaceName)),
    };
  }

  /**
   * The forwarding table as of the last read, optionally filtered.
   *
   * Two questions are asked of this data and both are answered here: "what is on
   * this port" (by interface) and "where is this machine" (by address or a partial
   * address, which is how an operator usually has one — a label on a device, not
   * the full 48 bits).
   */
  listMacEntries(deviceId: string, filter: { interfaceName?: string; mac?: string; vlanId?: number; limit?: number } = {}) {
    this.requireSwitch(deviceId);
    const where = ['device_id = ?'];
    const params: (string | number)[] = [deviceId];
    if (filter.interfaceName) {
      where.push('interface_name = ?');
      params.push(filter.interfaceName);
    }
    if (filter.vlanId !== undefined && Number.isFinite(filter.vlanId)) {
      where.push('vlan_id = ?');
      params.push(filter.vlanId);
    }
    if (filter.mac) {
      /**
       * A partial address is matched with its separators removed, so `1b2f` finds
       * `00:1b:2f:3a:4c:5d` regardless of the format the operator typed.
       */
      const needle = filter.mac.toLowerCase().replace(/[^0-9a-z]/g, '');
      where.push("replace(replace(mac, ':', ''), '.', '') LIKE ?");
      // Matched anywhere, not only at the start: `1b2f` is a fragment of
      // `00:1b:2f:3a:4c:5d`, and that is how an operator reads a label.
      params.push(`%${needle}%`);
    }
    const bounded = Math.min(Math.max(filter.limit ?? 500, 1), 5000);
    const rows = this.db.connection
      .prepare(
        `SELECT * FROM switch_mac_entries WHERE ${where.join(' AND ')}
          ORDER BY interface_name, mac LIMIT ?`,
      )
      .all(...params, bounded) as {
      id: string;
      mac: string;
      vlan_id: number | null;
      interface_name: string;
      entry_type: string;
      source: string;
      captured_at: string;
    }[];
    /**
     * Sorted here rather than in SQL: port names are text, so `ORDER BY
     * interface_name` produced 1, 10, 11, …, 19, 2, 20. The operator reads a
     * MAC table as a list of ports, so it is ordered like one.
     */
    const interfaceNames = new Map(
      this.interfaceRows(deviceId).map((entry) => [
        canonicalCiscoInterfaceName(entry.interface_name).toLowerCase(),
        entry.interface_name,
      ]),
    );
    const resolveInterfaceName = (name: string) =>
      interfaceNames.get(canonicalCiscoInterfaceName(name).toLowerCase()) ?? canonicalCiscoInterfaceName(name);
    return rows
      .map((row) => ({
        id: row.id,
        mac: row.mac,
        vlanId: row.vlan_id,
        interfaceName: resolveInterfaceName(row.interface_name),
        entryType: row.entry_type,
        source: row.source,
        capturedAt: row.captured_at,
      }))
      .sort(
        (left, right) =>
          compareInterfaceNames(left.interfaceName, right.interfaceName) ||
          left.mac.localeCompare(right.mac),
      );
  }

  /**
   * How many addresses are learned per port, and when the table was read.
   *
   * The port map asks this so a port can show "3 devices" without loading the
   * whole table, which is the difference between a useful page and a slow one on
   * a switch with thousands of entries.
   */
  macSummary(deviceId: string) {
    this.requireSwitch(deviceId);
    const rows = this.db.connection
      .prepare(
        `SELECT interface_name, COUNT(*) AS total, MAX(captured_at) AS captured_at
           FROM switch_mac_entries WHERE device_id = ? AND source = 'device'
          GROUP BY interface_name ORDER BY interface_name`,
      )
      .all(deviceId) as { interface_name: string; total: number; captured_at: string }[];
    const total = rows.reduce((sum, row) => sum + row.total, 0);
    const interfaceNames = new Map(
      this.interfaceRows(deviceId).map((entry) => [
        canonicalCiscoInterfaceName(entry.interface_name).toLowerCase(),
        entry.interface_name,
      ]),
    );
    const resolveInterfaceName = (name: string) =>
      interfaceNames.get(canonicalCiscoInterfaceName(name).toLowerCase()) ?? canonicalCiscoInterfaceName(name);
    /**
     * The addresses themselves, not only how many.
     *
     * Reported requirement: the port map gets a MAC column, and a port holding more than one
     * address shows the rest on hover. That needs the addresses, so they travel with the summary
     * the map already loads — bounded per port, newest first, because a core port can learn
     * hundreds and the map has one cell to print them in.
     */
    const perPort = this.db.connection
      .prepare(
        `SELECT interface_name, mac, vlan_id, entry_type
           FROM switch_mac_entries
          WHERE device_id = ? AND source = 'device' AND interface_name <> ''
          ORDER BY interface_name, captured_at DESC, mac`,
      )
      .all(deviceId) as { interface_name: string; mac: string; vlan_id: number | null; entry_type: string }[];
    const macsByInterface: Record<string, { mac: string; vlanId: number | null; entryType: string }[]> = {};
    for (const macRow of perPort) {
      const interfaceName = resolveInterfaceName(macRow.interface_name);
      const list = (macsByInterface[interfaceName] ??= []);
      if (list.length < MACS_PER_PORT) {
        list.push({ mac: macRow.mac, vlanId: macRow.vlan_id, entryType: macRow.entry_type });
      }
    }
    const byInterface: Record<string, number> = {};
    for (const row of rows) {
      if (!row.interface_name) continue;
      const interfaceName = resolveInterfaceName(row.interface_name);
      byInterface[interfaceName] = (byInterface[interfaceName] ?? 0) + row.total;
    }
    return {
      total,
      capturedAt: rows[0]?.captured_at ?? this.capabilityRow(deviceId)?.last_probe_at ?? '',
      byInterface,
      macsByInterface,
    };
  }

  listVlans(deviceId: string) {
    this.requireSwitch(deviceId);
    const vlans = this.db.connection
      .prepare('SELECT * FROM switch_vlans WHERE device_id = ? ORDER BY vlan_id')
      .all(deviceId) as { id: string; vlan_id: number; name: string; status: string; updated_at: string }[];
    const interfaces = this.listInterfaces(deviceId);
    return vlans.map((vlan) => ({
      id: vlan.id,
      vlanId: vlan.vlan_id,
      name: vlan.name,
      status: vlan.status,
      updatedAt: vlan.updated_at,
      interfaces: interfaces
        .filter((entry) => entry.vlanId === vlan.vlan_id)
        .map((entry) => entry.interfaceName)
        .sort(compareInterfaceNames),
    }));
  }

  /**
   * Create, rename or delete a VLAN on the device.
   *
   * The VLAN list used to be read-only, so a VLAN with a typo in its name, or a
   * VLAN that should not exist, could only be fixed in a terminal. This is the
   * same shape as a port change: privileged mode first, the adapter's commands,
   * then the device is read again and the answer is what the device reports,
   * never what the command printed.
   */
  async applyVlanChange(deviceId: string, input: Input, actorId: string, clientIp: string) {
    const device = this.requireSwitch(deviceId);
    const capability = this.capabilityRow(deviceId);
    if (!capability) {
      throw new BadRequestException('Detect this device first: capabilities are unknown, so no VLAN can be changed.');
    }
    const adapter = adapterFor(capability.adapter);
    if (!adapter.buildVlanCommands) {
      throw new BadRequestException(`The ${adapter.label} adapter cannot change VLANs.`);
    }

    const vlanId = Number(input.vlanId);
    if (!Number.isInteger(vlanId) || vlanId < 1 || vlanId > 4094) {
      throw new BadRequestException('A VLAN id must be an integer between 1 and 4094.');
    }
    const kind = String(input.kind ?? 'create');
    if (kind !== 'create' && kind !== 'rename' && kind !== 'delete') {
      throw new BadRequestException('kind must be create, rename or delete.');
    }
    const rawName = String(input.name ?? '').trim();
    if (kind !== 'delete') {
      if (!rawName) throw new BadRequestException('A VLAN name is required.');
      if (rawName.length > 32) throw new BadRequestException('A VLAN name is limited to 32 characters.');
      // The name goes into a command, so it may only contain what every vendor
      // accepts unquoted: letters, digits, dot, dash, underscore and space.
      if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(rawName)) {
        throw new BadRequestException('A VLAN name may only contain letters, digits, dot, dash, underscore and spaces.');
      }
    }

    const existing = this.db.connection
      .prepare('SELECT vlan_id, name FROM switch_vlans WHERE device_id = ? AND vlan_id = ?')
      .get(deviceId, vlanId) as { vlan_id: number; name: string } | undefined;
    if (kind === 'create' && existing) {
      throw new ConflictException(`VLAN ${vlanId} already exists on this switch (${existing.name}). Use rename to change its name.`);
    }
    if (kind !== 'create' && !existing) {
      throw new NotFoundException(`This switch has no VLAN ${vlanId}.`);
    }
    if (kind === 'delete') {
      const ports = this.db.connection
        .prepare('SELECT interface_name FROM switch_interfaces WHERE device_id = ? AND vlan_id = ? LIMIT 5')
        .all(deviceId, vlanId) as { interface_name: string }[];
      if (ports.length) {
        throw new BadRequestException(
          `VLAN ${vlanId} still carries ${ports.map((row) => row.interface_name).join(', ')}. Move those ports to another VLAN first.`,
        );
      }
    }

    const commands = adapter.buildVlanCommands({ kind, vlanId, name: rawName } as never);
    const credentials = this.credentialRow(deviceId);
    if (!credentials) throw new BadRequestException('Register SSH credentials for this switch first.');

    const startedAt = new Date().toISOString();
    let transcript = '';
    let failure = '';
    let verified = false;

    const run = async () => {
      const rawSession = await this.openStoredSession(deviceId, credentials, !credentials.host_key_base64);
      const storedMode = String((credentials as { exec_mode?: string }).exec_mode ?? 'auto');
      const runner = await openDeviceRunner(
        rawSession,
        storedMode === 'exec' || storedMode === 'shell' ? storedMode : 'auto',
        undefined,
        { enableSecret: enableSecretOf(credentials) },
      );
      if (!runner.privileged) {
        const said = runner.enableOutput.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
        runner.close();
        throw new BadRequestException(
          'The connection to this switch could not reach privileged mode, so the VLAN was not changed. ' +
            (said ? `The switch answered "${said.slice(-120)}". ` : '') +
            'Set the enable secret in the connection settings, then try again.',
        );
      }
      try {
        for (const command of commands) {
          const { output } = await runner.exec(command, 20_000);
          transcript += output + '\n';
          if (commandFailed(output, adapter)) {
            failure = output.trim() || 'The device rejected the command.';
            throw new BadRequestException(failure);
          }
        }
        // Read the VLAN list back: a rename that the device ignored looks like a
        // success until someone checks.
        const vlanCommand = adapter.commands.vlans ?? 'show vlan brief';
        const { output } = await runner.exec(vlanCommand, PROBE_TIMEOUT_MS);
        const parsed = adapter.parseVlans ? adapter.parseVlans(output) : [];
        const row = parsed.find((candidate) => candidate.vlanId === vlanId);
        if (kind === 'delete') {
          verified = !row;
          if (row) failure = `The device still lists VLAN ${vlanId}.`;
        } else {
          verified = Boolean(row) && row!.name.trim() === rawName;
          if (!verified) failure = `The device reports VLAN ${vlanId} as "${row?.name ?? 'missing'}".`;
        }
        if (verified) this.storeVlan(deviceId, vlanId, kind === 'delete' ? '' : rawName, row?.status ?? 'active');
        if (kind === 'delete') {
          this.db.connection.prepare('DELETE FROM switch_vlans WHERE device_id = ? AND vlan_id = ?').run(deviceId, vlanId);
        }
      } finally {
        runner.close();
      }
    };

    let throwable: unknown = null;
    try {
      await this.serialize(deviceId, run);
    } catch (error) {
      throwable = error;
    }

    const result = throwable ? 'failed' : verified ? 'succeeded' : 'failed';
    const message =
      throwable instanceof Error
        ? throwable.message
        : verified
          ? kind === 'delete'
            ? `VLAN ${vlanId} is gone from the device.`
            : `VLAN ${vlanId} verified on the device as "${rawName}".`
          : failure;

    this.db.connection
      .prepare(
        `INSERT INTO switch_operations
           (id, device_id, actor_user_id, action, interfaces_json, previous_value, new_value, commands_json, result, message, details_json, created_at, finished_at)
         VALUES (@id,@deviceId,@actorId,@action,@interfaces,@previous,@newValue,@commands,@result,@message,@details,@startedAt, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`,
      )
      .run({
        id: randomUUID(),
        deviceId,
        actorId: actorId || null,
        action: 'vlan-' + kind,
        interfaces: JSON.stringify([]),
        previous: existing ? `vlan ${vlanId}=${existing.name}` : `vlan ${vlanId} did not exist`,
        newValue: kind === 'delete' ? `vlan ${vlanId} removed` : `vlan ${vlanId}=${rawName}`,
        commands: JSON.stringify(commands),
        result,
        message: message.slice(0, 2000),
        details: JSON.stringify([{ interfaceName: `VLAN ${vlanId}`, status: result === 'succeeded' ? 'succeeded' : 'failed', message, output: transcript.trim().slice(0, 4000), verified: verified ? 'yes' : 'no' }]),
        startedAt,
      });

    this.audit(actorId, 'switch.vlan', deviceId, { kind, vlanId, name: rawName, result, clientIp });
    if (throwable) throw throwable;
    if (!verified) throw new BadRequestException(message || 'The device did not confirm the change.');
    return {
      vlanId,
      kind,
      name: rawName,
      result,
      message,
      commands,
      output: transcript.trim().slice(0, 4000),
      vlans: this.listVlans(deviceId),
    };
  }

  /** One VLAN row, from a device read, without deleting anything else. */
  private storeVlan(deviceId: string, vlanId: number, name: string, status: string): void {
    this.db.connection
      .prepare(
        `INSERT INTO switch_vlans (id, device_id, vlan_id, name, status, updated_at)
         VALUES (?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(device_id, vlan_id) DO UPDATE SET name=excluded.name, status=excluded.status, updated_at=excluded.updated_at`,
      )
      .run(randomUUID(), deviceId, vlanId, name.slice(0, 120), status || 'active');
  }

  /** Stored counters, newest first. Nothing is interpolated. */
  statistics(deviceId: string, interfaceName: string | undefined, limit = 120) {
    this.requireSwitch(deviceId);
    const bounded = Math.min(Math.max(limit, 1), 500);
    const rows = interfaceName
      ? this.db.connection
          .prepare(
            `SELECT * FROM interface_snapshots WHERE device_id = ? AND interface_name = ?
              ORDER BY captured_at DESC LIMIT ?`,
          )
          .all(deviceId, interfaceName, bounded)
      : this.db.connection
          .prepare('SELECT * FROM interface_snapshots WHERE device_id = ? ORDER BY captured_at DESC LIMIT ?')
          .all(deviceId, bounded);
    return (rows as {
      id: string; interface_name: string; captured_at: string; rx_bytes: number | null; tx_bytes: number | null;
      rx_packets: number | null; tx_packets: number | null; rx_errors: number | null; tx_errors: number | null;
      rx_discards: number | null; tx_discards: number | null; oper_status: string;
    }[]).map((row) => ({
      id: row.id,
      interfaceName: row.interface_name,
      capturedAt: row.captured_at,
      rxBytes: row.rx_bytes,
      txBytes: row.tx_bytes,
      rxPackets: row.rx_packets,
      txPackets: row.tx_packets,
      rxErrors: row.rx_errors,
      txErrors: row.tx_errors,
      rxDiscards: row.rx_discards,
      txDiscards: row.tx_discards,
      operStatus: row.oper_status,
    }));
  }

  /** Read one interface's counters live, for the port details panel. */
  async statFor(deviceId: string, interfaceName: string) {
    const device = this.requireSwitch(deviceId);
    const name = this.validateInterfaceName(deviceId, interfaceName);
    return this.withSession(deviceId, this.firstUsePending(deviceId), async (session, adapter) => {
      if (!adapter.commands.stats || !adapter.capabilities.has('statistics')) {
        throw new BadRequestException(`The ${adapter.label} adapter cannot read interface counters for this device.`);
      }
      const { output } = await session.exec(adapter.commands.stats(name), PROBE_TIMEOUT_MS);
      if (commandFailed(output, adapter)) {
        throw new BadRequestException('The device did not accept the counter query.');
      }
      return {
        deviceId: device.id,
        interfaceName: name,
        capturedAt: new Date().toISOString(),
        counters: adapter.parseStats ? adapter.parseStats(output) : null,
        raw: output.slice(0, 4000),
      };
    });
  }

  private validateInterfaceName(deviceId: string, interfaceName: string): string {
    const name = String(interfaceName ?? '').trim();
    if (!name || name.length > 64) throw new BadRequestException('interfaceName is required.');
    // Only an interface the device actually reported can be addressed: a command
    // is never built from an arbitrary string.
    const known = this.db.connection
      .prepare('SELECT interface_name FROM switch_interfaces WHERE device_id = ? AND interface_name = ?')
      .get(deviceId, name) as { interface_name: string } | undefined;
    if (!known) throw new BadRequestException(`This switch has no interface named ${name}.`);
    return known.interface_name;
  }

  /* ------------------------------------------------------------- previews */

  private buildSetting(action: string, value: unknown): PortSetting {
    switch (action) {
      case 'enable':
        return { kind: 'enable' };
      case 'disable':
        return { kind: 'disable' };
      case 'restart':
        return { kind: 'restart' };
      case 'description': {
        const text = String(value ?? '').trim();
        if (text.length > 200) throw new BadRequestException('A description is limited to 200 characters.');
        return { kind: 'description', value: text };
      }
      case 'vlan': {
        const vlan = Number(value);
        if (!Number.isInteger(vlan) || vlan < 1 || vlan > 4094) {
          throw new BadRequestException('A VLAN id must be an integer between 1 and 4094.');
        }
        return { kind: 'vlan', value: vlan };
      }
      case 'speed': {
        const speed = String(value ?? '').trim();
        if (!/^(10|100|1000|2500|5000|10000|auto)$/.test(speed)) {
          throw new BadRequestException('speed must be 10, 100, 1000, 2500, 5000, 10000 or auto.');
        }
        return { kind: 'speed', value: speed };
      }
      case 'duplex': {
        const duplex = String(value ?? '').trim();
        if (duplex !== 'full' && duplex !== 'half' && duplex !== 'auto') {
          throw new BadRequestException('duplex must be full, half or auto.');
        }
        return { kind: 'duplex', value: duplex };
      }
      case 'poe': {
        const poe = String(value ?? '').trim();
        if (poe !== 'enable' && poe !== 'disable') throw new BadRequestException('poe must be enable or disable.');
        return { kind: 'poe', value: poe };
      }
      default:
        throw new BadRequestException('Unsupported action: ' + action + '.');
    }
  }

  /**
   * Step one of a change: validate against the detected adapter, build the exact
   * commands, and store the preview. Nothing is sent to the device.
   */
  previewOperation(
    deviceId: string,
    input: Input,
    /**
     * A terminal to run the change over, instead of opening one.
     *
     * A change previewed from the read pop-up belongs to that session: the operator is looking at a
     * screen that is already logged in and privileged, and the change has to happen there rather
     * than over a second connection nobody can see.
     */
    overTerminal?: { channel: SshShellChannel; note?: (line: string) => void; lockInput?: () => () => void },
  ): OperationPreview {
    this.requireSwitch(deviceId);
    const action = String(input.action ?? '');
    const required = ACTION_CAPABILITY[action];
    if (!required) throw new BadRequestException('Unsupported action: ' + action + '.');

    const capability = this.capabilityRow(deviceId);
    if (!capability) {
      throw new BadRequestException('Detect this device first: capabilities are unknown, so no command can be offered.');
    }
    const detected = JSON.parse(capability.capabilities_json) as Record<string, boolean>;
    if (!detected[required]) {
      throw new BadRequestException(`The ${capability.adapter} adapter does not support "${action}" on this device.`);
    }
    if (action === 'restart' && !detected.portEnable) {
      throw new BadRequestException(`The ${capability.adapter} adapter cannot re-enable this port after a restart.`);
    }

    const adapter = adapterFor(capability.adapter);
    if (
      !adapter.buildPortCommands ||
      !adapter.capabilities.has(required) ||
      (action === 'restart' && !adapter.capabilities.has('portEnable'))
    ) {
      throw new BadRequestException('This adapter cannot build that command.');
    }

    const rawInterfaces = Array.isArray(input.interfaces) ? input.interfaces : [];
    if (!rawInterfaces.length) throw new BadRequestException('Select at least one interface.');
    if (rawInterfaces.length > 96) throw new BadRequestException('At most 96 interfaces can be changed at once.');
    const interfaces = [...new Set(rawInterfaces.map((name) => this.validateInterfaceName(deviceId, String(name))))];

    const setting = this.buildSetting(action, input.value);
    const blocked: string[] = [];
    const warnings: string[] = [];
    const commands: string[] = [];
    const previous: Record<string, string> = {};
    if (setting.kind === 'restart') {
      warnings.push('Restart disables each selected port, waits 5 seconds, then enables it again.');
    }

    for (const name of interfaces) {
      const row = this.db.connection
        .prepare('SELECT * FROM switch_interfaces WHERE device_id = ? AND interface_name = ?')
        .get(deviceId, name) as InterfaceRow;
      previous[name] = this.describeValue(row, action);
      if (action === 'poe' && row.poe_supported !== 1) {
        blocked.push(`${name} does not report Power over Ethernet.`);
        continue;
      }
      if (action === 'enable' && row.admin_status === 'up' && row.oper_status === 'up') {
        warnings.push(`${name} is already enabled; the command will be sent anyway.`);
      }
      if (action === 'disable' && row.admin_status === 'down') {
        warnings.push(`${name} is already disabled.`);
      }
      let built: string[];
      if (setting.kind === 'restart') {
        const disable = adapter.buildPortCommands(name, { kind: 'disable' });
        const enable = adapter.buildPortCommands(name, { kind: 'enable' });
        built = [...disable, ...enable];
        if (!disable.length || !enable.length) {
          blocked.push(`No complete restart command template exists for ${name} on ${adapter.label}.`);
        }
      } else {
        built = adapter.buildPortCommands(name, setting);
        if (!built.length) blocked.push(`No command template exists for ${action} on ${adapter.label}.`);
      }
      commands.push(...built);
    }

    /*
     * Privileged mode is the first thing the change needs, and it is the one
     * requirement the operator can still fix before anything is sent. Saying so in
     * the preview is cheaper than a change that fails with `% Invalid input` on
     * every command.
     */
    const storedCredentials = this.credentialRow(deviceId);
    if (storedCredentials && !(storedCredentials as { enable_ciphertext?: string }).enable_ciphertext) {
      /*
       * A warning, not a block: a device that lands directly in privileged mode
       * needs no secret, and refusing the change would be wrong. The runtime check
       * still refuses to send anything if the prompt says otherwise, and names the
       * missing secret then.
       */
      warnings.push(
        'No enable secret is stored. If this switch asks for one, the change cannot enter privileged mode; add the secret in Settings.',
      );
    }

    const operationId = randomUUID();
    const previewId = randomUUID();
    const expiresAtMs = Date.now() + PREVIEW_TTL_MS;
    const entry: PreviewEntry = {
      previewId,
      operationId,
      deviceId,
      action,
      adapter: adapter.id,
      interfaces,
      commands,
      previous,
      warnings,
      blocked,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresAtMs,
      setting,
      ...(overTerminal ? { overTerminal: overTerminal.channel, note: overTerminal.note, lockInput: overTerminal.lockInput } : {}),
    };
    this.previews.set(previewId, entry);
    // Drop anything already expired so the map cannot grow without bound.
    for (const [key, value] of this.previews) if (value.expiresAtMs < Date.now()) this.previews.delete(key);
    return entry;
  }

  private describeValue(row: InterfaceRow, action: string): string {
    switch (action) {
      case 'enable':
      case 'disable':
      case 'restart':
        return row.admin_status;
      case 'description':
        return row.description;
      case 'vlan':
        return row.vlan_id === null ? '' : String(row.vlan_id);
      case 'speed':
        return row.speed_mbps === null ? '' : String(row.speed_mbps);
      case 'duplex':
        return row.duplex;
      case 'poe':
        return row.poe_enabled === 1 ? 'enabled' : 'disabled';
      default:
        return '';
    }
  }

  /**
   * Open whichever transport this credential is stored for.
   *
   * Both change paths (ports and VLANs) used to build an SSH session inline, so
   * adding telnet meant finding every copy. There is one copy now: the protocol is
   * read from the row and the session comes back as the same object either way.
   */
  private async openStoredSession(
    deviceId: string,
    credentials: {
      ssh_port: number; username: string; protocol?: string;
      password_ciphertext: string; password_iv: string; password_tag: string;
      host_key_base64: string; host_key_algorithm: string;
    },
    allowFirstUse: boolean,
  ): Promise<CliSession> {
    const device = this.requireSwitch(deviceId);
    return (
      await openTransport(
        {
          host: device.management_ip,
          port: credentials.ssh_port,
          username: credentials.username,
          password: openSecret({
            ciphertext: credentials.password_ciphertext,
            iv: credentials.password_iv,
            tag: credentials.password_tag,
          }),
          protocol: normaliseProtocol(credentials.protocol),
          hostKey: credentials.host_key_base64
            ? { algorithm: credentials.host_key_algorithm, base64: credentials.host_key_base64 }
            : null,
          enableSecret: enableSecretOf(credentials),
        },
        { allowFirstUse },
      )
    ).session;
  }

  async executePreview(previewId: string, actorId: string, clientIp: string) {
    const entry = this.previews.get(previewId);
    if (!entry) {
      throw new BadRequestException('This preview has expired or was already used. Preview the change again.');
    }
    if (entry.expiresAtMs < Date.now()) {
      this.previews.delete(previewId);
      throw new BadRequestException('This preview has expired. Preview the change again.');
    }
    if (entry.blocked.length) {
      throw new BadRequestException('The preview reported blocking problems: ' + entry.blocked.join(' '));
    }
    // A preview is single use: the exact commands approved by the operator are
    // the ones that run, and they can only run once.
    this.previews.delete(previewId);

    const device = this.requireSwitch(entry.deviceId);
    const credentials = this.credentialRow(entry.deviceId);
    if (!credentials) throw new BadRequestException('Register SSH credentials for this switch first.');

    const details: OperationDetail[] = [];
    let configBackupId = '';
    const startedAt = new Date().toISOString();

    const run = async () => {
      /**
       * Run the change through a session that is already open, when the caller has one.
       *
       * Reported requirement: a change on a port has to happen in the mini terminal, so the login
       * (telnet: username and password from the settings), `en` and the enable password are the
       * lines the operator sees there, and the commands that follow are visible on the same screen.
       *
       * The terminal's own channel is already logged in and privileged — the operator or the read
       * pop-up got it there — so borrowing it means the change runs on the session that is on
       * screen instead of opening a second, invisible one. The change still enters configuration
       * mode through the adapter's own lines; it simply does not re-run the login.
       */
      const borrowed = entry.overTerminal;

      // The same transport decision the probe made. A device without an exec
      // channel must be changeable too, so an operation never talks to the raw
      // session and always goes through the runner.
      const storedMode = String((credentials as { exec_mode?: string }).exec_mode ?? 'auto');
      /**
       * A borrowed channel comes back as the same runner shape the rest of this method expects.
       *
       * Its prompt is checked live — the session may already say `Switch#` because the operator
       * or the read pop-up performed `enable`; otherwise the stored secret is used to enter it.
       * Scrollback is not treated as proof of privilege because it can be stale.
       */
      const rawSession = borrowed
        ? null
        : await this.openStoredSession(entry.deviceId, credentials, !credentials.host_key_base64);
      const ciscoSshPrivilege15 =
        normaliseProtocol(credentials.protocol) === 'ssh' &&
        entry.adapter === 'cisco_iosxe';
      const runner: DeviceRunner = borrowed
        ? await (async () => {
            /**
             * The borrowed screen may be sitting at `>` — nobody typed `en` yet. Reported: a
             * port change refused every time until `en` and the enable password were typed by
             * hand first. The change checks the live prompt and enters privileged mode *itself*,
             * with the stored secret. At `#`, the check simply confirms the existing privilege.
             */
            const secret = enableSecretOf(credentials);
            /**
             * A Cisco `#` prompt is not proof of privilege 15: this account may be at level 8
             * while configuration commands still require level 15. Query the numeric level and,
             * when necessary, explicitly run `enable` from `#` and verify the resulting level.
             */
            const prompt = promptFromScreen(borrowed.recent());
            const ciscoAdapter = entry.adapter === 'cisco_iosxe';
            const verifyCiscoSshPrivilege = ciscoAdapter && normaliseProtocol(credentials.protocol) === 'ssh';
            const entered = entry.adapter === 'cisco_iosxe' || verifyCiscoSshPrivilege
              ? await ensureCiscoPrivilege15(borrowed, secret, prompt, 12_000)
              : await enterEnableMode(borrowed, secret, /#\s*$/, 12_000);
            const enableOutput = redactSecret(entered.output, secret);
            const privileged = entered.entered;
            return {
              mode: 'shell' as const,
              privileged,
              enableOutput,
              verification: 'prompt' as const,
              exec: async (command: string, timeoutMs?: number) => {
                entry.note?.(command);
                const commandPrompt = entry.adapter === 'cisco_iosxe'
                  ? /(?:^|\r?\n)[^\r\n]{0,80}[#>]\s*$/
                  : prompt;
                const result = await runInShell(borrowed, command, commandPrompt, timeoutMs ?? PROBE_TIMEOUT_MS);
                return { ...result, output: restAfterEcho(stripCommandEcho(result.output, command), command) };
              },
              // The session belongs to the terminal; closing it here would close the operator's screen.
              close: () => undefined,
            };
          })()
        : await openDeviceRunner(
        rawSession as CliSession,
        ciscoSshPrivilege15
          ? 'shell'
          : storedMode === 'exec' || storedMode === 'shell' ? storedMode : 'auto',
        undefined,
        {
          enableSecret: enableSecretOf(credentials),
          requireCiscoPrivilege15: ciscoSshPrivilege15,
        },
      );
      /**
       * Refuse up front rather than sending configuration to a session that is not
       * privileged: that failure looks like a broken command template, and it has
       * cost the operator weeks before.
       */
      if (!runner.privileged) {
        const said = runner.enableOutput.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
        // The session is closed before the error leaves: a leaked SSH client keeps
        // the process alive and turns a clear failure into a test that never ends.
        runner.close();
        throw new BadRequestException(
          'The connection to this switch could not reach privileged mode, so no change was sent. ' +
            (said ? `The switch answered "${said.slice(-120)}". ` : '') +
            'Set the enable secret in the connection settings, then try the change again.',
        );
      }
      const session = {
        exec: async (command: string, timeoutMs?: number) => {
          const result = await runner.exec(command, timeoutMs);
          /**
           * A borrowed channel does not repeat the echo.
           *
           * `runner.exec` already cut the echo for a screen it read the prompt from; stripping
           * again would eat a line of the answer. Only a shell runner opened here needs it.
           */
          return runner.mode === 'shell' && command && !borrowed
            ? { ...result, output: stripCommandEcho(result.output, command) }
            : result;
        },
        // A borrowed channel belongs to the terminal, which has no host key of its own to report.
        hostKey: borrowed ? null : ((rawSession as { hostKey?: SshSession['hostKey'] }).hostKey ?? null),
      };

      try {
        const adapter = adapterFor(entry.adapter);
        for (const command of adapter.prepareCommands) {
          /** No note here: the runner below announces the line itself — one print, not two. */
          await session.exec(command, 8_000).catch(() => ({ output: '', exitCode: null }));
        }

        // Skip optional interactive `show running-config` before changes; TACACS may
        // deny it. Preserve the non-interactive transfer backup when the device offers it.
        configBackupId = await this.recordByTransfer(entry.deviceId, actorId, credentials);

        for (const interfaceName of entry.interfaces) {
          const setting = entry.setting;
          const restartDisableCommands = setting.kind === 'restart' && adapter.buildPortCommands
            ? adapter.buildPortCommands(interfaceName, { kind: 'disable' })
            : [];
          const commandsForPort = !adapter.buildPortCommands
            ? []
            : setting.kind === 'restart'
              ? [...restartDisableCommands, ...adapter.buildPortCommands(interfaceName, { kind: 'enable' })]
              : adapter.buildPortCommands(interfaceName, setting);
          const restartDelayAt = setting.kind === 'restart' ? restartDisableCommands.length : -1;
          if (!commandsForPort.length) {
            details.push({ interfaceName, status: 'skipped', message: 'No command template for this action.', output: '', verified: '' });
            continue;
          }
          const transcript: string[] = [];
          let rejected = '';
          /**
           * Some vendors accept a whole configuration block on the terminal shell. Cisco runs
           * line by line because its prompt changes at each config level and a refused command
           * must stop before later lines (especially `exit`) are sent. Exec channels always run
           * one command per call.
           */
          // IOS prompts change at each config level; run those lines one at a time so each
          // prompt is matched and a rejected command stops the sequence before any `exit`.
          const ciscoIos = entry.adapter === 'cisco_iosxe';
          const shellBlock =
            borrowed && runner.mode === 'shell' && commandsForPort.length > 1 && !ciscoIos && setting.kind !== 'restart';
          try {
            if (shellBlock && borrowed) {
              for (const command of commandsForPort) entry.note?.(command);
              const { output } = await runConfigLines(
                borrowed,
                commandsForPort,
                promptFromScreen(borrowed.recent()),
                20_000,
              );
              transcript.push(output);
              const failing = output
                .split(/\r?\n/)
                .map((line) => line.trim())
                .find((line) => line && commandFailed(line, adapter));
              if (failing) rejected = failing || 'The device rejected the command.';
            } else {
              for (let commandIndex = 0; commandIndex < commandsForPort.length; commandIndex += 1) {
                if (commandIndex === restartDelayAt) {
                  const waiting = '[Waiting 5 seconds before re-enabling ' + interfaceName + ']';
                  entry.note?.(waiting);
                  transcript.push(waiting);
                  await new Promise((resolve) => setTimeout(resolve, 5_000));
                }
                const command = commandsForPort[commandIndex];
                const { output } = await session.exec(command, 20_000);
                transcript.push(output);
                if (commandFailed(output, adapter)) {
                  rejected = output.trim() || 'The device rejected the command.';
                  break;
                }
              }
            }
          } catch (error) {
            rejected = error instanceof Error ? error.message : 'The command failed.';
          }

          // Step four: read the device again and compare, rather than trusting the
          // command's own output.
          let verified = '';
          let success = !rejected;
          try {
            const verifyCommand = adapter.verifyCommand ? adapter.verifyCommand(interfaceName) : '';
            if (verifyCommand) {
              const { output } = await session.exec(verifyCommand, PROBE_TIMEOUT_MS);
              const parsed = adapter.parseInterfaces ? adapter.parseInterfaces(output) : [];
              const row = parsed.find((candidate) => candidate.name === interfaceName);
              if (row) {
                this.applyInterface(entry.deviceId, row);
                verified = this.describeValue(this.interfaceRow(entry.deviceId, interfaceName), entry.action);
                if (!this.matches(entry.action, verified, setting)) {
                  success = false;
                  rejected = rejected || `The device still reports "${verified || 'no value'}" for this port.`;
                }
              } else {
                verified = 'the interface was not present in the verification output';
              }
            }
          } catch (error) {
            verified = error instanceof Error ? error.message : 'verification failed';
          }

          details.push({
            interfaceName,
            status: success ? 'succeeded' : 'failed',
            message: success
              ? 'Verified on the device.'
              : authorizationRefusal(`${transcript.join('\n')}\n${rejected}`) ?? rejected,
            output: transcript.join('\n').trim().slice(0, 4000),
            verified,
          });
        }
      } finally {
        runner.close();
      }
    };

    let throwable: unknown = null;
    let releaseInput: (() => void) | undefined;
    try {
      // The lock spans queue wait, configuration commands and read-back verification.
      releaseInput = entry.overTerminal ? entry.lockInput?.() : undefined;
      await this.serialize(entry.deviceId, run);
    } catch (error) {
      throwable = error;
      details.push({
        interfaceName: entry.interfaces.join(', '),
        status: 'failed',
        message: error instanceof Error ? error.message : 'The operation failed.',
        output: '',
        verified: '',
      });
    } finally {
      releaseInput?.();
    }

    const failed = details.filter((detail) => detail.status === 'failed').length;
    const skipped = details.filter((detail) => detail.status === 'skipped').length;
    const result = failed === 0 && skipped === 0 ? 'succeeded' : failed === details.length ? 'failed' : 'partial';

    this.db.connection
      .prepare(
        `INSERT INTO switch_operations
           (id, device_id, actor_user_id, action, interfaces_json, previous_value, new_value, commands_json, result, message, details_json, created_at, finished_at)
         VALUES (@id,@deviceId,@actorId,@action,@interfaces,@previous,@newValue,@commands,@result,@message,@details,@startedAt, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`,
      )
      .run({
        id: entry.operationId,
        deviceId: entry.deviceId,
        actorId: actorId || null,
        action: entry.action,
        interfaces: JSON.stringify(entry.interfaces),
        previous: Object.entries(entry.previous).map(([name, value]) => `${name}=${value}`).join('; ').slice(0, 2000),
        newValue: this.describeEntryValue(entry.setting, details).slice(0, 2000),
        commands: JSON.stringify(entry.commands),
        result,
        message: throwable instanceof Error ? throwable.message : failed ? `${failed} interface(s) failed verification.` : '',
        details: JSON.stringify(details),
        startedAt,
      });

    this.audit(actorId, 'switch.operation', entry.deviceId, {
      action: entry.action,
      interfaces: entry.interfaces,
      result,
      clientIp,
    });

    return {
      operationId: entry.operationId,
      deviceId: entry.deviceId,
      action: entry.action,
      result,
      details,
      configBackupId,
      finishedAt: new Date().toISOString(),
    };
  }

  /** What the change aimed for, recorded next to what the device then reported. */
  private describeEntryValue(setting: PortSetting, details: OperationDetail[]): string {
    const target =
      setting.kind === 'enable' || setting.kind === 'restart' ? 'enabled'
      : setting.kind === 'disable' ? 'disabled'
      : String(setting.value);
    return `target=${target}; ` + details.map((detail) => `${detail.interfaceName}=${detail.verified}`).join('; ');
  }

  private matches(action: string, verified: string, setting: PortSetting): boolean {
    switch (setting.kind) {
      case 'enable':
      case 'restart':
        return verified === 'up';
      case 'disable':
        return verified === 'down';
      case 'description':
        return verified === setting.value;
      case 'vlan':
        return verified === String(setting.value);
      case 'speed':
        return verified === setting.value;
      case 'duplex':
        return verified === setting.value;
      case 'poe':
        return verified === (setting.value === 'enable' ? 'enabled' : 'disabled');
      default:
        return false;
    }
  }

  /** Run at most one configuration session per device at a time. */
  private serialize<T>(deviceId: string, run: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(deviceId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(run);
    this.locks.set(deviceId, next.catch(() => undefined));
    return next;
  }

  private interfaceRow(deviceId: string, interfaceName: string): InterfaceRow {
    return this.db.connection
      .prepare('SELECT * FROM switch_interfaces WHERE device_id = ? AND interface_name = ?')
      .get(deviceId, interfaceName) as InterfaceRow;
  }

  private applyInterface(deviceId: string, parsed: ParsedInterface): void {
    this.db.connection
      .prepare(
        `UPDATE switch_interfaces SET admin_status=?, oper_status=?, description=?, vlan_id=?, speed_mbps=?, duplex=?,
           err_disabled=?, err_disabled_reason=?, last_status_change=?, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE device_id=? AND interface_name=?`,
      )
      .run(
        parsed.adminStatus,
        parsed.operStatus,
        parsed.description.slice(0, 240),
        parsed.vlanId,
        parsed.speedMbps,
        parsed.duplex,
        parsed.errDisabled ? 1 : 0,
        parsed.errDisabledReason ?? '',
        parsed.lastStatusChange.slice(0, 64),
        deviceId,
        parsed.name,
      );
  }

  private storeBackup(deviceId: string, actorId: string, trigger: 'manual' | 'pre_change', content: string): string {
    const id = randomUUID();
    this.db.connection
      .prepare('INSERT INTO config_backups (id, device_id, actor_user_id, trigger, content, bytes) VALUES (?,?,?,?,?,?)')
      .run(id, deviceId, actorId || null, trigger, content, Buffer.byteLength(content, 'utf8'));
    const directory = this.backupDirectory();
    mkdirSync(directory, { recursive: true });
    // The copy on disk is what an operator restores from; the row stays the index.
    writeFileSync(join(directory, `${deviceId}-${id}.txt`), content, { encoding: 'utf8', mode: 0o600 });
    this.db.connection.prepare('UPDATE config_backups SET content = ? WHERE id = ?').run('', id);
    return id;
  }

  /**
   * Record the configuration over SFTP. Optional by design: many switches do not
   * run an SFTP subsystem, so a failure here is recorded and the operation
   * continues, rather than blocking a change the operator already confirmed.
   */
  private async recordByTransfer(
    deviceId: string,
    actorId: string,
    credentials: CredentialRow,
  ): Promise<string> {
    const remotePath = process.env.HYPERFAMILY_CONFIG_REMOTE_PATH;
    if (!remotePath) return '';
    try {
      const result = await recordRemoteConfig({
        host: this.requireSwitch(deviceId).management_ip,
        port: credentials.ssh_port,
        username: credentials.username,
        password: openSecret({
          ciphertext: credentials.password_ciphertext,
          iv: credentials.password_iv,
          tag: credentials.password_tag,
        }),
        hostKey: credentials.host_key_base64
          ? { algorithm: credentials.host_key_algorithm, base64: credentials.host_key_base64 }
          : null,
        allowFirstUse: !credentials.host_key_base64,
        remotePath,
      });
      if (!result.content.trim()) return '';
      this.audit(actorId, 'switch.config.recorded', deviceId, { path: remotePath, bytes: result.content.length });
      return this.storeBackup(deviceId, actorId, 'pre_change', result.content);
    } catch (error) {
      const reason = error instanceof TransferUnsupported
        ? 'this device does not offer the file transfer used to record its configuration'
        : error instanceof Error
          ? error.message
          : 'the transfer failed';
      this.audit(actorId, 'switch.config.record_failed', deviceId, { reason });
      this.logger.warn(`Configuration transfer for ${deviceId} did not complete: ${reason}`);
      return '';
    }
  }

  private backupDirectory(): string {
    const base = process.env.PROGRAMDATA
      ? join(process.env.PROGRAMDATA, 'HyperFamily', 'Infrastructure')
      : join(homedir(), '.hyperfamily', 'infrastructure');
    return join(process.env.HYPERFAMILY_CONFIG_BACKUP_DIR ?? base, 'config-backups');
  }

  /* -------------------------------------------------------------- activity */

  listOperations(deviceId: string | undefined, limit = 100) {
    const bounded = Math.min(Math.max(limit, 1), 500);
    const rows = deviceId
      ? (uuid(deviceId),
        this.db.connection
          .prepare(
            `SELECT o.*, d.name AS device_name FROM switch_operations o JOIN devices d ON d.id = o.device_id
              WHERE o.device_id = ? ORDER BY o.created_at DESC LIMIT ?`,
          )
          .all(deviceId, bounded))
      : this.db.connection
          .prepare(
            `SELECT o.*, d.name AS device_name FROM switch_operations o JOIN devices d ON d.id = o.device_id
              ORDER BY o.created_at DESC LIMIT ?`,
          )
          .all(bounded);
    return (rows as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      deviceId: row.device_id as string,
      deviceName: (row.device_name as string) ?? '',
      action: row.action as string,
      interfaces: JSON.parse((row.interfaces_json as string) ?? '[]') as string[],
      previousValue: row.previous_value as string,
      newValue: row.new_value as string,
      commands: JSON.parse((row.commands_json as string) ?? '[]') as string[],
      result: row.result as string,
      message: row.message as string,
      details: JSON.parse((row.details_json as string) ?? '[]') as OperationDetail[],
      createdAt: row.created_at as string,
      finishedAt: row.finished_at as string,
    }));
  }

  listBackups(deviceId: string) {
    this.requireSwitch(deviceId);
    return (
      this.db.connection
        .prepare('SELECT id, trigger, bytes, created_at FROM config_backups WHERE device_id = ? ORDER BY created_at DESC')
        .all(deviceId) as { id: string; trigger: string; bytes: number; created_at: string }[]
    ).map((row) => ({ id: row.id, trigger: row.trigger, bytes: row.bytes, createdAt: row.created_at }));
  }

  readBackup(deviceId: string, backupId: string): string {
    this.requireSwitch(deviceId);
    const row = this.db.connection
      .prepare('SELECT id FROM config_backups WHERE id = ? AND device_id = ?')
      .get(uuid(backupId), deviceId) as { id: string } | undefined;
    if (!row) throw new NotFoundException('Backup not found.');
    const file = join(this.backupDirectory(), `${deviceId}-${backupId}.txt`);
    if (!existsSync(file)) throw new NotFoundException('The backup file is no longer on disk.');
    return readFileSync(file, 'utf8');
  }

  /* ------------------------------------------------------- custom commands */

  /**
   * Send one operator-typed command. Read-only commands run immediately; a
   * command that looks like a configuration change requires the same explicit
   * confirmation as a structured operation.
   */
  async runCommand(deviceId: string, command: string, actorId: string, confirmed: boolean) {
    this.requireSwitch(deviceId);
    const text = String(command ?? '').trim();
    if (!text) throw new BadRequestException('A command is required.');
    if (text.length > 400) throw new BadRequestException('A command is limited to 400 characters.');
    if (/[\r\n]/.test(text)) throw new BadRequestException('Send one command at a time.');
    const mutating = /^(configure|conf t|no |shutdown|interface |vlan |enable|disable|set |\/interface .* (set|enable|disable)|undo |write |copy |erase |delete |reload|reboot)/i.test(text);
    if (mutating && !confirmed) {
      throw new ConflictException('This command changes configuration. Confirm it explicitly before it is sent.');
    }
    // An empty answer is a failed command, not an empty result: on a switch that
    // refuses the session, or on an exec channel that runs nothing, silence is the
    // only thing that comes back and it must not be stored as success.
    const { value: result } = await this.withSession(deviceId, this.firstUsePending(deviceId), async (session, adapter) => {
        const { output } = await session.exec(text, 20_000);
        return { output, rejected: commandFailed(output, adapter) || !output.trim(), adapter: adapter.id };
      },
    );
    this.db.connection
      .prepare(
        `INSERT INTO switch_operations (id, device_id, actor_user_id, action, interfaces_json, commands_json, result, message, finished_at)
         VALUES (?,?,?,?,?,?,?,?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`,
      )
      .run(
        randomUUID(), deviceId, actorId || null, mutating ? 'raw.mutating' : 'raw.readonly',
        '[]', JSON.stringify([text]), result.rejected ? 'failed' : 'succeeded', result.output.slice(0, 2000),
      );
    this.audit(actorId, 'switch.command', deviceId, { mutating, adapter: result.adapter });
    return { output: result.output.slice(0, 20000), rejected: result.rejected, mutating, adapter: result.adapter };
  }

  /* --------------------------------------------------------- command library */

  commandLibrary(vendor?: string) {
    // Older clients may still send cisco_ios or auto. Both resolve to the one
    // supported production command set; legacy vendor commands never surface.
    const selectedVendor = normaliseVendor(vendor ?? SWITCH_VENDOR_ID);
    const rows = this.db.connection
      .prepare(
        `SELECT * FROM command_library WHERE source = 'builtin' OR vendor = ?
          ORDER BY vendor, category, title`,
      )
      .all(selectedVendor) as {
      id: string; vendor: string; category: string; title: string; command: string;
      description: string; mutating: number; source: string;
    }[];
    const byCategory = new Map<string, { id: string; title: string; command: string; description: string; mutating: boolean; vendor: string; source: string }[]>();
    for (const row of rows) {
      if (row.vendor !== selectedVendor) continue;
      const list = byCategory.get(row.category) ?? [];
      list.push({
        id: row.id,
        title: row.title,
        command: row.command,
        description: row.description,
        mutating: row.mutating === 1,
        vendor: row.vendor,
        source: row.source,
      });
      byCategory.set(row.category, list);
    }
    return [...byCategory.entries()].map(([category, commands]) => ({ category, commands }));
  }

  private snippetTargets(input: Input, applyToAll: boolean): string[] {
    const raw = input.deviceIds;
    if (raw !== undefined && !Array.isArray(raw)) throw new BadRequestException('Snippet deviceIds must be an array.');
    const ids = [...new Set((Array.isArray(raw) ? raw : []).map((id) => {
      if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('A snippet contains an invalid switch id.');
      return id;
    }))];
    if (ids.length > 500) throw new BadRequestException('A snippet can be assigned to at most 500 switches.');
    if (!applyToAll && ids.length === 0) throw new BadRequestException('Choose at least one switch or enable all switches.');
    if (ids.length) {
      const rows = this.db.connection.prepare(
        `SELECT id FROM devices WHERE device_type='switch' AND id IN (${ids.map(() => '?').join(',')})`
      ).all(...ids) as {id:string}[];
      if (rows.length !== ids.length) throw new BadRequestException('Snippets can only be assigned to registered switches.');
    }
    return ids;
  }

  snippets() {
    const rows = this.db.connection.prepare('SELECT * FROM command_snippets ORDER BY name COLLATE NOCASE').all() as {
      id:string; name:string; vendor:string; commands:string; description:string; created_at:string; apply_to_all?:number;
    }[];
    const ids = rows.map(row=>row.id);
    const bySnippet = new Map<string,string[]>();
    if (ids.length) {
      const assignments = this.db.connection.prepare(
        `SELECT snippet_id,device_id FROM command_snippet_devices WHERE snippet_id IN (${ids.map(()=>'?').join(',')}) ORDER BY device_id`
      ).all(...ids) as {snippet_id:string;device_id:string}[];
      for (const assignment of assignments) {
        const list=bySnippet.get(assignment.snippet_id)??[];
        list.push(assignment.device_id);
        bySnippet.set(assignment.snippet_id,list);
      }
    }
    return rows.map(row=>({
      id:row.id,name:row.name,vendor:row.vendor,commands:row.commands,description:row.description,
      createdAt:row.created_at,applyToAll:row.apply_to_all!==0,deviceIds:bySnippet.get(row.id)??[],
    }));
  }

  createSnippet(input: Input, actorId: string) {
    const name = String(input.name ?? '').trim();
    const commands = String(input.commands ?? '').trim();
    if (!name) throw new BadRequestException('A snippet name is required.');
    if (!commands) throw new BadRequestException('A snippet needs at least one command.');
    if (name.length > 80) throw new BadRequestException('A snippet name is limited to 80 characters.');
    if (commands.length > 4000) throw new BadRequestException('A snippet is limited to 4000 characters.');
    const vendor = normaliseVendor(input.vendor);
    const applyToAll = input.applyToAll !== false;
    const deviceIds = this.snippetTargets(input, applyToAll);
    const id = randomUUID();
    this.db.connection.transaction(() => {
      this.db.connection.prepare(
        'INSERT INTO command_snippets (id,name,vendor,commands,description,created_by,apply_to_all) VALUES (?,?,?,?,?,?,?)'
      ).run(id,name,vendor,commands,String(input.description??'').slice(0,400),actorId||null,applyToAll?1:0);
      const insert = this.db.connection.prepare('INSERT INTO command_snippet_devices(snippet_id,device_id) VALUES(?,?)');
      for (const deviceId of deviceIds) insert.run(id,deviceId);
    })();
    this.audit(actorId,'snippet.created',id,{applyToAll,deviceCount:deviceIds.length});
    return this.snippets().find(snippet=>snippet.id===id);
  }

  /**
   * Change a snippet that already exists.
   *
   * Reported requirement: a saved snippet is shown by name and can be edited as well as removed. The
   * same validation as `createSnippet` — a name, at least one command, the length limits — so an edit
   * cannot put the list into a state a create would have refused.
   */
  updateSnippet(id: string, input: Input, actorId: string) {
    const existing = this.db.connection.prepare('SELECT id,apply_to_all FROM command_snippets WHERE id = ?').get(uuid(id)) as
      | { id: string; apply_to_all:number }
      | undefined;
    if (!existing) throw new NotFoundException('Snippet not found.');
    const name = String(input.name ?? '').trim();
    const commands = String(input.commands ?? '').trim();
    if (!name) throw new BadRequestException('A snippet name is required.');
    if (!commands) throw new BadRequestException('A snippet needs at least one command.');
    if (name.length > 80) throw new BadRequestException('A snippet name is limited to 80 characters.');
    if (commands.length > 4000) throw new BadRequestException('A snippet is limited to 4000 characters.');
    const vendor = normaliseVendor(input.vendor);
    const applyToAll = input.applyToAll === undefined ? existing.apply_to_all === 1 : input.applyToAll === true;
    const deviceIds = input.deviceIds === undefined
      ? (this.db.connection.prepare('SELECT device_id FROM command_snippet_devices WHERE snippet_id=?').all(uuid(id)) as {device_id:string}[]).map(row=>row.device_id)
      : this.snippetTargets(input,applyToAll);
    if (!applyToAll && deviceIds.length === 0) throw new BadRequestException('Choose at least one switch or enable all switches.');
    if (applyToAll) {
      // Retain explicit targets as optional future overrides; all-switch snippets
      // simply ignore them until the operator changes the assignment mode.
    } else {
      this.snippetTargets({deviceIds},false);
    }
    this.db.connection.transaction(() => {
      this.db.connection.prepare('UPDATE command_snippets SET name=?,vendor=?,commands=?,description=?,apply_to_all=? WHERE id=?')
        .run(name,vendor,commands,String(input.description??'').slice(0,400),applyToAll?1:0,uuid(id));
      if (input.deviceIds !== undefined) {
        this.db.connection.prepare('DELETE FROM command_snippet_devices WHERE snippet_id=?').run(uuid(id));
        const insert=this.db.connection.prepare('INSERT INTO command_snippet_devices(snippet_id,device_id) VALUES(?,?)');
        for(const deviceId of deviceIds) insert.run(uuid(id),deviceId);
      }
    })();
    this.audit(actorId,'snippet.updated',id,{applyToAll,deviceCount:deviceIds.length});
    return this.snippets().find(snippet=>snippet.id===id);
  }

  deleteSnippet(id: string, actorId: string) {
    const result = this.db.connection.prepare('DELETE FROM command_snippets WHERE id = ?').run(uuid(id));
    if (result.changes === 0) throw new NotFoundException('Snippet not found.');
    this.audit(actorId, 'snippet.deleted', id);
    return { success: true };
  }

  /** Completes a partially typed command from the shipped library only. */
  complete(vendor: string, prefix: string) {
    const text = String(prefix ?? '').trimStart().toLowerCase();
    if (!text) return [];
    return this.commandLibrary(vendor)
      .flatMap((group) => group.commands)
      .filter((command) => command.command.toLowerCase().startsWith(text))
      .slice(0, 12)
      .map((command) => ({ command: command.command, title: command.title }));
  }

  /* ----------------------------------------------------------------- audit */

  private audit(actorId: string, action: string, entityId: string, details: Record<string, unknown> = {}): void {
    this.db.connection
      .prepare('INSERT INTO audit_events (id, actor_user_id, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)')
      .run(randomUUID(), actorId || null, action, 'device', entityId, JSON.stringify(details));
  }
}
