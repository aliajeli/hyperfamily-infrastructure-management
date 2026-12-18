/**
 * Vendor adapters.
 *
 * A switch CLI is not an API: every vendor prints different text and accepts
 * different syntax, so nothing here is guessed at runtime. An adapter declares
 *   - how to identify the device from its own banner,
 *   - which capabilities it implements,
 *   - the exact commands for each capability,
 *   - how to parse the output of those commands.
 *
 * A capability that is not implemented is reported as `false` and the API
 * refuses the action: an unsupported command is never sent "to see what
 * happens". Adapters start read-only; a write capability is only enabled for a
 * syntax that is exercised by a test against captured output.
 */

export type Capability =
  | 'identify'
  | 'interfaces'
  | 'interfaceStatus'
  | 'vlans'
  | 'portEnable'
  | 'portDisable'
  | 'description'
  | 'speed'
  | 'duplex'
  | 'poe'
  | 'statistics'
  | 'macTable'
  | 'runningConfig';

export const ALL_CAPABILITIES: Capability[] = [
  'identify', 'interfaces', 'interfaceStatus', 'vlans', 'portEnable', 'portDisable',
  'description', 'speed', 'duplex', 'poe', 'statistics', 'macTable', 'runningConfig',
];

export type VendorId =
  | 'cisco_ios' | 'cisco_iosxe' | 'hp_comware' | 'hp_procurve' | 'aruba_os'
  | 'mikrotik_routeros' | 'generic';

export type ParsedInterface = {
  name: string;
  portIndex: number;
  description: string;
  adminStatus: 'up' | 'down' | 'unknown';
  operStatus: 'up' | 'down' | 'unknown';
  vlanId: number | null;
  speedMbps: number | null;
  duplex: '' | 'full' | 'half' | 'auto';
  poeSupported: boolean;
  poeEnabled: boolean;
  poePowerMw: number | null;
  lastStatusChange: string;
  switchportMode?: 'access' | 'trunk' | 'dynamic' | 'routed' | 'unknown';
  nativeVlanId?: number | null;
  allowedVlans?: string;
  voiceVlanId?: number | null;
  errDisabled?: boolean;
  errDisabledReason?: string;
};

export type ParsedVlan = { vlanId: number; name: string; status: 'active' | 'suspended' | 'unknown' };

/** One row of a switch's forwarding table. */
export type ParsedMacEntry = {
  /** Lowercase, colon-separated: aa:bb:cc:dd:ee:ff. */
  mac: string;
  vlanId: number | null;
  /** The interface name as the device prints it, so it matches the port rows. */
  interfaceName: string;
  entryType: 'static' | 'dynamic' | 'secure' | 'self' | 'other';
  /** When the device says the entry was first learned, when it says so at all. */
  firstSeenAt: string;
  /** When it was last seen, when the device says so at all. */
  lastSeenAt: string;
};

export type InterfaceStats = {
  rxBytes: number | null; txBytes: number | null;
  rxPackets: number | null; txPackets: number | null;
  rxErrors: number | null; txErrors: number | null;
  rxDiscards: number | null; txDiscards: number | null;
};

/** A VLAN change, as the operator asked for it. */
export type VlanChange =
  | { kind: 'create'; vlanId: number; name: string }
  | { kind: 'rename'; vlanId: number; name: string }
  | { kind: 'delete'; vlanId: number };

export type PortSetting =
  | { kind: 'enable' }
  | { kind: 'disable' }
  | { kind: 'restart' }
  | { kind: 'description'; value: string }
  | { kind: 'speed'; value: string }
  | { kind: 'duplex'; value: 'full' | 'half' | 'auto' }
  | { kind: 'vlan'; value: number }
  | { kind: 'poe'; value: 'enable' | 'disable' };

export type Adapter = {
  id: VendorId;
  label: string;
  /** Ordered probes; the first whose pattern matches identifies the device. */
  identifyPatterns: RegExp[];
  capabilities: Set<Capability>;
  /** Commands that put the CLI into a non-paging mode before any output is read. */
  prepareCommands: string[];
  /** How to leave configuration mode cleanly, whatever state the session is in. */
  exitConfigCommands: string[];
  commands: {
    identify: string;
    interfaces?: string;
    /** A second port command, tried only when `interfaces` yields no rows. */
    interfacesFallback?: string;
    vlans?: string;
    stats?: (interfaceName: string) => string;
    runningConfig?: string;
    /** The forwarding table, in the form the vendor prints it. */
    macTable?: string;
    /**
     * The switch's own IP-to-MAC table.
     *
     * A switch that routes knows which address belongs to which learned MAC, and that
     * is the only layer-3 fact it can supply about a port. Read in the same session as
     * the forwarding table, so the two are known to belong together.
     */
    arpTable?: string;
    /**
     * The cheapest read-only command a connection test can run to prove the device accepts
     * commands at all. Vendor-specific: `show clock` is not an IOS exec command on 12.2
     * (it answered `% Invalid input` on a working session), so the adapter names its own.
     */
    probeCommand?: string;
    /**
     * The same capability under the names other releases use.
     *
     * Reported on a 12.2 Catalyst: `show mac address-table` is not a command there (it
     * arrived in 12.2(25)SE), and on some distributions the same table is
     * `show mac-address-table`. A vendor adapter knows its product family, not the exact
     * release on the wire, so a command is tried in order and the first one the device
     * accepts is used — the alternative, guessing one name, is what produced an empty
     * forwarding table on a switch that has one.
     */
    macTableAlternatives?: string[];
    arpTableAlternatives?: string[];
    vlanAlternatives?: string[];
  };
  parseIdentify?: (output: string) => { model: string; version: string };
  parseInterfaces?: (output: string) => ParsedInterface[];
  parseInterfacesFallback?: (output: string) => ParsedInterface[];
  parseVlans?: (output: string) => ParsedVlan[];
  parseStats?: (output: string) => InterfaceStats;
  parseMacTable?: (output: string) => ParsedMacEntry[];
  parseArpTable?: (output: string) => { ip: string; mac: string }[];
  /** Commands that set `setting` on `interfaceName`, in a form the CLI accepts. */
  buildPortCommands?: (interfaceName: string, setting: PortSetting) => string[];
  /**
   * The commands that create, rename or remove a VLAN on this vendor.
   *
   * Reported need: the VLAN list was read-only, so a VLAN that was wrong had to be
   * fixed in a terminal. The commands are built in the adapter, so a vendor that
   * does it differently is a new function rather than a new branch in the service.
   */
  buildVlanCommands?: (change: VlanChange) => string[];
  /** A command whose output proves what the setting became. */
  verifyCommand?: (interfaceName: string) => string;
  /** Patterns that mean the CLI rejected a command, whatever the vendor. */
  errorPatterns: RegExp[];
};

const detectIndex = (name: string, fallback: number): number => {
  const digits = name.match(/(\d+)\s*$/);
  if (digits) return Number(digits[1]);
  const anyNumber = name.match(/(\d+)/);
  return anyNumber ? Number(anyNumber[1]) : fallback;
};

/** 'a-100' → 100, '1Gbps' → 1000, '10/100BaseTX' → 10, 'auto' → null. */
export function parseSpeedMbps(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const text = String(raw).trim();
  if (!text || /^auto$/i.test(text)) return null;
  const match = text.match(/(\d+)\s*([GMK])?(?:bps)?/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = (match[2] ?? '').toUpperCase();
  const multiplier = unit === 'G' ? 1000 : unit === 'K' ? 0.001 : 1;
  const mbps = Math.round(value * multiplier);
  return mbps > 0 ? mbps : null;
}

const emptyStats: InterfaceStats = {
  rxBytes: null, txBytes: null, rxPackets: null, txPackets: null,
  rxErrors: null, txErrors: null, rxDiscards: null, txDiscards: null,
};

/**
 * Parse a column-based CLI table.
 *
 * Vendors print these tables two ways: with a dashed separator under the header
 * (Comware, ProCurve) or without one (Cisco `show interfaces status`). Both are
 * accepted. Rows are then read by column position when the header can be mapped,
 * so a description that contains spaces does not move the status column.
 */
export function parseTable(output: string): { headers: string[]; rows: string[][] } {
  const lines = output.split(/\r?\n/).map((line) => line.replace(/\s+$/, ''));
  const separator = lines.findIndex((line) => /^-{2,}(\s+-{2,})+$/.test(line.trim()));
  let headerIndex: number;
  if (separator > 0) headerIndex = separator - 1;
  else headerIndex = lines.findIndex((line) => /^\s*(Port|Interface|VLAN|Vlan|Id|ID)\b/.test(line) && /\s{2,}/.test(line));
  if (headerIndex < 0) return { headers: [], rows: [] };

  const headerLine = lines[headerIndex];
  const spans: { name: string; start: number }[] = [];
  const columnPattern = /\S+(?: \S+)*?(?=\s{2,}|$)/g;
  let match: RegExpExecArray | null;
  while ((match = columnPattern.exec(headerLine)) !== null) {
    spans.push({ name: match[0].trim(), start: match.index });
  }
  const headers = spans.map((span) => span.name);

  const rows: string[][] = [];
  const firstRow = separator > 0 ? separator + 1 : headerIndex + 1;
  for (let index = firstRow; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) continue;
    if (/^[-#>]/.test(line.trim())) break;
    // Two or more spaces separate the cells in these tables. When that split
    // yields the same number of cells as the header, it is the more robust read:
    // a long description widens its own column instead of shifting the rest.
    const spaced = line.trim().split(/\s{2,}/);
    if (spaced.length === headers.length) {
      rows.push(spaced);
      continue;
    }
    const cells = spans.map((span, position) => {
      const from = span.start;
      const to = position + 1 < spans.length ? spans[position + 1].start : undefined;
      return (to === undefined ? line.slice(from) : line.slice(from, to)).trim();
    });
    rows.push(cells);
  }
  return { headers, rows };
}

/** Read a named column out of a parsed table, or null when the column is absent. */
export function column(headers: string[], row: string[], pattern: RegExp): string | null {
  const index = headers.findIndex((header) => pattern.test(header));
  if (index < 0 || index >= row.length) return null;
  const value = row[index]?.trim();
  return value ? value : null;
}

const statusOf = (value: string | null): 'up' | 'down' | 'unknown' => {
  if (!value) return 'unknown';
  const normalized = value.toLowerCase();
  // Vendors spell these differently and sometimes in combination:
  // Cisco `connected`, Comware `up`, RouterOS `R`, Aruba `Up`.
  if (/^(up|connected|active|forwarding|yes|on|r)$/.test(normalized)) return 'up';
  if (/^(down|notconnect|not-connect|disabled|inactive|blocking|err-disabled|off|no|-)$/.test(normalized)) return 'down';
  if (normalized.includes('admin') && normalized.includes('down')) return 'down';
  return 'unknown';
};

const genericErrorPatterns = [
  /%\s*(invalid|incomplete|ambiguous|unknown|error|unrecognized)/i,
  /^\s*(error|failure|invalid|syntax error|bad command|command not found)/im,
  /error:\s/i,
  /**
   * The device's command authorization (AAA) refused the account — the line never ran.
   * It reads like a plain sentence, so the patterns above miss it, and a probe that
   * believed it succeeded would report a switch as readable when every command was
   * refused.
   */
  /command authorization failed/i,
];

/* -------------------------------------------------------------- MAC addresses */

/**
 * Normalise a MAC address to `aa:bb:cc:dd:ee:ff`.
 *
 * Every vendor prints it differently — Cisco as `001b.2f3a.4c5d`, HPE as
 * `001b-2f3a-4c5d`, RouterOS as `XX:XX:...` — and the same address must be one
 * key in the database so "where is this device" has one answer.
 */
export function normalizeMac(input: string): string {
  const raw = input.trim().toLowerCase().replace(/[^0-9a-f]/g, '');
  if (raw.length !== 12) return '';
  return raw.match(/.{2}/g)!.join(':');
}

/**
 * Locate an interface name inside a MAC-table row.
 *
 * The row layout differs per platform (`Gi1/0/5`, `GigabitEthernet1/0/5`,
 * `Fa0/12`, `Te1/1/1`, `1/0/5`), and some platforms omit the port entirely (a
 * self entry, or a table printed without an interface column). Matching a shape
 * rather than a fixed position keeps this working on hardware that has not been
 * tested, which is the whole difficulty with a table like this.
 */
const MAC_PORT_PATTERN =
  /(?:^|\s)((?:[A-Za-z]{1,20} ?)?(?:Po|Vl|Eth|Et|Fa|Gi|Te|Fo|Twe|Fas|Gig|Ten|Port|Ethernet|FastEthernet|GigabitEthernet|TenGigabitEthernet|FortyGigabitEthernet|TwentyFiveGigE|HundredGigE|ae|ge|xe|et|vlan|mgmt)\d[\d/.:]*|\d+\/\d+(?:\/\d+)?|\d{1,3})$/;

/** Pull the interface name out of a MAC-table row, or '' when there is none. */
export function macEntryPort(line: string): string {
  const trimmed = line.replace(/\s+$/, '');
  const match = trimmed.match(MAC_PORT_PATTERN);
  if (!match) return '';
  const name = match[1].trim();
  // A bare number is only a port when it looks like a slot/port pair.
  if (!/[A-Za-z]/.test(name) && !/\d+\/\d+/.test(name)) return '';
  return name;
}

/* ------------------------------------------------------------------ Cisco IOS */

/** Status words a Cisco status column uses, in the order they must be matched. */
const CISCO_STATUS_WORDS = /^(connected|notconnect|not-connect|disabled|err-disabled|monitoring|suspended|inactive|sfpAbsent|xcvrAbsent)$/i;

/**
 * `show interfaces status` is a space-aligned table whose description column may
 * be empty. Cells are therefore found by two or more spaces, and the status word
 * is located by name rather than by position: that survives a description that is
 * long, short or absent.
 *
 * Reported on a WS-C3560-48PS: `show vlan brief` parsed 10 VLANs while the port
 * table produced **0 interfaces** on the same session. The column set is not
 * fixed across IOS/IOS-XE builds — `Name` may sit between the port and its status
 * (Catalyst 3560/3750 are like that), an interface name may be longer than the
 * column is padded for (`TenGigabitEthernet1/0/1`), and a name may contain a
 * single space (`Gi1/0/1 `). Each of those used to drop every row silently, which
 * looked like a switch with no ports.
 */
const ciscoInterfaces = (output: string): ParsedInterface[] => {
  const result: ParsedInterface[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim() || /^Port\s/i.test(line.trim()) || /^-{2,}/.test(line.trim())) continue;
    // A pager prompt that slipped into the table is not a row.
    if (/--\s*more\s*--|more\s*or\s*\(q\)uit/i.test(line)) continue;
    // Two or more spaces split cells; a heading word left over from a wrapped table
    // is ignored below.
    const cells = line.trim().split(/\s{2,}/);
    if (cells.length < 2) continue;
    /**
     * The name is the first cell. A long interface name can leave a single space
     * before an empty `Name` column (`TenGigabitEthernet1/0/1 connected ...`), so a
     * first cell that does not look like an interface name is re-split on single
     * spaces and only its head is taken as the name.
     */
    let name = cells[0].trim();
    if (/\s/.test(name)) {
      const head = name.split(/\s+/)[0];
      if (/\d/.test(head)) name = head;
    }
    if (!/^[A-Za-z]/.test(name) || /status/i.test(name) || /^name$/i.test(name)) continue;
    /**
     * The status word can be glued to the column after it: when the name overflows
     * its column the padding between status and VLAN collapses to a single space
     * (`TenGigabitEthernet1/0/1      connected 100      full`), so the status is
     * found at the *start* of a cell and the rest of that cell is put back as the
     * following column.
     */
    let statusIndex = cells.findIndex(
      (cell, position) => position > 0 && CISCO_STATUS_WORDS.test(cell.trim()),
    );
    if (statusIndex < 0) {
      statusIndex = cells.findIndex(
        (cell, position) => position > 0 && CISCO_STATUS_WORDS.test(cell.trim().split(/\s+/)[0] ?? ''),
      );
      if (statusIndex < 0) continue;
      const [head, ...rest] = cells[statusIndex].trim().split(/\s+/);
      cells.splice(statusIndex, 1, head, rest.join(' '));
    }
    // `Name` is sometimes a column of its own; it is a heading, not a description.
    const description = cells
      .slice(1, statusIndex)
      .filter((cell) => !/^name$/i.test(cell.trim()))
      .join(' ')
      .trim();
    const vlanCell = cells[statusIndex + 1] ?? '';
    const vlan = /^\d{1,4}$/.test(vlanCell.trim()) ? Number(vlanCell.trim()) : null;
    const duplexCell = (cells[statusIndex + 2] ?? '').toLowerCase().replace(/^a-/, '');
    const status = cells[statusIndex].trim().toLowerCase();
    result.push({
      name,
      portIndex: detectIndex(name, result.length + 1),
      description,
      adminStatus: status === 'disabled' || status === 'err-disabled' ? 'down' : 'up',
      operStatus: status === 'connected' ? 'up' : 'down',
      vlanId: vlan !== null && vlan >= 1 && vlan <= 4094 ? vlan : null,
      speedMbps: parseSpeedMbps(cells[statusIndex + 3]),
      duplex: duplexCell.startsWith('full') ? 'full' : duplexCell.startsWith('half') ? 'half' : duplexCell.startsWith('auto') ? 'auto' : '',
      poeSupported: false,
      poeEnabled: false,
      poePowerMw: null,
      lastStatusChange: '',
      ...(status === 'err-disabled' ? { errDisabled: true, errDisabledReason: '' } : {}),
    });
  }
  return result;
};

/**
 * `show ip interface brief` as a second opinion on the port list.
 *
 * It is a different command with a different table shape, printed for every
 * interface regardless of VLAN and without paging sensitivity. When the status
 * table cannot be parsed — a column layout this build does not use, a pager that
 * cut it short, a firmware quirk — this still produces the port list, so a switch
 * is never reported as having no ports when it plainly has them.
 *
 *   Interface              IP-Address      OK? Method Status                Protocol
 *   GigabitEthernet0/1     10.20.0.10      YES NVRAM  up                    up
 *   FastEthernet0/2        unassigned      YES unset  administratively down down
 */
/**
 * Per-interface details from Cisco IOS-XE show interfaces switchport.
 * Output is a sequence of Name: stanzas, one per interface.
 */
export type CiscoSwitchportInfo = {
  switchportMode: 'access' | 'trunk' | 'dynamic' | 'routed' | 'unknown';
  nativeVlanId: number | null;
  accessVlanId: number | null;
  allowedVlans: string;
  voiceVlanId: number | null;
};

export function parseCiscoSwitchport(output: string): Record<string, CiscoSwitchportInfo> {
  const result: Record<string, CiscoSwitchportInfo> = {};
  const blocks = output.split(/(?=^Name:\s*)/im);
  for (const block of blocks) {
    const name = block.match(/^Name:\s*(\S+)/im)?.[1]?.trim();
    if (!name) continue;
    const field = (label: string) => {
      const match = block.match(new RegExp('^' + label + ':\\s*(.+)
  const result: ParsedInterface[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^Interface\s/i.test(line) || /^-{2,}/.test(line)) continue;
    const cells = line.split(/\s+/);
    if (cells.length < 3) continue;
    const name = cells[0];
    if (!/^[A-Za-z]/.test(name) || !/\d|\//.test(name)) continue;
    // The status/protocol pair is at the end; only the status matters here.
    const lowered = line.toLowerCase();
    const administrativelyDown = /administratively down/.test(lowered);
    const statusWord = administrativelyDown
      ? 'down'
      : /\bup\b\s+(up|down)\s*$/.test(lowered)
        ? 'up'
        : /\bdown\b/.test(lowered)
          ? 'down'
          : '';
    if (!statusWord) continue;
    result.push({
      name,
      portIndex: detectIndex(name, result.length + 1),
      description: '',
      adminStatus: administrativelyDown ? 'down' : 'up',
      operStatus: statusWord === 'up' ? 'up' : 'down',
      vlanId: null,
      speedMbps: null,
      duplex: '',
      poeSupported: false,
      poeEnabled: false,
      poePowerMw: null,
      lastStatusChange: '',
    });
  }
  return result;
};

/**
 * `show mac address-table` on IOS and IOS-XE.
 *
 * Two layouts are in use and both must be read, because the same command on two
 * firmware trains returns different tables:
 *
 *   Mac Address Table                          Mac Address Table
 *   -----------------------------------------  -------------------
 *   Vlan    Mac Address       Type        Ports  Vlan Mac Address Type Ports
 *   ----    -----------       --------    -----  ---- ----------- ---- -----
 *   10      001b.2f3a.4c5d    DYNAMIC     Gi1/0/5
 *
 * A line can also carry several ports (`Gi1/0/5, Gi1/0/6`) or none at all (a
 * self entry printed as `CPU`), and the port column may be missing entirely on
 * platforms that place it elsewhere. The rows are therefore located by the MAC
 * address and the rest is read around it, rather than by column position.
 */
/**
 * `show ip arp` / `show arp` / `display arp`, parsed into address pairs.
 *
 * A switch that routes prints `Protocol Address Age (min) Hardware Addr Type Interface`
 * (`Internet 192.168.10.21 3 001b.2f3a.4c5d ARPA Vlan20`). The address and the hardware
 * address are the only two columns that matter here; the interface is a VLAN, which is
 * already known from the port. Some builds put the age in the middle, so the row is
 * matched by shape rather than by column position.
 */
export function genericArpTable(output: string): { ip: string; mac: string }[] {
  const rows: { ip: string; mac: string }[] = [];
  const seen = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(Protocol|Internet Address|Address|Interface:|---)/i.test(line)) continue;
    const ipMatch = line.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
    const macMatch = line.match(/([0-9a-f]{4}[.:-][0-9a-f]{4}[.:-][0-9a-f]{4}|[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}|[0-9a-f]{12})/i);
    if (!ipMatch || !macMatch) continue;
    const ip = ipMatch[1];
    const mac = normalizeMac(macMatch[1]);
    if (!mac || /^(ff:ff:ff:ff:ff:ff|00:00:00:00:00:00|01:00:5e|33:33)/.test(mac)) continue;
    if (ip.endsWith('.255') || ip.endsWith('.0')) continue;
    const key = ip + '|' + mac;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ ip, mac });
  }
  return rows;
}

const ciscoMacTable = (output: string): ParsedMacEntry[] => {
  const result: ParsedMacEntry[] = [];
  const seen = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    // Headings, separators and the totals line are not entries.
    if (/^-{2,}|Mac Address Table|^\s*Vlan\s+Mac Address|^\s*Vlan\s+Mac\b|Total Mac Addresses/i.test(line.trim())) continue;
    /**
     * The address is the anchor. Cisco prints it as `001b.2f3a.4c5d` (and some
     * builds as `001b.2f3a.4c5d` in a different case); HPE and others use colons
     * or dashes, and a few images print `001b2f3a4c5d`.
     */
    const macMatch = line.match(/([0-9a-f]{4}[.:-][0-9a-f]{4}[.:-][0-9a-f]{4}|[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}|[0-9a-f]{12})/i);
    if (!macMatch) continue;
    const mac = normalizeMac(macMatch[1]);
    if (!mac) continue;
    const before = line.slice(0, line.indexOf(macMatch[1]));
    const after = line.slice(line.indexOf(macMatch[1]) + macMatch[1].length);
    // The VLAN is the leading number of the row (`All` on some platforms).
    const vlanMatch = before.match(/(\d{1,4})\s*$/);
    const vlan = vlanMatch ? Number(vlanMatch[1]) : null;
    const typeMatch = after.match(/(dynamic|static|secure|self|learn|management|cpu)/i);
    const entryType: ParsedMacEntry['entryType'] = !typeMatch
      ? 'other'
      : /static/i.test(typeMatch[1])
        ? 'static'
        : /secure/i.test(typeMatch[1])
          ? 'secure'
          : /self|management|cpu/i.test(typeMatch[1])
            ? 'self'
            : /dynamic|learn/i.test(typeMatch[1])
              ? 'dynamic'
              : 'other';
    // Everything past the type is the port list: one port, several, or none.
    const portText = typeMatch ? after.slice((typeMatch.index ?? 0) + typeMatch[1].length) : after;
    const ports = portText
      .split(/[,\s]+/)
      .map((candidate) => candidate.trim())
      .filter((candidate) => candidate && MAC_PORT_PATTERN.test(candidate));
    const names = ports.length > 0 ? ports : [macEntryPort(line)].filter(Boolean);
    if (names.length === 0) {
      // A self/CPU entry has no port; it is still a row of the table, and
      // dropping it would make the count disagree with the device.
      result.push({ mac, vlanId: vlan, interfaceName: '', entryType, firstSeenAt: '', lastSeenAt: '' });
      continue;
    }
    for (const interfaceName of names) {
      const key = `${mac}|${vlan}|${interfaceName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ mac, vlanId: vlan, interfaceName, entryType, firstSeenAt: '', lastSeenAt: '' });
    }
  }
  return result;
};

/**
 * A column-per-field MAC table, as Comware and ProVision print it:
 *
 *   MAC Address      VLAN     Port              Type
 *   001b-2f3a-4c5d   10       1/0/5             Learned
 *
 * The address is the only anchor that exists on every platform, so both of these
 * use the same reader: find the address, take the numeric column before or after
 * it as the VLAN, take the last column as the type and anything port-shaped as
 * the port.
 */
const columnMacTable = (output: string): ParsedMacEntry[] => {
  const result: ParsedMacEntry[] = [];
  const seen = new Set<string>();
  /**
   * Column order is declared by the table's own heading, and the two platforms
   * disagree: Comware prints `MAC Address  VLAN  Port  Type`, ProVision prints
   * `MAC Address  Port  VLAN`. Reading the heading once is what keeps a bare
   * numeric port from being mistaken for a VLAN (which would file every address
   * under the wrong port).
   */
  let header = '';
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    if (/MAC Address/i.test(line) && /Port|VLAN/i.test(line)) {
      header = line.toLowerCase();
      continue;
    }
    if (/^\s*-{2,}|^\s*Total|^\s*----/i.test(line.trim())) continue;
    const macMatch = line.match(/([0-9a-f]{4}[.:-][0-9a-f]{4}[.:-][0-9a-f]{4}|[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}|[0-9a-f]{12})/i);
    if (!macMatch) continue;
    const mac = normalizeMac(macMatch[1]);
    if (!mac) continue;
    const rest = line.replace(macMatch[1], ' ').trim().split(/\s+/);
    /**
     * Both the VLAN and (on ProVision) the port can be a bare number, so position
     * decides: the first numeric column is the VLAN when a port-shaped column
     * follows it, otherwise the numeric column *is* the port. Guessing would put
     * every address on the wrong port, which is worse than leaving the VLAN empty.
     */
    const namedPort = rest.find((cell) => MAC_PORT_PATTERN.test(cell) && !/^\d{1,4}$/.test(cell)) ?? '';
    // The VLAN cell is the first numeric column; it is not a port candidate.
    const numeric = rest.filter((cell) => /^\d{1,4}$/.test(cell));
    const typeCell = [...rest].reverse().find((cell) => /^(learned|dynamic|static|secure|self|management|other)$/i.test(cell)) ?? '';
    let vlanCell = '';
    let portCell = namedPort;
    if (!namedPort && numeric.length > 1) {
      // The heading decides which of the two numbers is which.
      const portFirst = header.indexOf('port') >= 0 && header.indexOf('port') < header.indexOf('vlan');
      portCell = (portFirst ? numeric[0] : numeric[numeric.length - 1]) ?? '';
      vlanCell = portFirst ? numeric[1] ?? '' : numeric[0] ?? '';
    } else if (!namedPort) {
      /**
       * No named port column: the numbers are [vlan, port] when a VLAN column is
       * present (`Port 5  VLAN 10` on ProVision prints port first, so the caller
       * orders them). With two numbers the first is the VLAN only when the header
       * said so — the safest rule that does not move addresses between ports is to
       * treat the *last* number as the port and the first as the VLAN.
       */
      portCell = numeric[numeric.length - 1] ?? '';
      vlanCell = numeric.length > 1 ? numeric[0] : '';
    } else {
      vlanCell = numeric[0] ?? '';
    }
    const entryType: ParsedMacEntry['entryType'] = /static/i.test(typeCell)
      ? 'static'
      : /secure/i.test(typeCell)
        ? 'secure'
        : /self|management/i.test(typeCell)
          ? 'self'
          : /learn|dynamic/i.test(typeCell)
            ? 'dynamic'
            : 'other';
    const key = `${mac}|${vlanCell ?? ''}|${portCell}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      mac,
      vlanId: vlanCell && vlanCell !== portCell ? Number(vlanCell) : null,
      interfaceName: portCell,
      entryType,
      firstSeenAt: '',
      lastSeenAt: '',
    });
  }
  return result;
};

export const ciscoIos: Adapter = {
  id: 'cisco_ios',
  label: 'Cisco IOS / IOS-XE',
  identifyPatterns: [/Cisco IOS Software/i, /Cisco IOS XE Software/i, /^cisco\s+\S+/im],
  capabilities: new Set<Capability>([
    'identify', 'interfaces', 'interfaceStatus', 'vlans', 'runningConfig',
    'portEnable', 'portDisable', 'description', 'speed', 'duplex', 'statistics', 'macTable',
  ]),
  // Do not issue `terminal length 0` automatically. Some IOS TACACS policies reject it,
  // and the command is not required for configuration changes; readers handle pager prompts.
  prepareCommands: [],
  exitConfigCommands: ['exit', 'exit'],
  commands: {
    identify: 'show version',
    interfaces: 'show interfaces status',
    /**
     * Tried only when the primary table yields no rows. A different command and a
     * different shape, so one bad column layout cannot hide every port.
     */
    interfacesFallback: 'show ip interface brief',
    vlans: 'show vlan brief',
    stats: (name) => 'show interfaces ' + name,
    runningConfig: 'show running-config',
    macTable: 'show mac address-table',
    /**
     * IOS 12.2 and the older 12.2SE trains only know `show mac-address-table`; the
     * space-separated form arrived later and is now the documented one. Both are offered,
     * preferred order first, so one adapter serves every Catalyst in a mixed estate.
     */
    macTableAlternatives: ['show mac-address-table'],
    arpTable: 'show ip arp',
    /**
     * The cheapest command this release certainly has, for a connection test.
     *
     * `show clock` is not a valid IOS *exec* command before 15.x (it is `show clock`
     * only in configuration or on newer images), so a working session on a 12.2 box
     * answered `% Invalid input`. `show version` exists everywhere and is read-only.
     */
    probeCommand: 'show version',
  },
  parseIdentify: (output) => ({
    // The product line ('Cisco IOS Software') is not the model. The model is the
    // platform line ('cisco WS-C2960-24TC-L ...') or an explicit Model Number.
    model: (
      output.match(/^cisco\s+(\S+)\s+(?:processor|\(|\d)/m)?.[1] ??
      output.match(/^[Cc]isco\s+([A-Z][A-Z0-9-]+)\s+\(/m)?.[1] ??
      output.match(/[Mm]odel [Nn]umber\s*:\s*(\S+)/)?.[1] ??
      ''
    ).trim(),
    version: (output.match(/Version\s+([^,\s]+)/i)?.[1] ?? '').trim(),
  }),
  parseInterfaces: ciscoInterfaces,
  parseInterfacesFallback: ciscoInterfacesBrief,
  parseMacTable: ciscoMacTable,
  parseArpTable: genericArpTable,
  parseVlans: (output) => {
    // `show vlan brief`: VLAN  Name  Status  Ports...
    const result: ParsedVlan[] = [];
    const lines = output.split(/\r?\n/);
    for (const line of lines) {
      // The name column is space-padded to a fixed width, so it may be followed by
      // several spaces, or by one when the name is long.
      const match = line.match(/^(\d{1,4})\s{1,}(.*?)\s{2,}(active|act\/unsup|suspended|sus\/act-lsh|act\/lsh)(?:\s|$)/i);
      if (!match) continue;
      const id = Number(match[1]);
      // 1002-1005 are the fixed defaults (fddi/trnet/token-ring); an operator
      // cannot change them and they are not part of this switch's VLAN plan.
      if (!Number.isInteger(id) || id < 1 || id > 4094 || (id >= 1002 && id <= 1005)) continue;
      result.push({
        vlanId: id,
        name: match[2] ?? '',
        status: /act/i.test(match[3]) ? 'active' : 'suspended',
      });
    }
    return result;
  },
  parseStats: (output) => {
    if (!output.trim()) return { ...emptyStats };
    const number = (pattern: RegExp): number | null => {
      const match = output.match(pattern);
      return match ? Number(match[1]) : null;
    };
    return {
      rxBytes: number(/^\s*(\d+)\s+bytes\b/m) ?? number(/(\d+) bytes input/i),
      txBytes: number(/(\d+) bytes output/i),
      rxPackets: number(/(\d+) packets input/i),
      txPackets: number(/(\d+) packets output/i),
      rxErrors: number(/(\d+) input errors/i),
      txErrors: number(/(\d+) output errors/i),
      rxDiscards: number(/(\d+) input discards/i) ?? number(/(\d+) ignored/i),
      txDiscards: number(/(\d+) output discards/i),
    };
  },
  buildPortCommands: (name, setting) => {
    const enter = ['configure terminal', 'interface ' + name];
    // `exit` is permitted by the reported TACACS policy where `end` is denied.
    // Two levels are required: interface configuration, then global configuration.
    const leave = ['exit', 'exit'];
    switch (setting.kind) {
      case 'enable': return [...enter, 'no shutdown', ...leave];
      case 'disable': return [...enter, 'shutdown', ...leave];
      case 'description': return [...enter, 'description ' + setting.value, ...leave];
      case 'speed': return [...enter, 'speed ' + setting.value, ...leave];
      case 'duplex': return [...enter, 'duplex ' + setting.value, ...leave];
      case 'vlan': return [...enter, 'switchport access vlan ' + setting.value, ...leave];
      default: return [];
    }
  },
  verifyCommand: (name) => 'show interfaces status | include ' + name,
  /**
   * VLAN creation and removal on IOS.
   *
   * `name` overwrites whatever name the VLAN had, so create and rename are one
   * command; `no vlan` removes it. IOS-XE inherits this unchanged.
   */
  buildVlanCommands: (change) => {
    switch (change.kind) {
      case 'create':
      case 'rename':
        return ['configure terminal', `vlan ${change.vlanId}`, `name ${change.name}`, 'exit', 'end'];
      case 'delete':
        return ['configure terminal', `no vlan ${change.vlanId}`, 'end'];
      default:
        return [];
    }
  },
  errorPatterns: [...genericErrorPatterns, /^%\s*Invalid input/m],
};

/* -------------------------------------------------------------- Cisco IOS-XE */

export const ciscoIosxe: Adapter = {
  ...ciscoIos,
  id: 'cisco_iosxe',
  label: 'Cisco IOS-XE',
  // IOS-XE must not claim a plain IOS banner: the two differ in what they expose.
  identifyPatterns: [/Cisco IOS XE Software/i, /IOS-XE/i],
  capabilities: new Set<Capability>([...ciscoIos.capabilities, 'poe']),
  buildPortCommands: (name, setting) => {
    // PoE is the only capability IOS-XE adds over plain IOS here.
    if (setting.kind === 'poe') {
      return ['configure terminal', 'interface ' + name, setting.value === 'enable' ? 'power inline auto' : 'power inline never', 'exit', 'exit'];
    }
    return ciscoIos.buildPortCommands ? ciscoIos.buildPortCommands(name, setting) : [];
  },
};

/* ------------------------------------------------------------- HPE Comware */

const comwareInterfaces = (output: string): ParsedInterface[] => {
  // `display interface brief`:
  // Interface            Link Speed   Duplex Type PVID Description
  const result: ParsedInterface[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^(\S+)\s+(UP|DOWN|ADM|DOWN\*|up|down)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\d+)\s*(.*)$/);
    if (!match) continue;
    const name = match[1];
    const link = match[2].toUpperCase();
    const speed = Number(String(match[3]).replace(/\D+$/, ''));
    const duplex = match[4].toLowerCase();
    const vlan = Number(match[6]);
    result.push({
      name,
      portIndex: detectIndex(name, result.length + 1),
      description: (match[7] ?? '').trim(),
      adminStatus: link.startsWith('ADM') ? 'down' : 'up',
      operStatus: link === 'UP' ? 'up' : 'down',
      vlanId: Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094 ? vlan : null,
      speedMbps: Number.isFinite(speed) && speed > 0 ? speed : null,
      duplex: duplex.startsWith('full') ? 'full' : duplex.startsWith('half') ? 'half' : duplex.startsWith('auto') ? 'auto' : '',
      poeSupported: false,
      poeEnabled: false,
      poePowerMw: null,
      lastStatusChange: '',
    });
  }
  return result;
};

export const hpComware: Adapter = {
  id: 'hp_comware',
  label: 'HPE Comware (H3C)',
  identifyPatterns: [/Comware Software/i, /HPE Comware/i, /H3C Comware/i],
  capabilities: new Set<Capability>([
    'identify', 'interfaces', 'interfaceStatus', 'vlans', 'runningConfig',
    'portEnable', 'portDisable', 'description', 'speed', 'duplex', 'statistics', 'macTable',
  ]),
  prepareCommands: ['screen-length disable'],
  exitConfigCommands: ['quit', 'quit'],
  commands: {
    identify: 'display version',
    interfaces: 'display interface brief',
    vlans: 'display vlan brief',
    stats: (name) => 'display interface ' + name,
    runningConfig: 'display current-configuration',
    // Advertised before it existed; the capability chip was green and nothing
    // could ever fill it. `display mac-address` prints the same five columns in a
    // different order, which the shared parser handles.
    macTable: 'display mac-address',
  },
  parseIdentify: (output) => ({
    model: (output.match(/(?:HPE|H3C)\s+(?:Comware\s+)?(?:Software[^\n]*\n[^\n]*)?$/m) ? '' : '').trim()
      || (output.match(/^\s*(\S+\d\S*)\s+\S*\s*\n(?:HPE|H3C)/m)?.[1] ?? '').trim(),
    version: (output.match(/Comware Software, Version\s+([^\s,]+)/i)?.[1] ?? '').trim(),
  }),
  parseInterfaces: comwareInterfaces,
  parseMacTable: columnMacTable,
  buildVlanCommands: (change) => {
    switch (change.kind) {
      case 'create':
      case 'rename':
        return ['system-view', `vlan ${change.vlanId}`, `name ${change.name}`, 'quit', 'quit'];
      case 'delete':
        return ['system-view', `undo vlan ${change.vlanId}`, 'quit'];
      default:
        return [];
    }
  },
  parseVlans: (output) => {
    // `display vlan brief` prints a table of VLAN ID / Name, then the IDs.
    const result: ParsedVlan[] = [];
    for (const line of output.split(/\r?\n/)) {
      const match = line.match(/^(\d{1,4})\s+(\S+)?\s+(active|inactive)/i);
      if (match) {
        const id = Number(match[1]);
        if (!Number.isInteger(id) || id < 1 || id > 4094) continue;
        result.push({ vlanId: id, name: match[2] ?? '', status: /active/i.test(match[3]) ? 'active' : 'suspended' });
        continue;
      }
      const bracketed = line.match(/^(?:VLAN|Vlan)?\s*(\d{1,4})\s+(?:VLAN|Vlan)\s+(\d{1,4})/);
      if (bracketed) {
        const id = Number(bracketed[1]);
        if (Number.isInteger(id) && id >= 1 && id <= 4094 && !result.some((entry) => entry.vlanId === id)) {
          result.push({ vlanId: id, name: '', status: 'active' });
        }
      }
    }
    return result;
  },
  parseStats: (output) => ({
    rxBytes: Number(output.match(/(\d+) bytes\s*\n?/i)?.[1] ?? NaN) || null,
    txBytes: null,
    rxPackets: Number(output.match(/Input.*?(\d+) packets?/is)?.[1] ?? NaN) || null,
    txPackets: Number(output.match(/Output.*?(\d+) packets?/is)?.[1] ?? NaN) || null,
    rxErrors: Number(output.match(/(\d+) input errors/i)?.[1] ?? NaN) || null,
    txErrors: Number(output.match(/(\d+) output errors/i)?.[1] ?? NaN) || null,
    rxDiscards: null,
    txDiscards: null,
  }),
  buildPortCommands: (name, setting) => {
    // Comware enters system view, then interface view.
    const enter = ['system-view', 'interface ' + name];
    const leave = ['quit', 'quit'];
    switch (setting.kind) {
      case 'enable': return [...enter, 'undo shutdown', ...leave];
      case 'disable': return [...enter, 'shutdown', ...leave];
      case 'description': return [...enter, 'description ' + setting.value, ...leave];
      case 'speed': return [...enter, 'speed ' + setting.value, ...leave];
      case 'duplex': return [...enter, 'duplex ' + setting.value, ...leave];
      case 'vlan': return [...enter, 'port access vlan ' + setting.value, ...leave];
      default: return [];
    }
  },
  verifyCommand: (name) => 'display interface brief | include ' + name,
  errorPatterns: [...genericErrorPatterns, /^\s*\^\s*$/m, /Unrecognized command/i],
};

/* -------------------------------------------------------------- HP ProCurve */

export const hpProcurve: Adapter = {
  id: 'hp_procurve',
  label: 'HP ProCurve (ProVision)',
  identifyPatterns: [/HP\s+ProCurve/i, /ProCurve\s+Switch/i, /Hewlett-Packard.*ProCurve/i],
  capabilities: new Set<Capability>([
    'identify', 'interfaces', 'interfaceStatus', 'vlans', 'runningConfig',
    'portEnable', 'portDisable', 'description', 'speed', 'duplex', 'statistics', 'macTable',
  ]),
  prepareCommands: ['no page'],
  exitConfigCommands: ['exit'],
  commands: {
    identify: 'show version',
    interfaces: 'show interfaces brief',
    vlans: 'show vlans',
    stats: (name) => 'show interfaces ' + name,
    runningConfig: 'show running-config',
    macTable: 'show mac-address',
  },
  parseIdentify: (output) => ({
    model: (output.match(/ProCurve\s+(\S+)/i)?.[1] ?? '').trim(),
    version: (output.match(/Revision\s+([^,\s]+)/i)?.[1] ?? '').trim(),
  }),
  parseInterfaces: (output) => {
    // `show interfaces brief` prints one row per port after a dashed rule:
    //   Port | Intrusion Alert | Enabled | Status | Mode | MDI | Flow | Bcast
    const result: ParsedInterface[] = [];
    for (const line of output.split(/\r?\n/)) {
      const match = line.match(/^\s*(\d+|\S+\d\S*)\s*\|\s*(?:Yes|No)\s+(Yes|No)\s+(Up|Down|Disabled)\s+(\S+)/i);
      if (!match) continue;
      const status = match[3].toLowerCase();
      result.push({
        name: match[1],
        portIndex: detectIndex(match[1], result.length + 1),
        description: '',
        // `Enabled` is the administrative column, `Status` the link column.
        adminStatus: match[2].toLowerCase() === 'yes' ? 'up' : 'down',
        operStatus: status === 'up' ? 'up' : 'down',
        vlanId: null,
        speedMbps: parseSpeedMbps(match[4]),
        duplex: /fdx|full/i.test(match[4]) ? 'full' : /hdx|half/i.test(match[4]) ? 'half' : '',
        poeSupported: false,
        poeEnabled: false,
        poePowerMw: null,
        lastStatusChange: '',
      });
    }
    return result;
  },
  parseMacTable: columnMacTable,
  parseVlans: (output) => {
    const result: ParsedVlan[] = [];
    for (const line of output.split(/\r?\n/)) {
      // `show vlans`: VLAN ID : 1 / Name : DEFAULT_VLAN / Status : Port-based
      const idLine = line.match(/VLAN\s+ID\s*:\s*(\d{1,4})/i);
      if (idLine) {
        const id = Number(idLine[1]);
        if (Number.isInteger(id) && id >= 1 && id <= 4094 && !result.some((entry) => entry.vlanId === id)) {
          result.push({ vlanId: id, name: '', status: 'active' });
        }
        continue;
      }
      const nameLine = line.match(/^\s*Name\s*:\s*(\S+)/i);
      if (nameLine && result.length > 0 && !result[result.length - 1].name) {
        result[result.length - 1].name = nameLine[1];
      }
    }
    return result;
  },
  parseStats: (output) => ({
    rxBytes: Number(output.match(/Bytes Rx\s*:\s*(\d+)/i)?.[1] ?? NaN) || null,
    txBytes: Number(output.match(/Bytes Tx\s*:\s*(\d+)/i)?.[1] ?? NaN) || null,
    rxPackets: Number(output.match(/Unicast Rx\s*:\s*(\d+)/i)?.[1] ?? NaN) || null,
    txPackets: Number(output.match(/Unicast Tx\s*:\s*(\d+)/i)?.[1] ?? NaN) || null,
    rxErrors: Number(output.match(/FCS Rx\s*:\s*(\d+)/i)?.[1] ?? NaN) || null,
    txErrors: Number(output.match(/Collision Tx\s*:\s*(\d+)/i)?.[1] ?? NaN) || null,
    rxDiscards: null,
    txDiscards: null,
  }),
  buildPortCommands: (name, setting) => {
    // ProCurve has no interface sub-mode; the commands take the port directly.
    switch (setting.kind) {
      case 'enable': return ['interface ' + name, 'enable', 'exit'];
      case 'disable': return ['interface ' + name, 'disable', 'exit'];
      case 'description': return ['interface ' + name, 'name "' + setting.value.replace(/"/g, '') + '"', 'exit'];
      case 'speed': return ['interface ' + name, 'speed ' + setting.value, 'exit'];
      case 'duplex': return ['interface ' + name, 'duplex ' + setting.value, 'exit'];
      case 'vlan': return ['vlan ' + setting.value, 'untagged ' + name, 'exit'];
      default: return [];
    }
  },
  verifyCommand: (name) => 'show interfaces brief ' + name,
  errorPatterns: [...genericErrorPatterns, /Invalid input/i, /Unrecognized/i],
};

/* ------------------------------------------------------------------- Aruba OS */

export const arubaOs: Adapter = {
  ...hpProcurve,
  id: 'aruba_os',
  label: 'ArubaOS-Switch',
  identifyPatterns: [/ArubaOS/i, /Aruba\s+\d{4}/i, /HPE Aruba/i],
  capabilities: new Set<Capability>([...hpProcurve.capabilities, 'poe']),
  buildPortCommands: (name, setting) => {
    if (setting.kind === 'poe') {
      return ['interface ' + name, setting.value === 'enable' ? 'power-over-ethernet' : 'no power-over-ethernet', 'exit'];
    }
    return hpProcurve.buildPortCommands ? hpProcurve.buildPortCommands(name, setting) : [];
  },
};

/* ---------------------------------------------------------- MikroTik RouterOS */

/** RouterOS names ports `ether1`, and its tables are column-aligned without separators. */
export function parseRouterOsInterfaces(output: string): ParsedInterface[] {
  const result: ParsedInterface[] = [];
  // The `Flags:` legend lists one-letter flags; `R` in the flags column means running.
  for (const line of output.split(/\r?\n/)) {
    // The row starts with the index, then an optional flags column, then the name.
    const match = line.match(/^\s*\d+\s+([A-Z]+)?\s*(ether\d+|sfp\d+|wlan\d+|bridge\d+|bonding\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(\S*)/);
    if (!match) continue;
    const flags = (match[1] ?? '').trim();
    const name = match[2];
    if (name.startsWith('bridge') || name.startsWith('bonding')) continue;
    const running = flags.includes('R');
    const disabled = flags.includes('X');
    // Columns after the name are MTU, MAC, ARP, then the negotiated rate.
    const speedToken = match[6] ?? '';
    result.push({
      name,
      portIndex: detectIndex(name, result.length + 1),
      description: '',
      adminStatus: disabled ? 'down' : 'up',
      operStatus: running ? 'up' : 'down',
      vlanId: null,
      speedMbps: parseSpeedMbps(speedToken),
      duplex: '',
      poeSupported: false,
      poeEnabled: false,
      poePowerMw: null,
      lastStatusChange: '',
    });
  }
  return result;
}

export const mikrotikRouterOs: Adapter = {
  id: 'mikrotik_routeros',
  label: 'MikroTik RouterOS',
  identifyPatterns: [/RouterOS/i, /MikroTik/i],
  capabilities: new Set<Capability>([
    'identify', 'interfaces', 'interfaceStatus', 'vlans', 'runningConfig',
    'portEnable', 'portDisable', 'description', 'speed', 'statistics',
  ]),
  prepareCommands: [],
  exitConfigCommands: [],
  commands: {
    identify: '/system resource print',
    interfaces: '/interface ethernet print detail',
    vlans: '/interface vlan print',
    stats: (name) => '/interface ethernet print stats where name=' + name,
    runningConfig: '/export',
  },
  parseIdentify: (output) => ({
    model: (output.match(/board-name:\s*(.+)/i)?.[1] ?? '').trim(),
    version: (output.match(/version:\s*(\S+)/i)?.[1] ?? '').trim(),
  }),
  parseInterfaces: parseRouterOsInterfaces,
  parseVlans: (output) => {
    const result: ParsedVlan[] = [];
    for (const line of output.split(/\r?\n/)) {
      const match = line.match(/\bvlan-id=(\d{1,4})/i) ?? line.match(/^\s*\d+\s+\S+\s+(\d{1,4})\s/);
      if (!match) continue;
      const id = Number(match[1]);
      if (!Number.isInteger(id) || id < 1 || id > 4094) continue;
      if (result.some((entry) => entry.vlanId === id)) continue;
      result.push({ vlanId: id, name: (line.match(/name="([^"]+)"/i)?.[1] ?? ''), status: 'active' });
    }
    return result;
  },
  parseStats: (output) => ({
    rxBytes: Number(output.match(/rx-byte:\s*(\d+)/i)?.[1] ?? NaN) || null,
    txBytes: Number(output.match(/tx-byte:\s*(\d+)/i)?.[1] ?? NaN) || null,
    rxPackets: Number(output.match(/rx-packet:\s*(\d+)/i)?.[1] ?? NaN) || null,
    txPackets: Number(output.match(/tx-packet:\s*(\d+)/i)?.[1] ?? NaN) || null,
    rxErrors: null,
    txErrors: null,
    rxDiscards: Number(output.match(/rx-drop:\s*(\d+)/i)?.[1] ?? NaN) || null,
    txDiscards: Number(output.match(/tx-drop:\s*(\d+)/i)?.[1] ?? NaN) || null,
  }),
  buildPortCommands: (name, setting) => {
    // RouterOS uses an imperative path, not an interactive sub-mode.
    switch (setting.kind) {
      case 'enable': return ['/interface ethernet enable ' + name];
      case 'disable': return ['/interface ethernet disable ' + name];
      case 'description': return ['/interface ethernet set ' + name + ' comment="' + setting.value.replace(/"/g, '') + '"'];
      case 'speed': return ['/interface ethernet set ' + name + ' speed=' + setting.value];
      default: return [];
    }
  },
  verifyCommand: (name) => '/interface ethernet print detail where name=' + name,
  errorPatterns: [...genericErrorPatterns, /bad command name/i, /expected command suffix/i],
};

/* --------------------------------------------------------------------- generic */

/**
 * Parses an interface table without knowing the vendor.
 *
 * This matters more than it looks. When detection fails, the operator is left
 * with a read-only adapter that used to read *nothing* — a switch whose ports
 * were plainly visible in a terminal was reported as having no interfaces at all.
 * A generic adapter can still read the standard MIB-II text: every CLI spells its
 * port table differently but they share a shape, a row that starts with an
 * interface name and carries a link state.
 *
 * Only the facts that are unambiguous are taken: the name, whether it is up, and
 * an optional VLAN or speed. Everything else is left for a real adapter, because
 * guessing a write is worse than not offering one.
 */
const LINK_UP = /\b(up|connected|forwarding|up\s*\/\s*up)\b/i;
const LINK_DOWN = /\b(down|disconnected|notconnect|inactive|err-disabled|blocking)\b/i;

export const genericInterfaces = (output: string): ParsedInterface[] => {
  const result: ParsedInterface[] = [];
  const lines = output.split(/\r?\n/);
  for (const raw of lines) {
    // Strip a leading index column ("1/0/1  up  ...") only when what follows looks
    // like an interface name, so a data row is not mistaken for a header.
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    // Two shapes: a named interface ("Gi1/0/1", "GE1/0/1", "eth0"), or a bare port
    // number as used by ProCurve/Aruba "Port Status" tables. For the bare number the
    // rest of the row must still carry a link state, which the check below enforces.
    const match =
      line.match(/^\s*((?:Gi|Fa|Te|Fo|Et|Eth|GE|XGE|eth|ge-|xe-|ae|Port)[\w\/.:\-]*)\s+(.*)$/) ??
      line.match(/^\s*(\d{1,4})\s+(\S.*)$/);
    if (!match) continue;
    const name = match[1];
    if (!/[0-9]/.test(name)) continue;
    const rest = match[2];
    let status: 'up' | 'down' = 'down';
    if (LINK_UP.test(rest) && !LINK_DOWN.test(rest)) status = 'up';
    else if (LINK_DOWN.test(rest)) status = 'down';
    else continue; // no recognisable link state: not a port row
    // VLAN: an explicit "vlan 10" label, or the bare numbered column a Cisco-style
    // `Port  Name  Status  Vlan  Duplex  Speed` table puts right after the state.
    const vlan =
      rest.match(/\bvlan\s*(\d{1,4})\b/i)?.[1] ??
      rest.match(/\b(?:up|down|connected|notconnect|forwarding|disabled)\s+(\d{1,4})\s+(?:a-|auto|full|half|\d)/i)?.[1];
    // Speed, in Mbps. "1000" and "a-1000" are already Mbps; "1G" is not. The bare
    // number is only taken when it is a real link speed, so a VLAN column cannot
    // masquerade as one.
    const speedGig = rest.match(/\b(\d{1,3})\s*(?:G|g)(?:bps|FDx|HDx)?\b/)?.[1];
    const speedBare = rest.match(/\ba-(\d{2,5})\b/)?.[1] ?? rest.match(/\b(10|100|1000|2500|5000|10000|25000|40000|100000)\b/)?.[1];
    const speedMbps = speedGig ? Number(speedGig) * 1000 : speedBare ? Number(speedBare) : null;
    if (result.some((entry) => entry.name === name)) continue;
    result.push({
      name,
      portIndex: result.length + 1,
      description: '',
      adminStatus: status,
      operStatus: status,
      vlanId: vlan ? Number(vlan) : null,
      speedMbps,
      duplex: '',
      poeSupported: false,
      poeEnabled: false,
      poePowerMw: null,
      lastStatusChange: '',
    });
  }
  return result;
};

/**
 * Nothing is *claimed* for an unknown vendor: no write capability is advertised,
 * so the UI cannot offer a command that was never verified for this device. It
 * still *reads*, because a read that returns nothing helps nobody — and the
 * operator can then set the vendor explicitly once they see the banner.
 */
export const genericAdapter: Adapter = {
  id: 'generic',
  label: 'Generic (read-only)',
  identifyPatterns: [/.*/],
  capabilities: new Set<Capability>(['identify', 'interfaces', 'interfaceStatus', 'runningConfig']),
  prepareCommands: [],
  exitConfigCommands: [],
  commands: {
    identify: 'show version',
    // Every family has one of these; the first that answers wins because a
    // rejected command is filtered by errorPatterns.
    interfaces: 'show interfaces status',
    runningConfig: 'show running-config',
  },
  parseIdentify: (output) => {
    const platform = output.match(/^[Cc]isco\s+([A-Z][A-Z0-9-]+)\s+\(/m);
    const modelNumber = output.match(/[Mm]odel\s*(?:[Nn]umber)?\s*[:=]\s*(\S+)/);
    const version = output.match(/[Vv]ersion\s+([^,\s]+)/);
    return {
      model: platform?.[1] ?? modelNumber?.[1] ?? '',
      version: (version?.[1] ?? '').trim(),
    };
  },
  parseInterfaces: genericInterfaces,
  errorPatterns: [...genericErrorPatterns],
};

export const ADAPTERS: Partial<Record<VendorId, Adapter>> = {
  cisco_iosxe: ciscoIosxe,
};

/** This deployment uses Cisco IOS-XE only. Old inventory values cannot select another command set. */
export function adapterFor(_vendor: string): Adapter {
  return ciscoIosxe;
}

/** A non-IOS-XE banner is never assigned another vendor's command set. */
export function detectAdapter(banner: string): Adapter {
  return ciscoIosxe.identifyPatterns.some((pattern) => pattern.test(banner)) ? ciscoIosxe : genericAdapter;
}

/** True when the CLI output contains a rejection for the vendor. */
/**
 * Run the first command of a candidate list that the device accepts.
 *
 * An old IOS rejects a command it does not know with `% Invalid input` (or
 * `% Unrecognized command`), which is caught by `commandFailed`; anything else — a table,
 * an empty answer, a prompt — is accepted. The command that worked is returned with the
 * output so it can be recorded in the read's result and shown to the operator: a read that
 * silently used `show mac-address-table` on one switch and `show mac address-table` on
 * another is a read nobody can reproduce.
 */
export async function runFirstAccepted(
  session: { exec: (command: string, timeoutMs?: number) => Promise<{ output: string }> },
  commands: (string | undefined)[],
  adapter: Adapter,
  timeoutMs?: number,
): Promise<{ command: string; output: string } | null> {
  for (const command of commands) {
    if (!command) continue;
    const { output } = await session.exec(command, timeoutMs);
    if (!commandFailed(output, adapter)) return { command, output };
  }
  return null;
}

export function commandFailed(output: string, adapter: Adapter): boolean {
  return adapter.errorPatterns.some((pattern) => pattern.test(output));
}

export function capabilitiesOf(adapter: Adapter): Record<Capability, boolean> {
  const result = {} as Record<Capability, boolean>;
  for (const capability of ALL_CAPABILITIES) result[capability] = adapter.capabilities.has(capability);
  return result;
}
, 'im'));
      return match?.[1]?.trim() ?? '';
    };
    const enabled = field('Switchport');
    const adminMode = field('Administrative Mode').toLowerCase();
    const operMode = field('Operational Mode').toLowerCase();
    const modeText = operMode || adminMode;
    const switchportMode: CiscoSwitchportInfo['switchportMode'] =
      /^trunk/.test(modeText) ? 'trunk'
      : /access/.test(modeText) ? 'access'
      : /dynamic/.test(modeText) ? 'dynamic'
      : /^disabled$/.test(enabled.toLowerCase()) || /routed/.test(modeText) ? 'routed'
      : 'unknown';
    const vlanNumber = (text: string): number | null => {
      const match = text.match(/^\s*(\d{1,4})\b/);
      if (!match) return null;
      const value = Number(match[1]);
      return Number.isInteger(value) && value >= 1 && value <= 4094 ? value : null;
    };
    const nativeText = field('Trunking Native Mode VLAN');
    const accessText = field('Access Mode VLAN');
    const allowed = field('Trunking VLANs Enabled');
    const voice = field('Voice VLAN');
    result[name] = {
      switchportMode,
      nativeVlanId: vlanNumber(nativeText),
      accessVlanId: vlanNumber(accessText),
      allowedVlans: allowed && !/^none$/i.test(allowed) ? allowed.slice(0, 500) : '',
      voiceVlanId: vlanNumber(voice),
    };
  }
  return result;
}

const ciscoInterfacesBrief = (output: string): ParsedInterface[] => {
  const result: ParsedInterface[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^Interface\s/i.test(line) || /^-{2,}/.test(line)) continue;
    const cells = line.split(/\s+/);
    if (cells.length < 3) continue;
    const name = cells[0];
    if (!/^[A-Za-z]/.test(name) || !/\d|\//.test(name)) continue;
    // The status/protocol pair is at the end; only the status matters here.
    const lowered = line.toLowerCase();
    const administrativelyDown = /administratively down/.test(lowered);
    const statusWord = administrativelyDown
      ? 'down'
      : /\bup\b\s+(up|down)\s*$/.test(lowered)
        ? 'up'
        : /\bdown\b/.test(lowered)
          ? 'down'
          : '';
    if (!statusWord) continue;
    result.push({
      name,
      portIndex: detectIndex(name, result.length + 1),
      description: '',
      adminStatus: administrativelyDown ? 'down' : 'up',
      operStatus: statusWord === 'up' ? 'up' : 'down',
      vlanId: null,
      speedMbps: null,
      duplex: '',
      poeSupported: false,
      poeEnabled: false,
      poePowerMw: null,
      lastStatusChange: '',
    });
  }
  return result;
};

/**
 * `show mac address-table` on IOS and IOS-XE.
 *
 * Two layouts are in use and both must be read, because the same command on two
 * firmware trains returns different tables:
 *
 *   Mac Address Table                          Mac Address Table
 *   -----------------------------------------  -------------------
 *   Vlan    Mac Address       Type        Ports  Vlan Mac Address Type Ports
 *   ----    -----------       --------    -----  ---- ----------- ---- -----
 *   10      001b.2f3a.4c5d    DYNAMIC     Gi1/0/5
 *
 * A line can also carry several ports (`Gi1/0/5, Gi1/0/6`) or none at all (a
 * self entry printed as `CPU`), and the port column may be missing entirely on
 * platforms that place it elsewhere. The rows are therefore located by the MAC
 * address and the rest is read around it, rather than by column position.
 */
/**
 * `show ip arp` / `show arp` / `display arp`, parsed into address pairs.
 *
 * A switch that routes prints `Protocol Address Age (min) Hardware Addr Type Interface`
 * (`Internet 192.168.10.21 3 001b.2f3a.4c5d ARPA Vlan20`). The address and the hardware
 * address are the only two columns that matter here; the interface is a VLAN, which is
 * already known from the port. Some builds put the age in the middle, so the row is
 * matched by shape rather than by column position.
 */
export function genericArpTable(output: string): { ip: string; mac: string }[] {
  const rows: { ip: string; mac: string }[] = [];
  const seen = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(Protocol|Internet Address|Address|Interface:|---)/i.test(line)) continue;
    const ipMatch = line.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
    const macMatch = line.match(/([0-9a-f]{4}[.:-][0-9a-f]{4}[.:-][0-9a-f]{4}|[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}|[0-9a-f]{12})/i);
    if (!ipMatch || !macMatch) continue;
    const ip = ipMatch[1];
    const mac = normalizeMac(macMatch[1]);
    if (!mac || /^(ff:ff:ff:ff:ff:ff|00:00:00:00:00:00|01:00:5e|33:33)/.test(mac)) continue;
    if (ip.endsWith('.255') || ip.endsWith('.0')) continue;
    const key = ip + '|' + mac;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ ip, mac });
  }
  return rows;
}

const ciscoMacTable = (output: string): ParsedMacEntry[] => {
  const result: ParsedMacEntry[] = [];
  const seen = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    // Headings, separators and the totals line are not entries.
    if (/^-{2,}|Mac Address Table|^\s*Vlan\s+Mac Address|^\s*Vlan\s+Mac\b|Total Mac Addresses/i.test(line.trim())) continue;
    /**
     * The address is the anchor. Cisco prints it as `001b.2f3a.4c5d` (and some
     * builds as `001b.2f3a.4c5d` in a different case); HPE and others use colons
     * or dashes, and a few images print `001b2f3a4c5d`.
     */
    const macMatch = line.match(/([0-9a-f]{4}[.:-][0-9a-f]{4}[.:-][0-9a-f]{4}|[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}|[0-9a-f]{12})/i);
    if (!macMatch) continue;
    const mac = normalizeMac(macMatch[1]);
    if (!mac) continue;
    const before = line.slice(0, line.indexOf(macMatch[1]));
    const after = line.slice(line.indexOf(macMatch[1]) + macMatch[1].length);
    // The VLAN is the leading number of the row (`All` on some platforms).
    const vlanMatch = before.match(/(\d{1,4})\s*$/);
    const vlan = vlanMatch ? Number(vlanMatch[1]) : null;
    const typeMatch = after.match(/(dynamic|static|secure|self|learn|management|cpu)/i);
    const entryType: ParsedMacEntry['entryType'] = !typeMatch
      ? 'other'
      : /static/i.test(typeMatch[1])
        ? 'static'
        : /secure/i.test(typeMatch[1])
          ? 'secure'
          : /self|management|cpu/i.test(typeMatch[1])
            ? 'self'
            : /dynamic|learn/i.test(typeMatch[1])
              ? 'dynamic'
              : 'other';
    // Everything past the type is the port list: one port, several, or none.
    const portText = typeMatch ? after.slice((typeMatch.index ?? 0) + typeMatch[1].length) : after;
    const ports = portText
      .split(/[,\s]+/)
      .map((candidate) => candidate.trim())
      .filter((candidate) => candidate && MAC_PORT_PATTERN.test(candidate));
    const names = ports.length > 0 ? ports : [macEntryPort(line)].filter(Boolean);
    if (names.length === 0) {
      // A self/CPU entry has no port; it is still a row of the table, and
      // dropping it would make the count disagree with the device.
      result.push({ mac, vlanId: vlan, interfaceName: '', entryType, firstSeenAt: '', lastSeenAt: '' });
      continue;
    }
    for (const interfaceName of names) {
      const key = `${mac}|${vlan}|${interfaceName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ mac, vlanId: vlan, interfaceName, entryType, firstSeenAt: '', lastSeenAt: '' });
    }
  }
  return result;
};

/**
 * A column-per-field MAC table, as Comware and ProVision print it:
 *
 *   MAC Address      VLAN     Port              Type
 *   001b-2f3a-4c5d   10       1/0/5             Learned
 *
 * The address is the only anchor that exists on every platform, so both of these
 * use the same reader: find the address, take the numeric column before or after
 * it as the VLAN, take the last column as the type and anything port-shaped as
 * the port.
 */
const columnMacTable = (output: string): ParsedMacEntry[] => {
  const result: ParsedMacEntry[] = [];
  const seen = new Set<string>();
  /**
   * Column order is declared by the table's own heading, and the two platforms
   * disagree: Comware prints `MAC Address  VLAN  Port  Type`, ProVision prints
   * `MAC Address  Port  VLAN`. Reading the heading once is what keeps a bare
   * numeric port from being mistaken for a VLAN (which would file every address
   * under the wrong port).
   */
  let header = '';
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    if (/MAC Address/i.test(line) && /Port|VLAN/i.test(line)) {
      header = line.toLowerCase();
      continue;
    }
    if (/^\s*-{2,}|^\s*Total|^\s*----/i.test(line.trim())) continue;
    const macMatch = line.match(/([0-9a-f]{4}[.:-][0-9a-f]{4}[.:-][0-9a-f]{4}|[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}|[0-9a-f]{12})/i);
    if (!macMatch) continue;
    const mac = normalizeMac(macMatch[1]);
    if (!mac) continue;
    const rest = line.replace(macMatch[1], ' ').trim().split(/\s+/);
    /**
     * Both the VLAN and (on ProVision) the port can be a bare number, so position
     * decides: the first numeric column is the VLAN when a port-shaped column
     * follows it, otherwise the numeric column *is* the port. Guessing would put
     * every address on the wrong port, which is worse than leaving the VLAN empty.
     */
    const namedPort = rest.find((cell) => MAC_PORT_PATTERN.test(cell) && !/^\d{1,4}$/.test(cell)) ?? '';
    // The VLAN cell is the first numeric column; it is not a port candidate.
    const numeric = rest.filter((cell) => /^\d{1,4}$/.test(cell));
    const typeCell = [...rest].reverse().find((cell) => /^(learned|dynamic|static|secure|self|management|other)$/i.test(cell)) ?? '';
    let vlanCell = '';
    let portCell = namedPort;
    if (!namedPort && numeric.length > 1) {
      // The heading decides which of the two numbers is which.
      const portFirst = header.indexOf('port') >= 0 && header.indexOf('port') < header.indexOf('vlan');
      portCell = (portFirst ? numeric[0] : numeric[numeric.length - 1]) ?? '';
      vlanCell = portFirst ? numeric[1] ?? '' : numeric[0] ?? '';
    } else if (!namedPort) {
      /**
       * No named port column: the numbers are [vlan, port] when a VLAN column is
       * present (`Port 5  VLAN 10` on ProVision prints port first, so the caller
       * orders them). With two numbers the first is the VLAN only when the header
       * said so — the safest rule that does not move addresses between ports is to
       * treat the *last* number as the port and the first as the VLAN.
       */
      portCell = numeric[numeric.length - 1] ?? '';
      vlanCell = numeric.length > 1 ? numeric[0] : '';
    } else {
      vlanCell = numeric[0] ?? '';
    }
    const entryType: ParsedMacEntry['entryType'] = /static/i.test(typeCell)
      ? 'static'
      : /secure/i.test(typeCell)
        ? 'secure'
        : /self|management/i.test(typeCell)
          ? 'self'
          : /learn|dynamic/i.test(typeCell)
            ? 'dynamic'
            : 'other';
    const key = `${mac}|${vlanCell ?? ''}|${portCell}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      mac,
      vlanId: vlanCell && vlanCell !== portCell ? Number(vlanCell) : null,
      interfaceName: portCell,
      entryType,
      firstSeenAt: '',
      lastSeenAt: '',
    });
  }
  return result;
};

export const ciscoIos: Adapter = {
  id: 'cisco_ios',
  label: 'Cisco IOS / IOS-XE',
  identifyPatterns: [/Cisco IOS Software/i, /Cisco IOS XE Software/i, /^cisco\s+\S+/im],
  capabilities: new Set<Capability>([
    'identify', 'interfaces', 'interfaceStatus', 'vlans', 'runningConfig',
    'portEnable', 'portDisable', 'description', 'speed', 'duplex', 'statistics', 'macTable',
  ]),
  // Do not issue `terminal length 0` automatically. Some IOS TACACS policies reject it,
  // and the command is not required for configuration changes; readers handle pager prompts.
  prepareCommands: [],
  exitConfigCommands: ['exit', 'exit'],
  commands: {
    identify: 'show version',
    interfaces: 'show interfaces status',
    /**
     * Tried only when the primary table yields no rows. A different command and a
     * different shape, so one bad column layout cannot hide every port.
     */
    interfacesFallback: 'show ip interface brief',
    vlans: 'show vlan brief',
    stats: (name) => 'show interfaces ' + name,
    runningConfig: 'show running-config',
    macTable: 'show mac address-table',
    /**
     * IOS 12.2 and the older 12.2SE trains only know `show mac-address-table`; the
     * space-separated form arrived later and is now the documented one. Both are offered,
     * preferred order first, so one adapter serves every Catalyst in a mixed estate.
     */
    macTableAlternatives: ['show mac-address-table'],
    arpTable: 'show ip arp',
    /**
     * The cheapest command this release certainly has, for a connection test.
     *
     * `show clock` is not a valid IOS *exec* command before 15.x (it is `show clock`
     * only in configuration or on newer images), so a working session on a 12.2 box
     * answered `% Invalid input`. `show version` exists everywhere and is read-only.
     */
    probeCommand: 'show version',
  },
  parseIdentify: (output) => ({
    // The product line ('Cisco IOS Software') is not the model. The model is the
    // platform line ('cisco WS-C2960-24TC-L ...') or an explicit Model Number.
    model: (
      output.match(/^cisco\s+(\S+)\s+(?:processor|\(|\d)/m)?.[1] ??
      output.match(/^[Cc]isco\s+([A-Z][A-Z0-9-]+)\s+\(/m)?.[1] ??
      output.match(/[Mm]odel [Nn]umber\s*:\s*(\S+)/)?.[1] ??
      ''
    ).trim(),
    version: (output.match(/Version\s+([^,\s]+)/i)?.[1] ?? '').trim(),
  }),
  parseInterfaces: ciscoInterfaces,
  parseInterfacesFallback: ciscoInterfacesBrief,
  parseMacTable: ciscoMacTable,
  parseArpTable: genericArpTable,
  parseVlans: (output) => {
    // `show vlan brief`: VLAN  Name  Status  Ports...
    const result: ParsedVlan[] = [];
    const lines = output.split(/\r?\n/);
    for (const line of lines) {
      // The name column is space-padded to a fixed width, so it may be followed by
      // several spaces, or by one when the name is long.
      const match = line.match(/^(\d{1,4})\s{1,}(.*?)\s{2,}(active|act\/unsup|suspended|sus\/act-lsh|act\/lsh)(?:\s|$)/i);
      if (!match) continue;
      const id = Number(match[1]);
      // 1002-1005 are the fixed defaults (fddi/trnet/token-ring); an operator
      // cannot change them and they are not part of this switch's VLAN plan.
      if (!Number.isInteger(id) || id < 1 || id > 4094 || (id >= 1002 && id <= 1005)) continue;
      result.push({
        vlanId: id,
        name: match[2] ?? '',
        status: /act/i.test(match[3]) ? 'active' : 'suspended',
      });
    }
    return result;
  },
  parseStats: (output) => {
    if (!output.trim()) return { ...emptyStats };
    const number = (pattern: RegExp): number | null => {
      const match = output.match(pattern);
      return match ? Number(match[1]) : null;
    };
    return {
      rxBytes: number(/^\s*(\d+)\s+bytes\b/m) ?? number(/(\d+) bytes input/i),
      txBytes: number(/(\d+) bytes output/i),
      rxPackets: number(/(\d+) packets input/i),
      txPackets: number(/(\d+) packets output/i),
      rxErrors: number(/(\d+) input errors/i),
      txErrors: number(/(\d+) output errors/i),
      rxDiscards: number(/(\d+) input discards/i) ?? number(/(\d+) ignored/i),
      txDiscards: number(/(\d+) output discards/i),
    };
  },
  buildPortCommands: (name, setting) => {
    const enter = ['configure terminal', 'interface ' + name];
    // `exit` is permitted by the reported TACACS policy where `end` is denied.
    // Two levels are required: interface configuration, then global configuration.
    const leave = ['exit', 'exit'];
    switch (setting.kind) {
      case 'enable': return [...enter, 'no shutdown', ...leave];
      case 'disable': return [...enter, 'shutdown', ...leave];
      case 'description': return [...enter, 'description ' + setting.value, ...leave];
      case 'speed': return [...enter, 'speed ' + setting.value, ...leave];
      case 'duplex': return [...enter, 'duplex ' + setting.value, ...leave];
      case 'vlan': return [...enter, 'switchport access vlan ' + setting.value, ...leave];
      default: return [];
    }
  },
  verifyCommand: (name) => 'show interfaces status | include ' + name,
  /**
   * VLAN creation and removal on IOS.
   *
   * `name` overwrites whatever name the VLAN had, so create and rename are one
   * command; `no vlan` removes it. IOS-XE inherits this unchanged.
   */
  buildVlanCommands: (change) => {
    switch (change.kind) {
      case 'create':
      case 'rename':
        return ['configure terminal', `vlan ${change.vlanId}`, `name ${change.name}`, 'exit', 'end'];
      case 'delete':
        return ['configure terminal', `no vlan ${change.vlanId}`, 'end'];
      default:
        return [];
    }
  },
  errorPatterns: [...genericErrorPatterns, /^%\s*Invalid input/m],
};

/* -------------------------------------------------------------- Cisco IOS-XE */

export const ciscoIosxe: Adapter = {
  ...ciscoIos,
  id: 'cisco_iosxe',
  label: 'Cisco IOS-XE',
  // IOS-XE must not claim a plain IOS banner: the two differ in what they expose.
  identifyPatterns: [/Cisco IOS XE Software/i, /IOS-XE/i],
  capabilities: new Set<Capability>([...ciscoIos.capabilities, 'poe']),
  buildPortCommands: (name, setting) => {
    // PoE is the only capability IOS-XE adds over plain IOS here.
    if (setting.kind === 'poe') {
      return ['configure terminal', 'interface ' + name, setting.value === 'enable' ? 'power inline auto' : 'power inline never', 'exit', 'exit'];
    }
    return ciscoIos.buildPortCommands ? ciscoIos.buildPortCommands(name, setting) : [];
  },
};

/* ------------------------------------------------------------- HPE Comware */

const comwareInterfaces = (output: string): ParsedInterface[] => {
  // `display interface brief`:
  // Interface            Link Speed   Duplex Type PVID Description
  const result: ParsedInterface[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^(\S+)\s+(UP|DOWN|ADM|DOWN\*|up|down)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\d+)\s*(.*)$/);
    if (!match) continue;
    const name = match[1];
    const link = match[2].toUpperCase();
    const speed = Number(String(match[3]).replace(/\D+$/, ''));
    const duplex = match[4].toLowerCase();
    const vlan = Number(match[6]);
    result.push({
      name,
      portIndex: detectIndex(name, result.length + 1),
      description: (match[7] ?? '').trim(),
      adminStatus: link.startsWith('ADM') ? 'down' : 'up',
      operStatus: link === 'UP' ? 'up' : 'down',
      vlanId: Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094 ? vlan : null,
      speedMbps: Number.isFinite(speed) && speed > 0 ? speed : null,
      duplex: duplex.startsWith('full') ? 'full' : duplex.startsWith('half') ? 'half' : duplex.startsWith('auto') ? 'auto' : '',
      poeSupported: false,
      poeEnabled: false,
      poePowerMw: null,
      lastStatusChange: '',
    });
  }
  return result;
};

export const hpComware: Adapter = {
  id: 'hp_comware',
  label: 'HPE Comware (H3C)',
  identifyPatterns: [/Comware Software/i, /HPE Comware/i, /H3C Comware/i],
  capabilities: new Set<Capability>([
    'identify', 'interfaces', 'interfaceStatus', 'vlans', 'runningConfig',
    'portEnable', 'portDisable', 'description', 'speed', 'duplex', 'statistics', 'macTable',
  ]),
  prepareCommands: ['screen-length disable'],
  exitConfigCommands: ['quit', 'quit'],
  commands: {
    identify: 'display version',
    interfaces: 'display interface brief',
    vlans: 'display vlan brief',
    stats: (name) => 'display interface ' + name,
    runningConfig: 'display current-configuration',
    // Advertised before it existed; the capability chip was green and nothing
    // could ever fill it. `display mac-address` prints the same five columns in a
    // different order, which the shared parser handles.
    macTable: 'display mac-address',
  },
  parseIdentify: (output) => ({
    model: (output.match(/(?:HPE|H3C)\s+(?:Comware\s+)?(?:Software[^\n]*\n[^\n]*)?$/m) ? '' : '').trim()
      || (output.match(/^\s*(\S+\d\S*)\s+\S*\s*\n(?:HPE|H3C)/m)?.[1] ?? '').trim(),
    version: (output.match(/Comware Software, Version\s+([^\s,]+)/i)?.[1] ?? '').trim(),
  }),
  parseInterfaces: comwareInterfaces,
  parseMacTable: columnMacTable,
  buildVlanCommands: (change) => {
    switch (change.kind) {
      case 'create':
      case 'rename':
        return ['system-view', `vlan ${change.vlanId}`, `name ${change.name}`, 'quit', 'quit'];
      case 'delete':
        return ['system-view', `undo vlan ${change.vlanId}`, 'quit'];
      default:
        return [];
    }
  },
  parseVlans: (output) => {
    // `display vlan brief` prints a table of VLAN ID / Name, then the IDs.
    const result: ParsedVlan[] = [];
    for (const line of output.split(/\r?\n/)) {
      const match = line.match(/^(\d{1,4})\s+(\S+)?\s+(active|inactive)/i);
      if (match) {
        const id = Number(match[1]);
        if (!Number.isInteger(id) || id < 1 || id > 4094) continue;
        result.push({ vlanId: id, name: match[2] ?? '', status: /active/i.test(match[3]) ? 'active' : 'suspended' });
        continue;
      }
      const bracketed = line.match(/^(?:VLAN|Vlan)?\s*(\d{1,4})\s+(?:VLAN|Vlan)\s+(\d{1,4})/);
      if (bracketed) {
        const id = Number(bracketed[1]);
        if (Number.isInteger(id) && id >= 1 && id <= 4094 && !result.some((entry) => entry.vlanId === id)) {
          result.push({ vlanId: id, name: '', status: 'active' });
        }
      }
    }
    return result;
  },
  parseStats: (output) => ({
    rxBytes: Number(output.match(/(\d+) bytes\s*\n?/i)?.[1] ?? NaN) || null,
    txBytes: null,
    rxPackets: Number(output.match(/Input.*?(\d+) packets?/is)?.[1] ?? NaN) || null,
    txPackets: Number(output.match(/Output.*?(\d+) packets?/is)?.[1] ?? NaN) || null,
    rxErrors: Number(output.match(/(\d+) input errors/i)?.[1] ?? NaN) || null,
    txErrors: Number(output.match(/(\d+) output errors/i)?.[1] ?? NaN) || null,
    rxDiscards: null,
    txDiscards: null,
  }),
  buildPortCommands: (name, setting) => {
    // Comware enters system view, then interface view.
    const enter = ['system-view', 'interface ' + name];
    const leave = ['quit', 'quit'];
    switch (setting.kind) {
      case 'enable': return [...enter, 'undo shutdown', ...leave];
      case 'disable': return [...enter, 'shutdown', ...leave];
      case 'description': return [...enter, 'description ' + setting.value, ...leave];
      case 'speed': return [...enter, 'speed ' + setting.value, ...leave];
      case 'duplex': return [...enter, 'duplex ' + setting.value, ...leave];
      case 'vlan': return [...enter, 'port access vlan ' + setting.value, ...leave];
      default: return [];
    }
  },
  verifyCommand: (name) => 'display interface brief | include ' + name,
  errorPatterns: [...genericErrorPatterns, /^\s*\^\s*$/m, /Unrecognized command/i],
};

/* -------------------------------------------------------------- HP ProCurve */

export const hpProcurve: Adapter = {
  id: 'hp_procurve',
  label: 'HP ProCurve (ProVision)',
  identifyPatterns: [/HP\s+ProCurve/i, /ProCurve\s+Switch/i, /Hewlett-Packard.*ProCurve/i],
  capabilities: new Set<Capability>([
    'identify', 'interfaces', 'interfaceStatus', 'vlans', 'runningConfig',
    'portEnable', 'portDisable', 'description', 'speed', 'duplex', 'statistics', 'macTable',
  ]),
  prepareCommands: ['no page'],
  exitConfigCommands: ['exit'],
  commands: {
    identify: 'show version',
    interfaces: 'show interfaces brief',
    vlans: 'show vlans',
    stats: (name) => 'show interfaces ' + name,
    runningConfig: 'show running-config',
    macTable: 'show mac-address',
  },
  parseIdentify: (output) => ({
    model: (output.match(/ProCurve\s+(\S+)/i)?.[1] ?? '').trim(),
    version: (output.match(/Revision\s+([^,\s]+)/i)?.[1] ?? '').trim(),
  }),
  parseInterfaces: (output) => {
    // `show interfaces brief` prints one row per port after a dashed rule:
    //   Port | Intrusion Alert | Enabled | Status | Mode | MDI | Flow | Bcast
    const result: ParsedInterface[] = [];
    for (const line of output.split(/\r?\n/)) {
      const match = line.match(/^\s*(\d+|\S+\d\S*)\s*\|\s*(?:Yes|No)\s+(Yes|No)\s+(Up|Down|Disabled)\s+(\S+)/i);
      if (!match) continue;
      const status = match[3].toLowerCase();
      result.push({
        name: match[1],
        portIndex: detectIndex(match[1], result.length + 1),
        description: '',
        // `Enabled` is the administrative column, `Status` the link column.
        adminStatus: match[2].toLowerCase() === 'yes' ? 'up' : 'down',
        operStatus: status === 'up' ? 'up' : 'down',
        vlanId: null,
        speedMbps: parseSpeedMbps(match[4]),
        duplex: /fdx|full/i.test(match[4]) ? 'full' : /hdx|half/i.test(match[4]) ? 'half' : '',
        poeSupported: false,
        poeEnabled: false,
        poePowerMw: null,
        lastStatusChange: '',
      });
    }
    return result;
  },
  parseMacTable: columnMacTable,
  parseVlans: (output) => {
    const result: ParsedVlan[] = [];
    for (const line of output.split(/\r?\n/)) {
      // `show vlans`: VLAN ID : 1 / Name : DEFAULT_VLAN / Status : Port-based
      const idLine = line.match(/VLAN\s+ID\s*:\s*(\d{1,4})/i);
      if (idLine) {
        const id = Number(idLine[1]);
        if (Number.isInteger(id) && id >= 1 && id <= 4094 && !result.some((entry) => entry.vlanId === id)) {
          result.push({ vlanId: id, name: '', status: 'active' });
        }
        continue;
      }
      const nameLine = line.match(/^\s*Name\s*:\s*(\S+)/i);
      if (nameLine && result.length > 0 && !result[result.length - 1].name) {
        result[result.length - 1].name = nameLine[1];
      }
    }
    return result;
  },
  parseStats: (output) => ({
    rxBytes: Number(output.match(/Bytes Rx\s*:\s*(\d+)/i)?.[1] ?? NaN) || null,
    txBytes: Number(output.match(/Bytes Tx\s*:\s*(\d+)/i)?.[1] ?? NaN) || null,
    rxPackets: Number(output.match(/Unicast Rx\s*:\s*(\d+)/i)?.[1] ?? NaN) || null,
    txPackets: Number(output.match(/Unicast Tx\s*:\s*(\d+)/i)?.[1] ?? NaN) || null,
    rxErrors: Number(output.match(/FCS Rx\s*:\s*(\d+)/i)?.[1] ?? NaN) || null,
    txErrors: Number(output.match(/Collision Tx\s*:\s*(\d+)/i)?.[1] ?? NaN) || null,
    rxDiscards: null,
    txDiscards: null,
  }),
  buildPortCommands: (name, setting) => {
    // ProCurve has no interface sub-mode; the commands take the port directly.
    switch (setting.kind) {
      case 'enable': return ['interface ' + name, 'enable', 'exit'];
      case 'disable': return ['interface ' + name, 'disable', 'exit'];
      case 'description': return ['interface ' + name, 'name "' + setting.value.replace(/"/g, '') + '"', 'exit'];
      case 'speed': return ['interface ' + name, 'speed ' + setting.value, 'exit'];
      case 'duplex': return ['interface ' + name, 'duplex ' + setting.value, 'exit'];
      case 'vlan': return ['vlan ' + setting.value, 'untagged ' + name, 'exit'];
      default: return [];
    }
  },
  verifyCommand: (name) => 'show interfaces brief ' + name,
  errorPatterns: [...genericErrorPatterns, /Invalid input/i, /Unrecognized/i],
};

/* ------------------------------------------------------------------- Aruba OS */

export const arubaOs: Adapter = {
  ...hpProcurve,
  id: 'aruba_os',
  label: 'ArubaOS-Switch',
  identifyPatterns: [/ArubaOS/i, /Aruba\s+\d{4}/i, /HPE Aruba/i],
  capabilities: new Set<Capability>([...hpProcurve.capabilities, 'poe']),
  buildPortCommands: (name, setting) => {
    if (setting.kind === 'poe') {
      return ['interface ' + name, setting.value === 'enable' ? 'power-over-ethernet' : 'no power-over-ethernet', 'exit'];
    }
    return hpProcurve.buildPortCommands ? hpProcurve.buildPortCommands(name, setting) : [];
  },
};

/* ---------------------------------------------------------- MikroTik RouterOS */

/** RouterOS names ports `ether1`, and its tables are column-aligned without separators. */
export function parseRouterOsInterfaces(output: string): ParsedInterface[] {
  const result: ParsedInterface[] = [];
  // The `Flags:` legend lists one-letter flags; `R` in the flags column means running.
  for (const line of output.split(/\r?\n/)) {
    // The row starts with the index, then an optional flags column, then the name.
    const match = line.match(/^\s*\d+\s+([A-Z]+)?\s*(ether\d+|sfp\d+|wlan\d+|bridge\d+|bonding\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(\S*)/);
    if (!match) continue;
    const flags = (match[1] ?? '').trim();
    const name = match[2];
    if (name.startsWith('bridge') || name.startsWith('bonding')) continue;
    const running = flags.includes('R');
    const disabled = flags.includes('X');
    // Columns after the name are MTU, MAC, ARP, then the negotiated rate.
    const speedToken = match[6] ?? '';
    result.push({
      name,
      portIndex: detectIndex(name, result.length + 1),
      description: '',
      adminStatus: disabled ? 'down' : 'up',
      operStatus: running ? 'up' : 'down',
      vlanId: null,
      speedMbps: parseSpeedMbps(speedToken),
      duplex: '',
      poeSupported: false,
      poeEnabled: false,
      poePowerMw: null,
      lastStatusChange: '',
    });
  }
  return result;
}

export const mikrotikRouterOs: Adapter = {
  id: 'mikrotik_routeros',
  label: 'MikroTik RouterOS',
  identifyPatterns: [/RouterOS/i, /MikroTik/i],
  capabilities: new Set<Capability>([
    'identify', 'interfaces', 'interfaceStatus', 'vlans', 'runningConfig',
    'portEnable', 'portDisable', 'description', 'speed', 'statistics',
  ]),
  prepareCommands: [],
  exitConfigCommands: [],
  commands: {
    identify: '/system resource print',
    interfaces: '/interface ethernet print detail',
    vlans: '/interface vlan print',
    stats: (name) => '/interface ethernet print stats where name=' + name,
    runningConfig: '/export',
  },
  parseIdentify: (output) => ({
    model: (output.match(/board-name:\s*(.+)/i)?.[1] ?? '').trim(),
    version: (output.match(/version:\s*(\S+)/i)?.[1] ?? '').trim(),
  }),
  parseInterfaces: parseRouterOsInterfaces,
  parseVlans: (output) => {
    const result: ParsedVlan[] = [];
    for (const line of output.split(/\r?\n/)) {
      const match = line.match(/\bvlan-id=(\d{1,4})/i) ?? line.match(/^\s*\d+\s+\S+\s+(\d{1,4})\s/);
      if (!match) continue;
      const id = Number(match[1]);
      if (!Number.isInteger(id) || id < 1 || id > 4094) continue;
      if (result.some((entry) => entry.vlanId === id)) continue;
      result.push({ vlanId: id, name: (line.match(/name="([^"]+)"/i)?.[1] ?? ''), status: 'active' });
    }
    return result;
  },
  parseStats: (output) => ({
    rxBytes: Number(output.match(/rx-byte:\s*(\d+)/i)?.[1] ?? NaN) || null,
    txBytes: Number(output.match(/tx-byte:\s*(\d+)/i)?.[1] ?? NaN) || null,
    rxPackets: Number(output.match(/rx-packet:\s*(\d+)/i)?.[1] ?? NaN) || null,
    txPackets: Number(output.match(/tx-packet:\s*(\d+)/i)?.[1] ?? NaN) || null,
    rxErrors: null,
    txErrors: null,
    rxDiscards: Number(output.match(/rx-drop:\s*(\d+)/i)?.[1] ?? NaN) || null,
    txDiscards: Number(output.match(/tx-drop:\s*(\d+)/i)?.[1] ?? NaN) || null,
  }),
  buildPortCommands: (name, setting) => {
    // RouterOS uses an imperative path, not an interactive sub-mode.
    switch (setting.kind) {
      case 'enable': return ['/interface ethernet enable ' + name];
      case 'disable': return ['/interface ethernet disable ' + name];
      case 'description': return ['/interface ethernet set ' + name + ' comment="' + setting.value.replace(/"/g, '') + '"'];
      case 'speed': return ['/interface ethernet set ' + name + ' speed=' + setting.value];
      default: return [];
    }
  },
  verifyCommand: (name) => '/interface ethernet print detail where name=' + name,
  errorPatterns: [...genericErrorPatterns, /bad command name/i, /expected command suffix/i],
};

/* --------------------------------------------------------------------- generic */

/**
 * Parses an interface table without knowing the vendor.
 *
 * This matters more than it looks. When detection fails, the operator is left
 * with a read-only adapter that used to read *nothing* — a switch whose ports
 * were plainly visible in a terminal was reported as having no interfaces at all.
 * A generic adapter can still read the standard MIB-II text: every CLI spells its
 * port table differently but they share a shape, a row that starts with an
 * interface name and carries a link state.
 *
 * Only the facts that are unambiguous are taken: the name, whether it is up, and
 * an optional VLAN or speed. Everything else is left for a real adapter, because
 * guessing a write is worse than not offering one.
 */
const LINK_UP = /\b(up|connected|forwarding|up\s*\/\s*up)\b/i;
const LINK_DOWN = /\b(down|disconnected|notconnect|inactive|err-disabled|blocking)\b/i;

export const genericInterfaces = (output: string): ParsedInterface[] => {
  const result: ParsedInterface[] = [];
  const lines = output.split(/\r?\n/);
  for (const raw of lines) {
    // Strip a leading index column ("1/0/1  up  ...") only when what follows looks
    // like an interface name, so a data row is not mistaken for a header.
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    // Two shapes: a named interface ("Gi1/0/1", "GE1/0/1", "eth0"), or a bare port
    // number as used by ProCurve/Aruba "Port Status" tables. For the bare number the
    // rest of the row must still carry a link state, which the check below enforces.
    const match =
      line.match(/^\s*((?:Gi|Fa|Te|Fo|Et|Eth|GE|XGE|eth|ge-|xe-|ae|Port)[\w\/.:\-]*)\s+(.*)$/) ??
      line.match(/^\s*(\d{1,4})\s+(\S.*)$/);
    if (!match) continue;
    const name = match[1];
    if (!/[0-9]/.test(name)) continue;
    const rest = match[2];
    let status: 'up' | 'down' = 'down';
    if (LINK_UP.test(rest) && !LINK_DOWN.test(rest)) status = 'up';
    else if (LINK_DOWN.test(rest)) status = 'down';
    else continue; // no recognisable link state: not a port row
    // VLAN: an explicit "vlan 10" label, or the bare numbered column a Cisco-style
    // `Port  Name  Status  Vlan  Duplex  Speed` table puts right after the state.
    const vlan =
      rest.match(/\bvlan\s*(\d{1,4})\b/i)?.[1] ??
      rest.match(/\b(?:up|down|connected|notconnect|forwarding|disabled)\s+(\d{1,4})\s+(?:a-|auto|full|half|\d)/i)?.[1];
    // Speed, in Mbps. "1000" and "a-1000" are already Mbps; "1G" is not. The bare
    // number is only taken when it is a real link speed, so a VLAN column cannot
    // masquerade as one.
    const speedGig = rest.match(/\b(\d{1,3})\s*(?:G|g)(?:bps|FDx|HDx)?\b/)?.[1];
    const speedBare = rest.match(/\ba-(\d{2,5})\b/)?.[1] ?? rest.match(/\b(10|100|1000|2500|5000|10000|25000|40000|100000)\b/)?.[1];
    const speedMbps = speedGig ? Number(speedGig) * 1000 : speedBare ? Number(speedBare) : null;
    if (result.some((entry) => entry.name === name)) continue;
    result.push({
      name,
      portIndex: result.length + 1,
      description: '',
      adminStatus: status,
      operStatus: status,
      vlanId: vlan ? Number(vlan) : null,
      speedMbps,
      duplex: '',
      poeSupported: false,
      poeEnabled: false,
      poePowerMw: null,
      lastStatusChange: '',
    });
  }
  return result;
};

/**
 * Nothing is *claimed* for an unknown vendor: no write capability is advertised,
 * so the UI cannot offer a command that was never verified for this device. It
 * still *reads*, because a read that returns nothing helps nobody — and the
 * operator can then set the vendor explicitly once they see the banner.
 */
export const genericAdapter: Adapter = {
  id: 'generic',
  label: 'Generic (read-only)',
  identifyPatterns: [/.*/],
  capabilities: new Set<Capability>(['identify', 'interfaces', 'interfaceStatus', 'runningConfig']),
  prepareCommands: [],
  exitConfigCommands: [],
  commands: {
    identify: 'show version',
    // Every family has one of these; the first that answers wins because a
    // rejected command is filtered by errorPatterns.
    interfaces: 'show interfaces status',
    runningConfig: 'show running-config',
  },
  parseIdentify: (output) => {
    const platform = output.match(/^[Cc]isco\s+([A-Z][A-Z0-9-]+)\s+\(/m);
    const modelNumber = output.match(/[Mm]odel\s*(?:[Nn]umber)?\s*[:=]\s*(\S+)/);
    const version = output.match(/[Vv]ersion\s+([^,\s]+)/);
    return {
      model: platform?.[1] ?? modelNumber?.[1] ?? '',
      version: (version?.[1] ?? '').trim(),
    };
  },
  parseInterfaces: genericInterfaces,
  errorPatterns: [...genericErrorPatterns],
};

export const ADAPTERS: Partial<Record<VendorId, Adapter>> = {
  cisco_iosxe: ciscoIosxe,
};

/** This deployment uses Cisco IOS-XE only. Old inventory values cannot select another command set. */
export function adapterFor(_vendor: string): Adapter {
  return ciscoIosxe;
}

/** A non-IOS-XE banner is never assigned another vendor's command set. */
export function detectAdapter(banner: string): Adapter {
  return ciscoIosxe.identifyPatterns.some((pattern) => pattern.test(banner)) ? ciscoIosxe : genericAdapter;
}

/** True when the CLI output contains a rejection for the vendor. */
/**
 * Run the first command of a candidate list that the device accepts.
 *
 * An old IOS rejects a command it does not know with `% Invalid input` (or
 * `% Unrecognized command`), which is caught by `commandFailed`; anything else — a table,
 * an empty answer, a prompt — is accepted. The command that worked is returned with the
 * output so it can be recorded in the read's result and shown to the operator: a read that
 * silently used `show mac-address-table` on one switch and `show mac address-table` on
 * another is a read nobody can reproduce.
 */
export async function runFirstAccepted(
  session: { exec: (command: string, timeoutMs?: number) => Promise<{ output: string }> },
  commands: (string | undefined)[],
  adapter: Adapter,
  timeoutMs?: number,
): Promise<{ command: string; output: string } | null> {
  for (const command of commands) {
    if (!command) continue;
    const { output } = await session.exec(command, timeoutMs);
    if (!commandFailed(output, adapter)) return { command, output };
  }
  return null;
}

export function commandFailed(output: string, adapter: Adapter): boolean {
  return adapter.errorPatterns.some((pattern) => pattern.test(output));
}

export function capabilitiesOf(adapter: Adapter): Record<Capability, boolean> {
  const result = {} as Record<Capability, boolean>;
  for (const capability of ALL_CAPABILITIES) result[capability] = adapter.capabilities.has(capability);
  return result;
}
