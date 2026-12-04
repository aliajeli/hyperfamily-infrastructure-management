/**
 * Device status is derived from a measurement, never typed by an operator.
 *
 * Three values are written by the automatic probe:
 *
 * | status    | meaning                                                        |
 * | --------- | -------------------------------------------------------------- |
 * | `online`  | the last ICMP check received an echo reply                     |
 * | `warning` | the probe ran but produced no verdict (tool missing, timeout)  |
 * | `offline` | the last check completed and received no reply                 |
 *
 * `unknown` means "never measured": a device with no management IPv4 address,
 * or one that has not been probed since it was registered. It is deliberately
 * distinct from `offline` so a missing measurement is never reported as an
 * outage.
 *
 * `maintenance` is the only operator-controlled value. It pins a device out of
 * automatic updates while it is being serviced; the probe still records its
 * result in `monitoring_checks`, it just does not overwrite `devices.status`.
 */
export const MEASURED_DEVICE_STATUSES = ['online', 'warning', 'offline'] as const;
export const DEVICE_STATUSES = ['unknown', ...MEASURED_DEVICE_STATUSES, 'maintenance'] as const;
export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

/** Map one ICMP probe result onto the persisted device status. */
export function statusForProbeResult(result: 'reachable' | 'unreachable' | 'error'): 'online' | 'offline' | 'warning' {
  if (result === 'reachable') return 'online';
  if (result === 'unreachable') return 'offline';
  // 'error' means the probe itself could not run (no ping utility, spawn
  // failure). That is evidence about the monitoring host, not about the
  // device, so it must not be reported as offline.
  return 'warning';
}

/** Only a status the operator may set. Everything else is measured. */
export function isOperatorSettableStatus(value: unknown): value is 'maintenance' | 'unknown' {
  return value === 'maintenance' || value === 'unknown';
}

export const validIpv4 = (value: string): boolean => {
  const parts = value.split('.');
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
};
