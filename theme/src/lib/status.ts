import type { Status } from './api';

/**
 * Device status is measured by the backend ICMP probe, not typed by an operator.
 *
 * `Unknown` means "never measured" (no management IP, or not probed yet). It is
 * deliberately not treated as an outage, so it must not raise an alert or mark
 * a branch as needing attention.
 */
export const isAttention = (status: Status): boolean => status === 'Offline' || status === 'Warning';

export const statusVariant = (status: Status): 'success' | 'warning' | 'error' | 'info' | 'secondary' =>
  status === 'Online' ? 'success'
    : status === 'Offline' ? 'error'
      : status === 'Maintenance' ? 'info'
        : status === 'Unknown' ? 'secondary'
          : 'warning';

export const statusDot = (status: Status): string =>
  status === 'Online' ? 'bg-success'
    : status === 'Offline' ? 'bg-error'
      : status === 'Maintenance' ? 'bg-info'
        : status === 'Unknown' ? 'bg-muted-foreground'
          : 'bg-warning';
