import { useEffect, useMemo, useState } from 'react';
import {
  IconActivity,
  IconAlertTriangle,
  IconCheck,
  IconCircleCheck,
  IconFileSpreadsheet,
  IconNetwork,
  IconPlayerPlay,
  IconServerBolt,
  IconShieldCheck,
  IconX,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, deviceTypeLabel, type SystemStatus } from '@/lib/api';
import { isAttention, statusDot, statusVariant } from '@/lib/status';
import { useConsole } from '@/state/use-console';
import { cn } from '@/lib/utils';

/* ------------------------------------------------------------------ topology */

/** Logical branch-to-device relationships. Relationships are illustrative. */
export function TopologyView() {
  const { branches, devices, navigate } = useConsole();
  const [filter, setFilter] = useState('all');
  const groups = branches.filter((branch) => filter === 'all' || branch.name === filter)
    .map((branch) => ({ branch, items: devices.filter((device) => device.branch === branch.name) }));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 rounded-lg border border-info/40 bg-info/10 px-3 py-2 text-xs text-info">
        <IconShieldCheck className="size-4 shrink-0" />
        Illustrative relationships only. No LLDP, CDP, SNMP or network discovery is performed.
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select value={filter} onChange={(event) => setFilter(event.target.value)} className="h-9 rounded-md border border-border bg-input px-3 text-sm">
          <option value="all">All branches</option>
          {branches.map((branch) => <option key={branch.id} value={branch.name}>{branch.name}</option>)}
        </select>
        <Badge variant="secondary">{groups.length} branches · {devices.length} devices</Badge>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {groups.map(({ branch, items }) => {
          const attention = items.filter((device) => isAttention(device.status)).length;
          const measured = items.filter((device) => device.status !== 'Unknown').length;
          return (
            <Card key={branch.id}>
              <CardHeader>
                <div>
                  <CardTitle className="flex items-center gap-1.5"><IconNetwork className="size-4 text-primary" /> {branch.name}</CardTitle>
                  <CardDescription>{branch.warehouseId || 'No warehouse id'}</CardDescription>
                </div>
                <Badge variant={attention ? 'warning' : items.length && measured > 0 ? 'success' : 'secondary'}>
                  {attention ? 'attention' : items.length === 0 ? 'empty' : measured === 0 ? 'not measured' : 'healthy'}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-1.5 pt-3">
                {items.map((device) => (
                  <div key={device.id} className="flex items-center gap-2 rounded-md border border-border/70 px-2 py-1.5">
                    <span className={cn('size-1.5 rounded-full', statusDot(device.status))} />
                    <span className="min-w-0 flex-1 truncate text-[11px] font-semibold">{device.name}</span>
                    <span className="text-[10px] text-muted-foreground">{deviceTypeLabel(device.type)}</span>
                  </div>
                ))}
                {items.length === 0 && <p className="py-3 text-center text-[11px] text-muted-foreground">No devices assigned</p>}
                <Button variant="ghost" size="xs" className="w-full" onClick={() => navigate({ page: 'Branch', branchId: branch.id })}>Open branch</Button>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- diagnostics */

type Check = { name: string; detail: string; passed: boolean; scope: 'inventory' | 'service' };

export function DiagnosticsView() {
  const { devices } = useConsole();
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      setStatus(await api.system.status());
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Service status could not be read.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const checks = useMemo<Check[]>(() => {
    const invalidIps = devices.filter((device) => device.ip && !/^\d{1,3}(\.\d{1,3}){3}$/.test(device.ip));
    const duplicateIps = devices.filter((device, index) => devices.findIndex((other) => other.ip === device.ip) !== index);
    const incomplete = devices.filter((device) => !device.name.trim() || !device.branch.trim());
    const inventory: Check[] = [
      { name: 'IP address format', detail: 'Validate IPv4 syntax in the stored inventory', passed: invalidIps.length === 0, scope: 'inventory' },
      { name: 'Duplicate IP addresses', detail: 'Find repeated management IP values', passed: duplicateIps.length === 0, scope: 'inventory' },
      { name: 'Required inventory fields', detail: 'Check device name and branch assignment', passed: incomplete.length === 0, scope: 'inventory' },
    ];
    if (!status) return inventory;
    return [...inventory,
      { name: 'SQLite integrity', detail: 'PRAGMA quick_check on the live database', passed: status.database.integrity === 'ok', scope: 'service' },
      { name: 'Foreign key enforcement', detail: 'Referential integrity must be enforced', passed: status.database.foreignKeysEnabled, scope: 'service' },
      { name: 'Write-ahead logging', detail: 'WAL keeps reads available during writes', passed: status.database.journalMode.toLowerCase() === 'wal', scope: 'service' },
      { name: 'Schema migrations', detail: 'Forward-only migrations applied', passed: status.database.appliedMigrations > 0, scope: 'service' },
      { name: 'Backup availability', detail: 'A verified snapshot exists', passed: Boolean(status.backup?.verifiedSha256), scope: 'service' },
    ];
  }, [devices, status]);

  const passed = checks.filter((check) => check.passed).length;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Read-only checks against the local SQLite database and process state.</p>
        <Button size="sm" onClick={() => void load()} disabled={loading}><IconPlayerPlay className="size-4" /> {loading ? 'Checking…' : 'Re-run checks'}</Button>
      </div>
      {error && <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">{error}</div>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: 'Checks passed', value: `${passed}/${checks.length}`, icon: IconCircleCheck, tone: 'text-success' },
          { label: 'Issues', value: checks.length - passed, icon: IconAlertTriangle, tone: 'text-warning' },
          { label: 'Uptime', value: status ? `${Math.floor(status.service.uptimeSeconds / 3600)}h` : '—', icon: IconActivity, tone: 'text-primary' },
          { label: 'Database', value: status?.database.integrity.toUpperCase() ?? '—', icon: IconServerBolt, tone: 'text-info' },
        ].map((kpi) => {
          const Icon = kpi.icon;
          return (
            <Card key={kpi.label}>
              <CardContent className="flex items-center justify-between p-3">
                <div>
                  <p className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{kpi.label}</p>
                  <p className="text-lg font-bold">{kpi.value}</p>
                </div>
                <Icon className={cn('size-5', kpi.tone)} />
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader><div><CardTitle>Diagnostic checklist</CardTitle><CardDescription>Automatic inventory and service validation</CardDescription></div><Badge variant="secondary">{checks.length} checks</Badge></CardHeader>
        <CardContent className="space-y-1.5 pt-3">
          {checks.map((check) => (
            <div key={check.name} className="flex items-center gap-2 rounded-md border border-border/70 px-2.5 py-2">
              <span className={cn('grid size-6 place-items-center rounded-full', check.passed ? 'bg-success/15 text-success' : 'bg-error/15 text-error')}>
                {check.passed ? <IconCheck className="size-3.5" /> : <IconX className="size-3.5" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold">{check.name}</p>
                <p className="text-[10px] text-muted-foreground">{check.detail}</p>
              </div>
              <Badge variant="outline" className="text-[9px] uppercase">{check.scope}</Badge>
              <span className={cn('text-[11px] font-semibold', check.passed ? 'text-success' : 'text-error')}>{check.passed ? 'Passed' : 'Failed'}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      {status && (
        <div className="grid gap-3 lg:grid-cols-2">
          <Card>
            <CardHeader><div><CardTitle>Data footprint</CardTitle><CardDescription>Records stored in the local database</CardDescription></div></CardHeader>
            <CardContent className="grid grid-cols-2 gap-2 pt-3 text-[11px]">
              {Object.entries(status.records).map(([key, value]) => (
                <div key={key} className="rounded-md border border-border/70 bg-secondary/40 px-2 py-1.5">
                  <p className="text-[9px] uppercase tracking-wide text-muted-foreground">{key}</p>
                  <p className="font-semibold">{value}</p>
                </div>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><div><CardTitle>Database health</CardTitle><CardDescription>SQLite runtime characteristics</CardDescription></div></CardHeader>
            <CardContent className="space-y-2 pt-3 text-[11px]">
              <div className="flex justify-between"><span className="text-muted-foreground">Journal mode</span><span className="font-semibold">{status.database.journalMode.toUpperCase()}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Query latency</span><span className="font-semibold">{status.database.latencyMs} ms</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Migrations</span><span className="font-semibold">{status.database.appliedMigrations}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">User data</span><span className="font-semibold">{Math.round(status.database.usedBytes / 1024)} KB</span></div>
              <Progress value={Math.min(100, (status.database.usedBytes / Math.max(1, status.database.fileSizeBytes)) * 100)} />
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ reports */

export function ReportsView() {
  const { devices, branches } = useConsole();
  const [branch, setBranch] = useState('all');
  const rows = devices.filter((device) => branch === 'all' || device.branch === branch);

  const exportCsv = () => {
    const quote = (value: string) => `"${(/^\s*[=+\-@]/.test(value) ? "'" + value : value).replace(/"/g, '""')}"`;
    const csv = '\uFEFF' + [['Device', 'Type', 'Branch', 'IP', 'Status', 'Updated'], ...rows.map((device) => [device.name, deviceTypeLabel(device.type), device.branch, device.ip, device.status, device.updated])]
      .map((row) => row.map(quote).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'hyperfamily-inventory.csv';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <select value={branch} onChange={(event) => setBranch(event.target.value)} className="h-9 rounded-md border border-border bg-input px-3 text-sm">
          <option value="all">All branches</option>
          {branches.map((item) => <option key={item.id} value={item.name}>{item.name}</option>)}
        </select>
        <Button size="sm" className="ml-auto" onClick={exportCsv}><IconFileSpreadsheet className="size-4" /> Export CSV</Button>
      </div>
      <Card>
        <CardHeader><div><CardTitle>Device inventory report</CardTitle><CardDescription>{rows.length} rows · current stored inventory</CardDescription></div></CardHeader>
        <CardContent className="px-2 pb-2 pt-3">
          <div className="max-h-[60vh] overflow-auto">
            <Table>
              <THead><TR><TH>Device</TH><TH>Type</TH><TH>Branch</TH><TH>IP</TH><TH>Status</TH></TR></THead>
              <TBody>
                {rows.slice(0, 150).map((device) => (
                  <TR key={device.id}>
                    <TD className="text-xs font-semibold">{device.name}</TD>
                    <TD className="text-xs">{deviceTypeLabel(device.type)}</TD>
                    <TD className="text-xs text-muted-foreground">{device.branch}</TD>
                    <TD><code className="rounded bg-secondary px-1.5 py-0.5 text-[10px]">{device.ip || '—'}</code></TD>
                    <TD><Badge variant={statusVariant(device.status)}>{device.status}</Badge></TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
          {rows.length > 150 && <p className="pt-2 text-center text-[11px] text-muted-foreground">Showing the first 150 rows. Export CSV for the full set.</p>}
        </CardContent>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------ notifications */

export function NotificationsView() {
  const { devices } = useConsole();
  const alerts = devices.filter((device) => isAttention(device.status));
  const [read, setRead] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('hf-theme-notification-read') ?? '[]');
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    localStorage.setItem('hf-theme-notification-read', JSON.stringify(read));
  }, [read]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{alerts.length} devices need attention · {read.length} marked read</p>
        <Button variant="outline" size="sm" onClick={() => setRead(alerts.map((device) => device.id))} disabled={read.length >= alerts.length}>Mark all read</Button>
      </div>
      <Card>
        <CardHeader><div><CardTitle>Alert inbox</CardTitle><CardDescription>Derived from the current device statuses</CardDescription></div></CardHeader>
        <CardContent className="space-y-1.5 pt-3">
          {alerts.map((device) => (
            <div key={device.id} className={cn('flex items-center gap-2 rounded-md border px-2.5 py-2', read.includes(device.id) ? 'border-border/50 opacity-60' : 'border-border')}>
              <span className={cn('grid size-6 place-items-center rounded-full', device.status === 'Offline' ? 'bg-error/15 text-error' : 'bg-warning/15 text-warning')}>
                <IconAlertTriangle className="size-3.5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold">{device.status === 'Offline' ? 'Device is offline' : 'Device needs attention'}</p>
                <p className="text-[10px] text-muted-foreground">{device.name} · {device.branch} · {device.ip || 'no IP'}</p>
              </div>
              {!read.includes(device.id) && <Button variant="ghost" size="xs" onClick={() => setRead((current) => [...current, device.id])}>Mark read</Button>}
            </div>
          ))}
          {alerts.length === 0 && <p className="py-8 text-center text-xs text-muted-foreground">Every device is online.</p>}
        </CardContent>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------- demo workspaces */

function PreviewNotice({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-xs text-success">
      <IconShieldCheck className="mt-0.5 size-4 shrink-0" />
      <div><p className="font-semibold">{title}</p><p className="text-success/90">{detail}</p></div>
    </div>
  );
}

export function TerminalView() {
  return (
    <div className="flex flex-col gap-3">
      <PreviewNotice title="Terminal is a non-operational preview" detail="No SSH, PowerShell, WinRM, Telnet or credential retrieval is available in this build." />
      <Card>
        <CardHeader><div><CardTitle>Command workspace</CardTitle><CardDescription>Planned session types</CardDescription></div><Badge variant="outline">planned</Badge></CardHeader>
        <CardContent className="grid gap-2 pt-3 sm:grid-cols-3">
          {[{ name: 'Windows endpoints', detail: 'PowerShell · Windows Agent' }, { name: 'Network infrastructure', detail: 'SSH · Router and switch CLI' }, { name: 'Secure broker', detail: 'Credential vault · audited access' }].map((item) => (
            <div key={item.name} className="rounded-lg border border-border bg-secondary/30 p-3">
              <p className="text-xs font-semibold">{item.name}</p>
              <p className="text-[10px] text-muted-foreground">{item.detail}</p>
              <Badge variant="outline" className="mt-2">Not connected</Badge>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

export function RemoteDesktopView() {
  return (
    <div className="flex flex-col gap-3">
      <PreviewNotice title="Remote access is not enabled" detail="No RDP, Winbox or remote command is launched by this page." />
      <Card>
        <CardHeader><div><CardTitle>Remote access centre</CardTitle><CardDescription>Planned connection methods</CardDescription></div><Badge variant="outline">preview</Badge></CardHeader>
        <CardContent className="grid gap-2 pt-3 sm:grid-cols-3">
          {[{ name: 'Windows Remote Desktop', protocol: 'RDP' }, { name: 'MikroTik Winbox', protocol: 'WINBOX' }, { name: 'Support session', protocol: 'HELPER' }].map((item) => (
            <div key={item.protocol} className="rounded-lg border border-border bg-secondary/30 p-3">
              <p className="text-xs font-semibold">{item.name}</p>
              <Badge variant="outline" className="mt-2">{item.protocol}</Badge>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

export function HelpCenterView() {
  const [query, setQuery] = useState('');
  const articles = [
    { category: 'Getting started', title: 'Understand the workspace', detail: 'Navigation, dashboard indicators and the local environment' },
    { category: 'Inventory', title: 'Manage branches and devices', detail: 'Register branches, review equipment and filter the inventory' },
    { category: 'Operations', title: 'Monitoring and diagnostics', detail: 'Probe cadence, retention and the diagnostic checklist' },
    { category: 'Administration', title: 'Updates, backups and settings', detail: 'Release channels, verified snapshots and rollback' },
    { category: 'Security', title: 'Remote access and credentials', detail: 'Planned access controls and audit history' },
    { category: 'Reports', title: 'Export inventory data', detail: 'Create a CSV snapshot from the stored records' },
  ];
  const visible = articles.filter((article) => `${article.title} ${article.detail} ${article.category}`.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="flex flex-col gap-3">
      <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search help topics…" className="h-10 w-full rounded-md border border-border bg-input px-3 text-sm" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {visible.map((article) => (
          <Card key={article.title}>
            <CardHeader><div><CardDescription>{article.category}</CardDescription><CardTitle className="mt-1">{article.title}</CardTitle></div></CardHeader>
            <CardContent className="pt-2 text-[11px] text-muted-foreground">{article.detail}</CardContent>
          </Card>
        ))}
      </div>
      {visible.length === 0 && <p className="py-10 text-center text-xs text-muted-foreground">No matching topics.</p>}
    </div>
  );
}
