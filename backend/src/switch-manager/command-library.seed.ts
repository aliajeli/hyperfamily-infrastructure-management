import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';

type SeedCommand = {
  vendor: string;
  category: string;
  title: string;
  command: string;
  description: string;
  mutating?: boolean;
};

/** Built-in commands for the only supported switch platform: Cisco IOS-XE. */
const LIBRARY: SeedCommand[] = [
  { vendor: 'cisco_iosxe', category: 'Session', title: 'Disable CLI paging', command: 'terminal length 0', description: 'Stop paginated CLI output.' },
  { vendor: 'cisco_iosxe', category: 'Inventory', title: 'Version and platform', command: 'show version', description: 'IOS-XE version, hardware model and uptime.' },
  { vendor: 'cisco_iosxe', category: 'Inventory', title: 'Interface status', command: 'show interfaces status', description: 'Per-port link, VLAN, speed and duplex.' },
  { vendor: 'cisco_iosxe', category: 'Inventory', title: 'Switchport details', command: 'show interfaces switchport', description: 'Access/trunk mode, native, allowed and voice VLANs.' },
  { vendor: 'cisco_iosxe', category: 'Inventory', title: 'Err-disabled ports', command: 'show interfaces status err-disabled', description: 'Ports disabled by a protection or policy mechanism and their reasons.' },
  { vendor: 'cisco_iosxe', category: 'Inventory', title: 'VLANs', command: 'show vlan brief', description: 'VLAN ids, names and member ports.' },
  { vendor: 'cisco_iosxe', category: 'Inventory', title: 'MAC address table', command: 'show mac address-table', description: 'Learned MAC addresses per VLAN and port.' },
  { vendor: 'cisco_iosxe', category: 'Diagnostics', title: 'Interface error counters', command: 'show interfaces counters errors', description: 'Receive and transmit errors by interface.' },
  { vendor: 'cisco_iosxe', category: 'Diagnostics', title: 'CDP neighbours', command: 'show cdp neighbors detail', description: 'Cisco neighbour identity and connected local/remote ports.' },
  { vendor: 'cisco_iosxe', category: 'Diagnostics', title: 'LLDP neighbours', command: 'show lldp neighbors detail', description: 'LLDP neighbour identity and connected local/remote ports.' },
  { vendor: 'cisco_iosxe', category: 'Power', title: 'Power over Ethernet', command: 'show power inline', description: 'PoE budget and per-port power status.' },
  { vendor: 'cisco_iosxe', category: 'Configuration', title: 'Running configuration', command: 'show running-config', description: 'The active configuration; read-only.' },
  { vendor: 'cisco_iosxe', category: 'Configuration', title: 'Save configuration', command: 'write memory', description: 'Persist the running configuration.', mutating: true },
  { vendor: 'cisco_iosxe', category: 'Logs', title: 'Recent log', command: 'show logging | last 50', description: 'The latest 50 syslog lines.' },
];

@Injectable()
export class CommandLibrarySeeder implements OnModuleInit {
  private readonly logger = new Logger('CommandLibrary');
  constructor(private readonly db: DatabaseService) {}

  onModuleInit(): void {
    const existing = this.db.connection.prepare(
      "SELECT COUNT(*) AS count, " +
      "SUM(CASE WHEN vendor <> 'cisco_iosxe' THEN 1 ELSE 0 END) AS legacy_count " +
      "FROM command_library WHERE source = 'builtin'",
    ).get() as { count: number; legacy_count: number | null };
    if (existing.count === LIBRARY.length && Number(existing.legacy_count ?? 0) === 0) return;

    const insert = this.db.connection.prepare(
      \`INSERT INTO command_library (id, vendor, category, title, command, description, mutating, source)
       VALUES (?,?,?,?,?,?,?,'builtin')\`,
    );
    this.db.connection.transaction(() => {
      // Only shipped entries are reconciled. Operator-created snippets are preserved.
      this.db.connection.prepare("DELETE FROM command_library WHERE source = 'builtin'").run();
      for (const entry of LIBRARY) {
        insert.run(
          randomUUID(),
          entry.vendor,
          entry.category,
          entry.title,
          entry.command,
          entry.description,
          entry.mutating ? 1 : 0,
        );
      }
    })();
    this.logger.log(\`Reconciled \${LIBRARY.length} built-in Cisco IOS-XE commands.\`);
  }
}
