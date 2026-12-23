import { useEffect, useMemo, useState } from 'react';
import {
  IconActivity,
  IconAlertTriangle,
  IconCheck,
  IconCircleCheck,
  IconFileSpreadsheet,
  IconNetwork,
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
