import { useEffect, useMemo, useState } from 'react';
import {
  IconActivity,
  IconAlertTriangle,
  IconCopy,
  IconDeviceDesktop,
  IconExternalLink,
  IconKey,
  IconCheck,
  IconCircleCheck,
  IconFileSpreadsheet,
  IconPlayerPlay,
  IconRefresh,
  IconSearch,
  IconServerBolt,
  IconShieldCheck,
  IconX,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Progress } from '@/components/ui/progress';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, deviceTypeLabel, launchRemoteDesktopDevice, launchTeamViewerDevice, type IloRecord, type SystemStatus } from '@/lib/api';
import { isAttention, statusVariant } from '@/lib/status';
import { useConsole } from '@/state/use-console';
import { cn } from '@/lib/utils';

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

type ReportSortKey = 'name' | 'type' | 'branch' | 'ip' | 'status' | 'lastChecked' | 'updated';
type ReportSortDirection = 'asc' | 'desc';

function formatReportTimestamp(value: string): string {
  if (!value) return 'Never';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function csvField(value: unknown): string {
  const raw = String(value ?? '');
  const protectedValue = /^[\s\uFEFF]*[=+\-@]/.test(raw) ? "'" + raw : raw;
  return '"' + protectedValue.replace(/"/g, '""') + '"';
}

export function ReportsView() {
  const { devices, branches, loading, error, reload } = useConsole();
  const [branchId, setBranchId] = useState('all');
  const [query, setQuery] = useState('');
  const [selectedType, setSelectedType] = useState('all');
  const [selectedStatus, setSelectedStatus] = useState('all');
  const [sortBy, setSortBy] = useState<ReportSortKey>('branch');
  const [sortDirection, setSortDirection] = useState<ReportSortDirection>('asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const selectedBranchName = branchId === 'all'
    ? ''
    : branches.find((item) => item.id === branchId)?.name ?? '';

  const deviceTypes = useMemo(
    () => [...new Set(devices.map((device) => device.type).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
    [devices],
  );

  const filteredRows = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return devices.filter((device) => {
      if (branchId !== 'all' && device.branch !== selectedBranchName) return false;
      if (selectedType !== 'all' && device.type !== selectedType) return false;
      if (selectedStatus !== 'all' && device.status !== selectedStatus) return false;
      if (!term) return true;
      return [
        device.name,
        device.type,
        deviceTypeLabel(device.type),
        device.branch,
        device.ip,
        device.status,
      ].some((value) => value.toLocaleLowerCase().includes(term));
    });
  }, [devices, branchId, selectedBranchName, selectedType, selectedStatus, query]);

  const sortedRows = useMemo(() => {
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const readValue = (device: typeof devices[number]): string | number => {
      if (sortBy === 'lastChecked' || sortBy === 'updated') {
        return Date.parse(device[sortBy]) || 0;
      }
      if (sortBy === 'type') return deviceTypeLabel(device.type);
      return device[sortBy];
    };
    return [...filteredRows].sort((left, right) => {
      const a = readValue(left);
      const b = readValue(right);
      const comparison = typeof a === 'number' && typeof b === 'number'
        ? a - b
        : collator.compare(String(a), String(b));
      return comparison * (sortDirection === 'asc' ? 1 : -1);
    });
  }, [filteredRows, sortBy, sortDirection, devices]);

  useEffect(() => {
    setPage(1);
  }, [branchId, query, selectedType, selectedStatus, sortBy, sortDirection, pageSize]);

  const pageCount = Math.max(1, Math.ceil(sortedRows.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const visibleRows = sortedRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const metrics = useMemo(() => ({
    total: filteredRows.length,
    online: filteredRows.filter((device) => device.status === 'Online').length,
    offline: filteredRows.filter((device) => device.status === 'Offline').length,
    attention: filteredRows.filter((device) => device.status === 'Warning' || device.status === 'Maintenance').length,
    unknown: filteredRows.filter((device) => device.status === 'Unknown').length,
    withIp: filteredRows.filter((device) => Boolean(device.ip.trim())).length,
  }), [filteredRows]);

  const branchComparison = useMemo(() => branches.map((branch) => {
    const items = devices.filter((device) => device.branch === branch.name);
    const online = items.filter((device) => device.status === 'Online').length;
    const warning = items.filter((device) => device.status === 'Warning' || device.status === 'Maintenance').length;
    const offline = items.filter((device) => device.status === 'Offline').length;
    const unknown = items.filter((device) => device.status === 'Unknown').length;
    return {
      id: branch.id,
      name: branch.name,
      total: items.length,
      online,
      warning,
      offline,
      unknown,
      onlineRate: items.length ? Math.round((online / items.length) * 100) : 0,
    };
  }).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)), [branches, devices]);

  const exportCsv = () => {
    const header = ['Device', 'Type', 'Branch', 'IP', 'Status', 'Last checked', 'Record updated'];
    const csvRows = sortedRows.map((device) => [
      device.name,
      deviceTypeLabel(device.type),
      device.branch,
      device.ip,
      device.status,
      device.lastChecked,
      device.updated,
    ]);
    const csv = '\uFEFF' + [header, ...csvRows]
      .map((row) => row.map(csvField).join(','))
      .join('\r\n');
    const blobUrl = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = blobUrl;
    const branchSlug = selectedBranchName
      ? selectedBranchName.trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()
      : 'all-branches';
    link.download = 'hyperfamily-inventory-' + (branchSlug || 'selected-branch') + '.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold">Inventory & branch reports</p>
          <p className="text-[11px] text-muted-foreground">Current inventory snapshot · {devices.length} devices across {branches.length} branches</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void reload()} disabled={loading}>
            <IconRefresh className="size-4" /> {loading ? 'Refreshing…' : 'Refresh'}
          </Button>
          <Button size="sm" onClick={exportCsv} disabled={sortedRows.length === 0}>
            <IconFileSpreadsheet className="size-4" /> Export CSV ({sortedRows.length})
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
          <span>{error}{devices.length ? ' Previously loaded records are still shown.' : ''}</span>
          <Button size="xs" variant="outline" onClick={() => void reload()} disabled={loading}>Retry</Button>
        </div>
      )}

      {loading && devices.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-xs text-muted-foreground">Loading inventory data…</CardContent></Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
            {[
              { label: 'Devices', value: metrics.total, tone: 'text-foreground' },
              { label: 'Online', value: metrics.online, tone: 'text-success' },
              { label: 'Offline', value: metrics.offline, tone: 'text-error' },
              { label: 'Attention', value: metrics.attention, tone: 'text-warning' },
              { label: 'Unknown', value: metrics.unknown, tone: 'text-muted-foreground' },
              { label: 'With IP', value: metrics.withIp, tone: 'text-info' },
            ].map((item) => (
              <Card key={item.label}>
                <CardContent className="p-3">
                  <p className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{item.label}</p>
                  <p className={cn('mt-1 text-xl font-bold tabular-nums', item.tone)}>{item.value.toLocaleString()}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader>
              <div>
                <CardTitle>Device inventory</CardTitle>
                <CardDescription>{filteredRows.length.toLocaleString()} matching records · filters apply to the export as well</CardDescription>
              </div>
              <Badge variant="secondary">{branchId === 'all' ? 'All branches' : selectedBranchName || 'Selected branch'}</Badge>
            </CardHeader>
            <CardContent className="space-y-3 px-3 pb-3 pt-2">
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                <div className="relative sm:col-span-2 xl:col-span-1">
                  <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search device, IP, branch…"
                    aria-label="Search inventory"
                    className="h-9 w-full rounded-md border border-border bg-input pl-8 pr-3 text-sm outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-primary/60 focus:ring-[3px] focus:ring-ring"
                  />
                </div>
                <select value={branchId} onChange={(event) => setBranchId(event.target.value)} aria-label="Filter by branch" className="h-9 rounded-md border border-border bg-input px-3 text-sm">
                  <option value="all">All branches</option>
                  {branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
                <select value={selectedType} onChange={(event) => setSelectedType(event.target.value)} aria-label="Filter by device type" className="h-9 rounded-md border border-border bg-input px-3 text-sm">
                  <option value="all">All device types</option>
                  {deviceTypes.map((type) => <option key={type} value={type}>{deviceTypeLabel(type)}</option>)}
                </select>
                <select value={selectedStatus} onChange={(event) => setSelectedStatus(event.target.value)} aria-label="Filter by status" className="h-9 rounded-md border border-border bg-input px-3 text-sm">
                  <option value="all">All statuses</option>
                  {['Online', 'Warning', 'Offline', 'Maintenance', 'Unknown'].map((status) => <option key={status} value={status}>{status}</option>)}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  Sort by
                  <select value={sortBy} onChange={(event) => setSortBy(event.target.value as ReportSortKey)} className="h-8 rounded-md border border-border bg-input px-2 text-xs text-foreground">
                    <option value="branch">Branch</option>
                    <option value="name">Device</option>
                    <option value="type">Type</option>
                    <option value="ip">IP address</option>
                    <option value="status">Status</option>
                    <option value="lastChecked">Last checked</option>
                    <option value="updated">Record updated</option>
                  </select>
                </label>
                <Button size="xs" variant="outline" onClick={() => setSortDirection((value) => value === 'asc' ? 'desc' : 'asc')}>
                  {sortDirection === 'asc' ? 'Ascending ↑' : 'Descending ↓'}
                </Button>
                <span className="ml-auto text-[10px] text-muted-foreground">
                  {sortedRows.length === 0 ? '0 records' : (currentPage - 1) * pageSize + 1 + '–' + Math.min(currentPage * pageSize, sortedRows.length) + ' of ' + sortedRows.length}
                </span>
              </div>

              <div className="max-h-[52vh] overflow-auto rounded-md border border-border">
                <Table>
                  <THead>
                    <TR>
                      <TH>Device</TH>
                      <TH>Type</TH>
                      <TH>Branch</TH>
                      <TH>IP address</TH>
                      <TH>Status</TH>
                      <TH>Last checked</TH>
                      <TH>Record updated</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {visibleRows.map((device) => (
                      <TR key={device.id}>
                        <TD className="min-w-[140px] text-xs font-semibold">{device.name}</TD>
                        <TD className="text-xs">{deviceTypeLabel(device.type)}</TD>
                        <TD className="text-xs text-muted-foreground">{device.branch}</TD>
                        <TD><code className="rounded bg-secondary px-1.5 py-0.5 text-[10px]">{device.ip || '—'}</code></TD>
                        <TD><Badge variant={statusVariant(device.status)}>{device.status}</Badge></TD>
                        <TD className="whitespace-nowrap text-[10px] text-muted-foreground">{formatReportTimestamp(device.lastChecked)}</TD>
                        <TD className="whitespace-nowrap text-[10px] text-muted-foreground">{formatReportTimestamp(device.updated)}</TD>
                      </TR>
                    ))}
                    {visibleRows.length === 0 && (
                      <TR><TD colSpan={7} className="py-10 text-center text-xs text-muted-foreground">
                        {devices.length === 0 ? 'No devices have been registered yet.' : 'No devices match the selected filters.'}
                      </TD></TR>
                    )}
                  </TBody>
                </Table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  Rows per page
                  <select value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))} className="h-8 rounded-md border border-border bg-input px-2 text-xs text-foreground">
                    {[25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
                  </select>
                </label>
                <div className="flex items-center gap-2">
                  <Button size="xs" variant="outline" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={currentPage <= 1}>Previous</Button>
                  <span className="text-[10px] tabular-nums text-muted-foreground">Page {currentPage} of {pageCount}</span>
                  <Button size="xs" variant="outline" onClick={() => setPage((value) => Math.min(pageCount, value + 1))} disabled={currentPage >= pageCount}>Next</Button>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div>
                <CardTitle>Branch comparison</CardTitle>
                <CardDescription>Current device status by branch · this is a snapshot, not historical uptime</CardDescription>
              </div>
              <Badge variant="outline">{branchComparison.length} branches</Badge>
            </CardHeader>
            <CardContent className="space-y-3 pt-2">
              {branchComparison.map((branch) => (
                <div key={branch.id} className="space-y-2 rounded-lg border border-border/70 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button type="button" className="text-left text-xs font-semibold transition-colors hover:text-primary" onClick={() => { setBranchId(branch.id); setQuery(''); setSelectedType('all'); setSelectedStatus('all'); }}>
                      {branch.name}
                    </button>
                    <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                      <span>{branch.total} devices</span>
                      <Badge variant={branch.total > 0 && branch.onlineRate >= 90 ? 'success' : branch.total > 0 && branch.onlineRate < 70 ? 'warning' : 'secondary'}>
                        {branch.total ? branch.onlineRate + '% online' : 'No devices'}
                      </Badge>
                    </div>
                  </div>
                  <div className="flex h-2 overflow-hidden rounded-full bg-secondary">
                    {branch.total > 0 && (
                      <>
                        <span className="h-full shrink-0 bg-success" style={{ width: (branch.online / branch.total * 100) + '%' }} />
                        <span className="h-full shrink-0 bg-warning" style={{ width: (branch.warning / branch.total * 100) + '%' }} />
                        <span className="h-full shrink-0 bg-error" style={{ width: (branch.offline / branch.total * 100) + '%' }} />
                        <span className="h-full shrink-0 bg-muted-foreground/30" style={{ width: (branch.unknown / branch.total * 100) + '%' }} />
                      </>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-1 text-[10px] sm:grid-cols-4">
                    <span className="text-success">{branch.online} online</span>
                    <span className="text-warning">{branch.warning} attention</span>
                    <span className="text-error">{branch.offline} offline</span>
                    <span className="text-muted-foreground">{branch.unknown} unknown</span>
                  </div>
                </div>
              ))}
              {branchComparison.length === 0 && <p className="py-6 text-center text-xs text-muted-foreground">No branches have been registered yet.</p>}
            </CardContent>
          </Card>
        </>
      )}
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

type RemoteCredential = {id:string;name:string;username:string;domain:string;assigned_count:number};
type RemoteAccessRecord = {
  id:string;name:string;device_type:string;management_ip:string;port:number;
  credential_id:string|null;credential_name:string|null;
};
type RemoteAccessDraft = {port:string;credentialId:string};
type IloDraft = {name:string;managementIp:string;esxiVersion:string;serverModel:string;credentialId:string};

export function RemoteDesktopView() {
  const {branches,devices,navigate} = useConsole();
  const [credentials,setCredentials] = useState<RemoteCredential[]>([]);
  const [accessRows,setAccessRows] = useState<RemoteAccessRecord[]>([]);
  const [accessDrafts,setAccessDrafts] = useState<Record<string,RemoteAccessDraft>>({});
  const [iloRows,setIloRows] = useState<IloRecord[]>([]);
  const [iloDrafts,setIloDrafts] = useState<Record<string,IloDraft>>({});
  const [launcher,setLauncher] = useState({launcherReady:false,teamviewerConfigured:false});
  const [loading,setLoading] = useState(true);
  const [busy,setBusy] = useState('');
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const [iloLogin,setIloLogin] = useState<{branchName:string;username:string;domain:string;password:string}|null>(null);

  const load = async () => {
    const [credentialRows,deviceRows,settings,iloRecords] = await Promise.all([
      api.deviceAccess.credentials(),
      api.deviceAccess.devices(),
      api.deviceAccess.settings(),
      api.deviceAccess.ilos(),
    ]);
    setCredentials(credentialRows);
    setAccessRows(deviceRows as RemoteAccessRecord[]);
    setLauncher({launcherReady:settings.launcherReady,teamviewerConfigured:settings.teamviewerConfigured});
    setIloRows(iloRecords);
    setAccessDrafts(Object.fromEntries((deviceRows as RemoteAccessRecord[]).map(row=>[
      row.id,{port:String(row.port || (['checkout','client','server'].includes(row.device_type)?3389:2121)),credentialId:row.credential_id??'none'}
    ])));
    setIloDrafts(Object.fromEntries(iloRecords.map(row=>[
      row.branch_id,{
        name:row.name,managementIp:row.management_ip,esxiVersion:row.esxi_version,
        serverModel:row.server_model,credentialId:row.credential_id??'none',
      }
    ])));
  };

  useEffect(()=>{
    let mounted=true;
    void (async()=>{
      try{await load();if(mounted)setError('');}
      catch(cause){if(mounted)setError(cause instanceof Error?cause.message:'Remote access inventory could not be loaded.');}
      finally{if(mounted)setLoading(false);}
    })();
    return()=>{mounted=false;};
  },[]);

  const remoteDevices = useMemo(()=>devices.filter(device=>
    ['checkout','client','server'].includes(device.type.toLowerCase().replace(/[\s-]/g,'_'))
  ),[devices]);
  const remoteGroups = useMemo(()=>branches.map(branch=>({
    branch,
    devices:remoteDevices.filter(device=>device.branch===branch.name),
  })).filter(group=>group.devices.length>0),[branches,remoteDevices]);

  const saveRemoteSettings = async (deviceId:string) => {
    const draft=accessDrafts[deviceId];
    if(!draft)return;
    const port=Number(draft.port);
    if(!Number.isInteger(port)||port<1||port>65535){setError('Enter a valid TCP port between 1 and 65535.');return;}
    setBusy(deviceId);setError('');setNotice('');
    try{
      await api.deviceAccess.saveDevice(deviceId,{port,credentialId:draft.credentialId==='none'?null:draft.credentialId});
      await load();
      setNotice('Remote access settings saved.');
    }catch(cause){setError(cause instanceof Error?cause.message:'Could not save Remote Desktop settings.');}
    finally{setBusy('');}
  };

  const saveIlo = async (branchId:string) => {
    const draft=iloDrafts[branchId];
    if(!draft)return;
    setBusy('ilo:'+branchId);setError('');setNotice('');
    try{
      await api.deviceAccess.saveIlo(branchId,{
        name:draft.name,managementIp:draft.managementIp,esxiVersion:draft.esxiVersion,
        serverModel:draft.serverModel,credentialId:draft.credentialId==='none'?null:draft.credentialId,
      });
      await load();
      setNotice('Branch iLO information saved.');
    }catch(cause){setError(cause instanceof Error?cause.message:'Could not save iLO information.');}
    finally{setBusy('');}
  };

  const openIlo = async (row:IloRecord) => {
    if(!row.management_ip){setError('Enter the iLO management IP address first.');return;}
    // Open synchronously from the click so the browser does not block the new tab.
    window.open('https://'+row.management_ip,'_blank','noopener,noreferrer');
    setBusy('ilo-login:'+row.branch_id);setError('');setNotice('');
    try{
      const login=await api.deviceAccess.iloCredentials(row.branch_id);
      setIloLogin({branchName:row.branch_name,username:login.username,domain:login.domain,password:login.password});
      setNotice('iLO opened in a new tab. Copy the assigned login details below and enter them on the iLO sign-in page.');
    }catch(cause){setError(cause instanceof Error?cause.message:'Could not retrieve the assigned iLO credential.');}
    finally{setBusy('');}
  };

  const copyText = async (value:string,label:string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        throw new Error('Clipboard API is unavailable in this browser context.');
      }
      setNotice(label+' copied to clipboard.');
      setError('');
    } catch {
      // The app may be opened over HTTP on a branch LAN. The Async Clipboard
      // API requires a secure context, so retain a user-gesture fallback for
      // older browsers and non-HTTPS internal deployments.
      const field=document.createElement('textarea');
      field.value=value;
      field.setAttribute('readonly','');
      field.style.position='fixed';
      field.style.opacity='0';
      field.style.pointerEvents='none';
      document.body.appendChild(field);
      field.select();
      field.setSelectionRange(0,field.value.length);
      const copied=document.execCommand('copy');
      field.remove();
      if(copied) {
        setNotice(label+' copied to clipboard.');
        setError('');
      } else {
        setError('Clipboard access was denied by the browser. Select and copy the value manually.');
      }
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <section className="relative overflow-hidden rounded-xl border border-border bg-card shadow-sm">
        <div aria-hidden className="pointer-events-none absolute inset-0 opacity-80" style={{background:'radial-gradient(850px 240px at 10% -15%, color-mix(in srgb, var(--primary) 25%, transparent), transparent 62%), radial-gradient(700px 220px at 100% 0%, color-mix(in srgb, #38bdf8 16%, transparent), transparent 60%)'}}/>
        <div className="relative flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
          <div className="grid size-16 shrink-0 place-items-center rounded-2xl border border-primary/20 bg-primary/10 text-primary shadow-inner">
            <IconDeviceDesktop className="size-9"/>
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold tracking-wide">REMOTE ACCESS</p>
            <p className="mt-0.5 text-xs text-muted-foreground">Branch endpoints · Windows Remote Desktop · TeamViewer LAN · HPE iLO</p>
            <p className="mt-2 max-w-3xl text-[11px] leading-relaxed text-muted-foreground">
              Start a remote session from this workspace. Windows endpoints use the native Remote Desktop client; Client devices also support TeamViewer over the local network. iLO opens in HTTPS in your browser.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 sm:justify-end">
            <Badge variant={launcher.launcherReady?'success':'warning'}>{launcher.launcherReady?'Launcher ready':'Launcher unavailable'}</Badge>
            <Badge variant="outline">{remoteDevices.length} Windows endpoint{remoteDevices.length===1?'':'s'}</Badge>
            <Badge variant="outline">{branches.length} branches</Badge>
          </div>
        </div>
      </section>

      {error&&<div role="alert" className="rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">{error}</div>}
      {notice&&<div role="status" className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">{notice}</div>}

      {iloLogin&&(
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <span className="grid size-8 place-items-center rounded-lg bg-info/10 text-info"><IconKey className="size-4"/></span>
              <div><CardTitle>iLO sign-in details · {iloLogin.branchName}</CardTitle><CardDescription>Credentials are revealed only after an explicit request. Enter them on the iLO browser tab.</CardDescription></div>
            </div>
            <Button size="xs" variant="ghost" onClick={()=>setIloLogin(null)}><IconX className="size-3.5"/> Close</Button>
          </CardHeader>
          <CardContent className="grid gap-2 pt-2 sm:grid-cols-2">
            <div className="rounded-md border border-border p-2">
              <Label>Username</Label>
              <div className="mt-1 flex items-center gap-2"><code className="min-w-0 flex-1 break-all text-xs">{iloLogin.domain?iloLogin.domain+'\\':''}{iloLogin.username}</code><Button size="iconSm" variant="outline" aria-label="Copy iLO username" onClick={()=>void copyText(iloLogin.domain?iloLogin.domain+'\\'+iloLogin.username:iloLogin.username,'iLO username')}><IconCopy className="size-3.5"/></Button></div>
            </div>
            <div className="rounded-md border border-border p-2">
              <Label>Password</Label>
              <div className="mt-1 flex items-center gap-2"><code className="min-w-0 flex-1 break-all text-xs">{iloLogin.password}</code><Button size="iconSm" variant="outline" aria-label="Copy iLO password" onClick={()=>void copyText(iloLogin.password,'iLO password')}><IconCopy className="size-3.5"/></Button></div>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <div><CardTitle className="flex items-center gap-1.5"><IconDeviceDesktop className="size-4 text-primary"/> Windows Remote Desktop</CardTitle><CardDescription>Checkout, Client and Server devices grouped by branch. Credentials are assigned individually.</CardDescription></div>
          <Badge variant="secondary">{remoteDevices.length} targets</Badge>
        </CardHeader>
        <CardContent className="space-y-3 pt-3">
          {!launcher.launcherReady&&<p className="rounded-md border border-warning/30 bg-warning/10 p-2 text-[10px] text-warning">Install or repair the current HyperFamily Windows setup to enable local RDP launching.</p>}
          {loading&&<p className="py-4 text-center text-xs text-muted-foreground">Loading remote endpoints…</p>}
          {!loading&&remoteGroups.length===0&&<p className="py-6 text-center text-xs text-muted-foreground">No Checkout, Client or Server devices are registered. Add them in Devices first.</p>}
          {remoteGroups.map(({branch,devices:branchDevices})=>(
            <div key={branch.id} className="space-y-2 rounded-lg border border-border/70 p-2.5">
              <div className="flex items-center justify-between gap-2"><p className="text-xs font-semibold">{branch.name}</p><Badge variant="outline">{branchDevices.length} endpoint{branchDevices.length===1?'':'s'}</Badge></div>
              {branchDevices.map(device=>{
                const row=accessRows.find(item=>item.id===device.id);
                const draft=accessDrafts[device.id]??{port:String(row?.port??3389),credentialId:row?.credential_id??'none'};
                const synced=Boolean(row)&&Number(draft.port)===row!.port&&draft.credentialId===(row!.credential_id??'none');
                const kind=device.type.toLowerCase().replace(/[\s-]/g,'_');
                const isClient=kind==='client';
                const hasIp=Boolean(device.ip);
                return (
                  <div key={device.id} className="grid gap-2 rounded-md border border-border/60 bg-secondary/20 p-2 lg:grid-cols-[minmax(160px,1fr)_92px_minmax(150px,1fr)_auto] lg:items-end">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold">{device.name}</p>
                      <p className="text-[10px] text-muted-foreground">{deviceTypeLabel(device.type)} · {device.ip||'No management IP'}</p>
                    </div>
                    <div><Label className="text-[10px]">RDP port</Label><Input type="number" min="1" max="65535" className="h-8" value={draft.port} onChange={event=>setAccessDrafts(current=>({...current,[device.id]:{...draft,port:event.target.value}}))}/></div>
                    <div><Label className="text-[10px]">Windows credential</Label><Select value={draft.credentialId} onValueChange={value=>setAccessDrafts(current=>({...current,[device.id]:{...draft,credentialId:value}}))}><SelectTrigger className="h-8"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="none">Not assigned</SelectItem>{credentials.map(credential=><SelectItem key={credential.id} value={credential.id}>{credential.name}</SelectItem>)}</SelectContent></Select></div>
                    <div className="flex flex-wrap gap-1.5">
                      <Button size="sm" variant="outline" onClick={()=>void saveRemoteSettings(device.id)} disabled={busy===device.id||!draft.port||Number(draft.port)<1||Number(draft.port)>65535}>{busy===device.id?'Saving…':'Save'}</Button>
                      <Button size="sm" onClick={()=>launchRemoteDesktopDevice(device.id)} disabled={!launcher.launcherReady||!hasIp||!row?.credential_id||!synced} title={!row?.credential_id?'Assign and save a Windows credential first':!synced?'Save changed access settings first':'Open Remote Desktop'}>
                        <IconExternalLink className="size-3.5"/> RDP
                      </Button>
                      {isClient&&<Button size="sm" variant="outline" onClick={()=>launchTeamViewerDevice(device.id)} disabled={!launcher.launcherReady||!launcher.teamviewerConfigured||!hasIp} title={!launcher.teamviewerConfigured?'Configure TeamViewer in Settings > Device Access':'TeamViewer LAN connection'}>
                        TeamViewer
                      </Button>}
                    </div>
                    {!row?.credential_id&&<p className="text-[9px] text-warning lg:col-start-3">Assign a credential before launching Remote Desktop.</p>}
                  </div>
                );
              })}
            </div>
          ))}
          <p className="text-[10px] text-muted-foreground">RDP credentials are stored in the signed-in Windows user's Credential Manager for the target host; the password is not embedded in the launch URI or command line.</p>
          <div><Button size="xs" variant="ghost" onClick={()=>navigate({page:'Settings'} as never)}>Manage shared credentials in Settings</Button></div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div><CardTitle className="flex items-center gap-1.5"><IconServerBolt className="size-4 text-primary"/> Branch iLO management</CardTitle><CardDescription>One iLO record per branch · Name, management IP, ESXi version and server model.</CardDescription></div>
          <Badge variant="secondary">{iloRows.length} iLO records</Badge>
        </CardHeader>
        <CardContent className="space-y-3 pt-3">
          {loading&&<p className="py-4 text-center text-xs text-muted-foreground">Loading iLO inventory…</p>}
          {iloRows.map(row=>{
            const draft=iloDrafts[row.branch_id]??{name:row.name,managementIp:row.management_ip,esxiVersion:row.esxi_version,serverModel:row.server_model,credentialId:row.credential_id??'none'};
            return (
              <div key={row.branch_id} className="rounded-lg border border-border/70 p-3">
                <div className="mb-2 flex items-center justify-between gap-2"><div><p className="text-xs font-semibold">{row.branch_name}</p><p className="text-[10px] text-muted-foreground">Dedicated management controller</p></div><Badge variant={row.management_ip?'success':'warning'}>{row.management_ip?'Configured':'Needs configuration'}</Badge></div>
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  <div><Label className="text-[10px]">iLO name</Label><Input className="h-8" value={draft.name} onChange={event=>setIloDrafts(current=>({...current,[row.branch_id]:{...draft,name:event.target.value}}))}/></div>
                  <div><Label className="text-[10px]">iLO IP address</Label><Input className="h-8" placeholder="192.168.10.10" value={draft.managementIp} onChange={event=>setIloDrafts(current=>({...current,[row.branch_id]:{...draft,managementIp:event.target.value}}))}/></div>
                  <div><Label className="text-[10px]">ESXi version</Label><Input className="h-8" placeholder="VMware ESXi 8.0 U3" value={draft.esxiVersion} onChange={event=>setIloDrafts(current=>({...current,[row.branch_id]:{...draft,esxiVersion:event.target.value}}))}/></div>
                  <div><Label className="text-[10px]">Server model</Label><Input className="h-8" placeholder="HPE ProLiant DL380 Gen10" value={draft.serverModel} onChange={event=>setIloDrafts(current=>({...current,[row.branch_id]:{...draft,serverModel:event.target.value}}))}/></div>
                  <div><Label className="text-[10px]">iLO credential</Label><Select value={draft.credentialId} onValueChange={value=>setIloDrafts(current=>({...current,[row.branch_id]:{...draft,credentialId:value}}))}><SelectTrigger className="h-8"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="none">Not assigned</SelectItem>{credentials.map(credential=><SelectItem key={credential.id} value={credential.id}>{credential.name}</SelectItem>)}</SelectContent></Select></div>
                  <div className="flex items-end gap-1.5">
                    <Button size="sm" className="flex-1" onClick={()=>void saveIlo(row.branch_id)} disabled={busy==='ilo:'+row.branch_id||!draft.name.trim()}>
                      {busy==='ilo:'+row.branch_id?'Saving…':'Save iLO'}
                    </Button>
                    <Button size="sm" variant="outline" onClick={()=>void openIlo(row)} disabled={!row.management_ip||!row.credential_id||busy==='ilo-login:'+row.branch_id} title={!row.management_ip?'Save an iLO IP first':!row.credential_id?'Assign an iLO credential first':'Open iLO in browser'}>
                      <IconExternalLink className="size-3.5"/> Open iLO
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
          <p className="text-[10px] text-muted-foreground">iLO credentials are retrieved only when you press Open iLO. The browser opens the iLO HTTPS page; due to browser cross-origin security, enter the copied username and password on the iLO login page manually.</p>
          <div><Button size="xs" variant="ghost" onClick={()=>navigate({page:'Settings'} as never)}>Manage shared credentials in Settings</Button></div>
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
    { category: 'Security', title: 'Remote access and credentials', detail: 'Windows Remote Desktop, TeamViewer LAN, branch iLO and assigned credentials' },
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
