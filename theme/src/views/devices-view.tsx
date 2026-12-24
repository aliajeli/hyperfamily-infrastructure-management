import { useMemo, useState } from 'react';
import { IconChartHistogram, IconDeviceDesktop, IconPlus, IconSearch, IconTrash } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { deviceTypeLabel, launchWinboxDevice } from '@/lib/api';
import { ReportsView } from '@/views/operations-views';
import { statusVariant } from '@/lib/status';
import { useConsole } from '@/state/use-console';

const PAGE_SIZE = 40;

export function DevicesView({ initialTab = 'devices' }: { initialTab?: 'devices' | 'reports' }) {
  const { devices, branches, navigate, deleteDevice } = useConsole();
  const [query, setQuery] = useState('');
  const [branch, setBranch] = useState('all');
  const [status, setStatus] = useState('all');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [activeTab, setActiveTab] = useState<'devices' | 'reports'>(initialTab);

  const filtered = useMemo(() => devices.filter((device) => {
    if (branch !== 'all' && device.branch !== branch) return false;
    if (status !== 'all' && device.status !== status) return false;
    return (device.name + device.ip + device.type + device.branch).toLowerCase().includes(query.toLowerCase());
  }), [devices, branch, status, query]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Devices workspace" className="inline-flex rounded-lg border border-border bg-secondary/50 p-1">
          <button type="button" role="tab" aria-selected={activeTab === 'devices'} onClick={() => { setActiveTab('devices'); navigate({ page: 'Devices' }); }} className={activeTab === 'devices' ? 'inline-flex items-center gap-2 rounded-md bg-card px-3 py-2 text-xs font-semibold text-foreground shadow-sm' : 'inline-flex items-center gap-2 rounded-md px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground'}>
            <IconDeviceDesktop className="size-4" /> Devices
          </button>
          <button type="button" role="tab" aria-selected={activeTab === 'reports'} onClick={() => { setActiveTab('reports'); navigate({ page: 'Reports' }); }} className={activeTab === 'reports' ? 'inline-flex items-center gap-2 rounded-md bg-card px-3 py-2 text-xs font-semibold text-foreground shadow-sm' : 'inline-flex items-center gap-2 rounded-md px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground'}>
            <IconChartHistogram className="size-4" /> Reports
          </button>
        </div>
        {activeTab === 'reports' && <span className="text-[10px] text-muted-foreground">Inventory reports and CSV export</span>}
      </div>
      {activeTab === 'reports' ? (
        <div role="tabpanel" className="min-w-0">
          <ReportsView />
        </div>
      ) : (
        <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-auto">
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search devices" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search devices…" className="w-full sm:w-56 pl-8" />
        </div>
        <Select value={branch} onValueChange={setBranch}>
          <SelectTrigger aria-label="Filter devices by branch" className="w-full sm:w-44"><SelectValue placeholder="Branch" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All branches</SelectItem>
            {branches.map((item) => <SelectItem key={item.id} value={item.name}>{item.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger aria-label="Filter devices by status" className="w-full sm:w-36"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            {['all', 'Online', 'Warning', 'Offline', 'Maintenance', 'Unknown'].map((item) => <SelectItem key={item} value={item}>{item === 'all' ? 'All statuses' : item}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button size="sm" className="ml-auto" onClick={() => navigate({ page: 'DeviceEditor' })}><IconPlus className="size-4" /> Add device</Button>
      </div>

      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5"><IconDeviceDesktop className="size-4 text-primary" /> Device inventory</CardTitle>
            <CardDescription>{filtered.length} of {devices.length} devices · status is measured automatically</CardDescription>
          </div>
          <Badge variant="secondary">{filtered.filter((device) => device.ip).length} monitorable</Badge>
        </CardHeader>
        <CardContent className="px-2 pb-2 pt-3">
          <div className="w-full overflow-x-auto" role="region" aria-label="Device inventory table" tabIndex={0}>
          <Table>
            <THead>
              <TR><TH>Device</TH><TH>Type</TH><TH>Branch</TH><TH>Management IP</TH><TH>Status</TH><TH>Last checked</TH><TH className="text-right">Actions</TH></TR>
            </THead>
            <TBody>
              {filtered.slice(0, limit).map((device) => (
                <TR key={device.id}>
                  <TD><span className="text-xs font-semibold">{device.name}</span></TD>
                  <TD className="text-xs">{deviceTypeLabel(device.type)}</TD>
                  <TD className="text-xs text-muted-foreground">{device.branch || '—'}</TD>
                  <TD><code className="rounded bg-secondary px-1.5 py-0.5 text-[10px]">{device.ip || '—'}</code></TD>
                  <TD><Badge variant={statusVariant(device.status)}>{device.status}</Badge></TD>
                  <TD className="text-[10px] text-muted-foreground">
                    {device.lastChecked ? <time dateTime={device.lastChecked} title={new Date(device.lastChecked).toLocaleString()}>{new Date(device.lastChecked).toLocaleString()}</time> : 'never'}
                  </TD>
                  <TD className="text-right">
                    <div className="flex justify-end gap-1">
                      {/*
                        Reported: the separate ports page is gone; the ports live on the switch's
                        port map, which is where a read fills them in.
                      */}
                      {['router', 'access point'].includes(device.type.toLowerCase()) && (
                        <Button variant="outline" size="xs" onClick={() => launchWinboxDevice(device.id)}>Open in Winbox</Button>
                      )}
                      {device.type.toLowerCase() === 'switch' && (
                        <Button variant="ghost" size="xs" onClick={() => navigate({ page: 'SwitchDetails', deviceId: device.id })}>Ports</Button>
                      )}
                      <Button variant="ghost" size="xs" onClick={() => navigate({ page: 'DeviceEditor', deviceId: device.id })}>Edit</Button>
                      <Button variant="ghost" size="xs" className="text-error" aria-label={`Delete ${device.name}`} title={`Delete ${device.name}`} onClick={() => void deleteDevice(device)}><IconTrash className="size-3.5" /></Button>
                    </div>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
          </div>
          {filtered.length === 0 && <p className="p-6 text-center text-xs text-muted-foreground">No devices match these filters.</p>}
          {filtered.length > limit && (
            <div className="flex justify-center pt-2">
              <Button variant="outline" size="sm" onClick={() => setLimit((value) => value + PAGE_SIZE)}>Show {Math.min(PAGE_SIZE, filtered.length - limit)} more</Button>
            </div>
          )}
        </CardContent>
      </Card>
        </>
      )}
    </div>
  );
}
