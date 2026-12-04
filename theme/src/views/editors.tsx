import { useState } from 'react';
import { IconArrowLeft, IconBuildingWarehouse, IconDeviceDesktop, IconTrash } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { deviceTypeOptions } from '@/lib/api';
import { isIpv4, useConsole } from '@/state/use-console';

const EMPTY_BRANCH = { name: '', warehouseId: '', manager: '', managerPhone: '', deputy: '', deputyPhone: '', links: ['', '', ''] as [string, string, string] };

/** Full-page branch form: grouped fields, inline validation, live summary. */
export function BranchEditorView({ branchId }: { branchId?: string }) {
  const { branches, navigate, saveBranch, deleteBranch } = useConsole();
  const existing = branches.find((branch) => branch.id === branchId);
  const [values, setValues] = useState(() => existing
    ? { name: existing.name, warehouseId: existing.warehouseId, manager: existing.manager, managerPhone: existing.managerPhone, deputy: existing.deputy, deputyPhone: existing.deputyPhone, links: [...existing.links] as [string, string, string] }
    : EMPTY_BRANCH);
  const [busy, setBusy] = useState(false);

  const set = (key: keyof typeof values, value: string) => setValues((current) => ({ ...current, [key]: value }));
  const setLink = (index: number, value: string) => setValues((current) => {
    const links = [...current.links] as [string, string, string];
    links[index] = value;
    return { ...current, links };
  });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const ok = await saveBranch({ id: existing?.id, values });
    setBusy(false);
    if (!ok) return;
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="iconSm" onClick={() => navigate(existing ? { page: 'Branch', branchId: existing.id } : { page: 'Branches' })} aria-label="Back"><IconArrowLeft className="size-4" /></Button>
        <div>
          <h2 className="text-base font-semibold leading-tight">{existing ? 'Edit branch' : 'Add branch'}</h2>
          <p className="text-[11px] text-muted-foreground">Changes are written to the central SQLite inventory.</p>
        </div>
      </div>

      <form onSubmit={submit} className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="flex flex-col gap-3">
          <Card>
            <CardHeader><div><CardTitle>Identity</CardTitle><CardDescription>Branch name and warehouse reference</CardDescription></div></CardHeader>
            <CardContent className="grid gap-3 pt-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="name">Branch name *</Label>
                <Input id="name" value={values.name} onChange={(event) => set('name', event.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="warehouse">Warehouse ID *</Label>
                <Input id="warehouse" value={values.warehouseId} onChange={(event) => set('warehouseId', event.target.value)} required />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><div><CardTitle>Contacts</CardTitle><CardDescription>Manager and deputy escalation details</CardDescription></div></CardHeader>
            <CardContent className="grid gap-3 pt-3 sm:grid-cols-2">
              {([['manager', 'Manager name *'], ['managerPhone', 'Manager phone *'], ['deputy', 'Deputy name'], ['deputyPhone', 'Deputy phone']] as const).map(([key, label]) => (
                <div key={key} className="space-y-1.5">
                  <Label htmlFor={key}>{label}</Label>
                  <Input id={key} value={values[key]} onChange={(event) => set(key, event.target.value)} />
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><div><CardTitle>Links</CardTitle><CardDescription>Optional documentation or portal URLs</CardDescription></div></CardHeader>
            <CardContent className="grid gap-3 pt-3">
              {[0, 1, 2].map((index) => (
                <div key={index} className="space-y-1.5">
                  <Label htmlFor={'link' + index}>Link {index + 1}</Label>
                  <Input id={'link' + index} value={values.links[index]} onChange={(event) => setLink(index, event.target.value)} placeholder="https://" />
                </div>
              ))}
            </CardContent>
          </Card>
        </div>

        <div className="flex flex-col gap-3">
          <Card>
            <CardHeader><div><CardTitle className="flex items-center gap-1.5"><IconBuildingWarehouse className="size-4 text-primary" /> Summary</CardTitle></div></CardHeader>
            <CardContent className="space-y-2 pt-2 text-xs">
              <div className="rounded-md border border-border/70 bg-secondary/40 p-2">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Branch</p>
                <p className="font-semibold">{values.name || 'Unnamed branch'}</p>
                <p className="text-[10px] text-muted-foreground">{values.warehouseId || 'No warehouse id'}</p>
              </div>
              <div className="rounded-md border border-border/70 bg-secondary/40 p-2">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Manager</p>
                <p className="font-semibold">{values.manager || '—'}</p>
                <p className="text-[10px] text-muted-foreground">{values.managerPhone || 'No phone'}</p>
              </div>
              <div className="flex flex-col gap-2 pt-1">
                <Button type="submit" size="sm" disabled={busy}>{busy ? 'Saving…' : existing ? 'Save changes' : 'Create branch'}</Button>
                <Button type="button" variant="outline" size="sm" onClick={() => navigate({ page: 'Branches' })}>Cancel</Button>
                {existing && (
                  <Button type="button" variant="destructive" size="sm" onClick={() => void deleteBranch(existing)}><IconTrash className="size-4" /> Delete branch</Button>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      </form>
    </div>
  );
}

/** Full-page device form with the same validation rules as the service. */
export function DeviceEditorView({ deviceId }: { deviceId?: string }) {
  const { devices, branches, navigate, saveDevice } = useConsole();
  const existing = devices.find((device) => device.id === deviceId);
  const [name, setName] = useState(existing?.name ?? '');
  const [type, setType] = useState(existing?.type ?? 'Router');
  const [ip, setIp] = useState(existing?.ip ?? '');
  const [branchId, setBranchId] = useState(() => branches.find((branch) => branch.name === existing?.branch)?.id ?? branches[0]?.id ?? '');
  const [busy, setBusy] = useState(false);

  const statusVariant: 'success' | 'warning' | 'error' | 'info' =
    existing?.status === 'Online' ? 'success' : existing?.status === 'Offline' ? 'error' : existing?.status === 'Maintenance' ? 'info' : 'warning';
  const ipValid = ip.trim() === '' || isIpv4(ip);
  const duplicates = ip.trim() !== '' && devices.some((device) => device.ip === ip.trim() && device.id !== existing?.id);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    await saveDevice({ id: existing?.id, name, type, ip, branchId });
    setBusy(false);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="iconSm" onClick={() => navigate({ page: 'Devices' })} aria-label="Back"><IconArrowLeft className="size-4" /></Button>
        <div>
          <h2 className="text-base font-semibold leading-tight">{existing ? 'Edit device' : 'Add device'}</h2>
          <p className="text-[11px] text-muted-foreground">Only devices with a management IP take part in ICMP monitoring.</p>
        </div>
      </div>

      <form onSubmit={submit} className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_280px]">
        <Card>
          <CardHeader><div><CardTitle>Device details</CardTitle><CardDescription>Identity, placement and management address</CardDescription></div></CardHeader>
          <CardContent className="grid gap-3 pt-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="device-name">Device name *</Label>
              <Input id="device-name" value={name} onChange={(event) => setName(event.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label>Type</Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{deviceTypeOptions.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Branch *</Label>
              <Select value={branchId} onValueChange={setBranchId}>
                <SelectTrigger><SelectValue placeholder="Select a branch" /></SelectTrigger>
                <SelectContent>{branches.map((branch) => <SelectItem key={branch.id} value={branch.id}>{branch.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Status</Label>
              {/*
                Status is measured, never chosen. Showing a disabled field here
                is deliberate: it explains where the value comes from instead of
                removing the concept and leaving the operator to wonder.
              */}
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-secondary/40 px-2.5 py-2">
                <Badge variant={statusVariant}>{existing?.status ?? 'Unknown'}</Badge>
                <span className="text-[11px] text-muted-foreground">
                  {existing
                    ? 'Measured automatically by the ICMP probe, every monitoring interval.'
                    : 'Starts as Unknown. It is measured as soon as you save, then on every monitoring interval.'}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Change the interval in <b>Settings → Monitoring policy</b>. A device with no management IP address cannot
                be measured and stays Unknown.
              </p>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="device-ip">Management IP *</Label>
              <Input id="device-ip" value={ip} onChange={(event) => setIp(event.target.value)} placeholder="192.168.10.31" required />
              {!ipValid && <p className="text-[11px] text-error">Enter a valid IPv4 address.</p>}
              {ipValid && duplicates && <p className="text-[11px] text-warning">Another device already uses this address.</p>}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><div><CardTitle className="flex items-center gap-1.5"><IconDeviceDesktop className="size-4 text-primary" /> Summary</CardTitle></div></CardHeader>
          <CardContent className="space-y-2 pt-2 text-xs">
            <div className="rounded-md border border-border/70 bg-secondary/40 p-2">
              <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Device</p>
              <p className="font-semibold">{name || 'Unnamed device'}</p>
              <p className="text-[10px] text-muted-foreground">{type} · {branches.find((branch) => branch.id === branchId)?.name ?? 'No branch'}</p>
            </div>
            <div className="rounded-md border border-border/70 bg-secondary/40 p-2">
              <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Monitoring</p>
              <Badge variant={ipValid && ip.trim() && !duplicates ? 'success' : 'warning'} className="mt-1">
                {ipValid && ip.trim() && !duplicates ? 'ICMP eligible' : 'Not monitorable'}
              </Badge>
              <p className="mt-1.5 text-[10px] text-muted-foreground">
                {ipValid && ip.trim() && !duplicates
                  ? 'Status is checked automatically for this address.'
                  : 'Add a valid management IP to enable automatic status.'}
              </p>
            </div>
            <div className="flex flex-col gap-2 pt-1">
              <Button type="submit" size="sm" disabled={busy || !ipValid || duplicates}>{busy ? 'Saving…' : existing ? 'Save changes' : 'Create device'}</Button>
              <Button type="button" variant="outline" size="sm" onClick={() => navigate({ page: 'Devices' })}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      </form>
    </div>
  );
}
