import type { IpBinding, ManagedInterface } from './api';

/**
 * The address to print for a port, and where it came from.
 *
 * Reported (round 17): the **Port IP** field in the details pop-up was always empty. It
 * read only the operator's typed note, which is not where addresses live — the read
 * stores what the switch, the sweep or the camera inventory reported. This is the one
 * function that decides the answer, so the map, the pop-up and the tests cannot drift:
 *
 *   1. a typed address wins: it is a decision, and a decision outranks an observation;
 *   2. then an address the last read learned, which travels with the interface row;
 *   3. then the stored bindings for this interface, which is the same data read fresh
 *      when the pop-up was opened later than the page.
 *
 * `null` when there is no address. Callers print a dash; nothing is invented.
 */
export function primaryAddressOf(
  entry: Pick<ManagedInterface, 'manual' | 'addresses'>,
  resolved: IpBinding[] = [],
): { ip: string; source: string; label: string } | null {
  if (entry.manual?.ip_address) return { ip: entry.manual.ip_address, source: 'manual', label: '' };
  const learned = entry.addresses?.[0];
  if (learned) return { ip: learned.ip, source: learned.source, label: learned.label };
  const stored = resolved[0];
  if (stored) return { ip: stored.ipAddress, source: stored.source, label: stored.label };
  return null;
}

/**
 * How an address was learned, in the space of a few characters.
 *
 * A camera address is inferred (the NVR knows the address, the switch knows the port),
 * so it must not look like something the switch reported; the same for a sweep, which
 * this machine performed rather than the device.
 */
export function sourceSuffix(source?: string): string {
  switch (source) {
    case 'manual':
      return ' · typed';
    case 'camera':
    case 'name':
      return ' · camera';
    case 'sweep':
      return ' · sweep';
    /**
     * A row written before SNMP was removed.
     *
     * Reported: *if SNMP is not needed at all, remove it.* New rows never carry this source, but
     * an old one still has to be readable, and labelling it "SNMP" would suggest a feature that
     * is still there. It is described by where the address came from — the switch.
     */
    case 'snmp':
      return ' · switch';
    case 'arp':
      return ' · ARP';
    default:
      return '';
  }
}

/** The same answer as one line, ready for a label. */
export function addressLine(entry: Pick<ManagedInterface, 'manual' | 'addresses'>, resolved: IpBinding[] = []): string {
  const found = primaryAddressOf(entry, resolved);
  return found ? `${found.ip}${sourceSuffix(found.source)}` : '—';
}
