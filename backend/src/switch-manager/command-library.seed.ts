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

/**
 * Shipped command library.
 *
 * Every entry is a command the adapters in this build know how to read or have a
 * template for; nothing is included "because a switch might accept it". Entries
 * whose output this build cannot parse are still listed, because an operator can
 * read raw output, but they are marked read-only and are never used to change
 * state.
 */
const LIBRARY: SeedCommand[] = [
  // ---------------------------------------------------------- every vendor
  { vendor: 'generic', category: 'Session', title: 'Terminal length off', command: 'terminal length 0', description: 'Stop the CLI paging output.' },
  { vendor: 'generic', category: 'Diagnostics', title: 'Ping', command: 'ping 8.8.8.8', description: 'Check reachability from the device.' },

  // ------------------------------------------------------------ Cisco IOS
  { vendor: 'cisco_ios', category: 'Inventory', title: 'Version', command: 'show version', description: 'Model, IOS version and uptime.' },
  { vendor: 'cisco_ios', category: 'Inventory', title: 'Interface status', command: 'show interfaces status', description: 'Per-port link, VLAN, speed and duplex.' },
  { vendor: 'cisco_ios', category: 'Inventory', title: 'VLANs', command: 'show vlan brief', description: 'VLAN ids, names and member ports.' },
  { vendor: 'cisco_ios', category: 'Inventory', title: 'MAC address table', command: 'show mac address-table', description: 'Learned MACs per port.' },
  { vendor: 'cisco_ios', category: 'Diagnostics', title: 'Interface counters', command: 'show interfaces counters errors', description: 'Error counters per port.' },
  { vendor: 'cisco_ios', category: 'Power', title: 'Power over Ethernet', command: 'show power inline', description: 'PoE budget and per-port draw.' },
  { vendor: 'cisco_ios', category: 'Configuration', title: 'Running configuration', command: 'show running-config', description: 'The active configuration.' },
  { vendor: 'cisco_ios', category: 'Configuration', title: 'Save configuration', command: 'write memory', description: 'Persist the running configuration.', mutating: true },
  { vendor: 'cisco_ios', category: 'Logs', title: 'Recent log', command: 'show logging | last 50', description: 'The most recent syslog lines.' },

  // ------------------------------------------------------- Cisco IOS-XE
  { vendor: 'cisco_iosxe', category: 'Inventory', title: 'Version', command: 'show version', description: 'Model, IOS-XE version and uptime.' },
  { vendor: 'cisco_iosxe', category: 'Inventory', title: 'Interface status', command: 'show interfaces status', description: 'Per-port link, VLAN, speed and duplex.' },
  { vendor: 'cisco_iosxe', category: 'Inventory', title: 'VLANs', command: 'show vlan brief', description: 'VLAN ids, names and member ports.' },
  { vendor: 'cisco_iosxe', category: 'Power', title: 'Power over Ethernet', command: 'show power inline', description: 'PoE budget and per-port draw.' },
  { vendor: 'cisco_iosxe', category: 'Configuration', title: 'Running configuration', command: 'show running-config', description: 'The active configuration.' },

  // ----------------------------------------------------------- Comware
  { vendor: 'hp_comware', category: 'Inventory', title: 'Version', command: 'display version', description: 'Model and Comware version.' },
  { vendor: 'hp_comware', category: 'Inventory', title: 'Interface brief', command: 'display interface brief', description: 'Per-port link, speed, duplex and PVID.' },
  { vendor: 'hp_comware', category: 'Inventory', title: 'VLANs', command: 'display vlan brief', description: 'VLAN ids, names and members.' },
  { vendor: 'hp_comware', category: 'Configuration', title: 'Current configuration', command: 'display current-configuration', description: 'The active configuration.' },
  { vendor: 'hp_comware', category: 'Diagnostics', title: 'MAC address table', command: 'display mac-address', description: 'Learned MACs per port.' },

  // ---------------------------------------------------------- ProCurve
  { vendor: 'hp_procurve', category: 'Inventory', title: 'Version', command: 'show version', description: 'Model and firmware revision.' },
  { vendor: 'hp_procurve', category: 'Inventory', title: 'Interface brief', command: 'show interfaces brief', description: 'Per-port link and mode.' },
  { vendor: 'hp_procurve', category: 'Inventory', title: 'VLANs', command: 'show vlans', description: 'VLAN ids, names and ports.' },
  { vendor: 'hp_procurve', category: 'Configuration', title: 'Running configuration', command: 'show running-config', description: 'The active configuration.' },
  { vendor: 'hp_procurve', category: 'Diagnostics', title: 'MAC address table', command: 'show mac-address', description: 'Learned MACs per port.' },

  // ------------------------------------------------------------- ArubaOS
  { vendor: 'aruba_os', category: 'Inventory', title: 'Version', command: 'show version', description: 'Model and ArubaOS version.' },
  { vendor: 'aruba_os', category: 'Inventory', title: 'Interface brief', command: 'show interfaces brief', description: 'Per-port link and mode.' },
  { vendor: 'aruba_os', category: 'Inventory', title: 'VLANs', command: 'show vlans', description: 'VLAN ids, names and ports.' },
  { vendor: 'aruba_os', category: 'Power', title: 'Power over Ethernet', command: 'show power-over-ethernet brief', description: 'PoE budget and per-port draw.' },

  // ------------------------------------------------------------ RouterOS
  { vendor: 'mikrotik_routeros', category: 'Inventory', title: 'Resources', command: '/system resource print', description: 'Board, version and uptime.' },
  { vendor: 'mikrotik_routeros', category: 'Inventory', title: 'Ethernet ports', command: '/interface ethernet print detail', description: 'Per-port state and speed.' },
  { vendor: 'mikrotik_routeros', category: 'Inventory', title: 'VLANs', command: '/interface vlan print', description: 'VLAN interfaces.' },
  { vendor: 'mikrotik_routeros', category: 'Configuration', title: 'Export', command: '/export', description: 'The full configuration export.' },
  { vendor: 'mikrotik_routeros', category: 'Diagnostics', title: 'Neighbours', command: '/ip neighbor print', description: 'Devices seen by discovery protocols.' },
];

@Injectable()
export class CommandLibrarySeeder implements OnModuleInit {
  private readonly logger = new Logger('CommandLibrary');
  constructor(private readonly db: DatabaseService) {}

  onModuleInit(): void {
    const existing = this.db.connection.prepare("SELECT COUNT(*) AS count FROM command_library WHERE source = 'builtin'").get() as {
      count: number;
    };
    if (existing.count >= LIBRARY.length) return;
    const insert = this.db.connection.prepare(
      `INSERT INTO command_library (id, vendor, category, title, command, description, mutating, source)
       VALUES (?,?,?,?,?,?,?,'builtin')`,
    );
    this.db.connection.transaction(() => {
      // Only the shipped set is rewritten; operator entries are untouched.
      this.db.connection.prepare("DELETE FROM command_library WHERE source = 'builtin'").run();
      for (const entry of LIBRARY) {
        insert.run(randomUUID(), entry.vendor, entry.category, entry.title, entry.command, entry.description, entry.mutating ? 1 : 0);
      }
    })();
    this.logger.log(`Seeded ${LIBRARY.length} built-in commands.`);
  }
}
