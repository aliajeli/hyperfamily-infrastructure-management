import { useEffect, useMemo, useState } from 'react';
import { IconChartHistogram, IconDeviceDesktop, IconPlus, IconSearch, IconTrash, IconServerBolt, IconExternalLink } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, deviceTypeLabel, launchWinboxDevice, type IloRecord } from '@/lib/api';
import { ReportsView } from '@/views/operations-views';
import { statusVariant } from '@/lib/status';
import { useConsole } from '@/state/use-console';
import { PageActions, PageHeading, PageTabs } from '@/components/layout/page-frame';

const PAGE_SIZE = 40;

type IloDraft = {name:string;managementIp:string;esxiVersion:string;serverModel:string};
export function DevicesView({ initialTab = 'devices' }: { initialTab?: 'devices' | 'reports' }) {
  const { devices, branches, navigate, deleteDevice } = useConsole();
  const [query, setQuery] = useState('');
  const [branch, setBranch] = useState('all');
  const [status, setStatus] = useState('all');
  const [deviceType, setDeviceType] = useState('all');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [activeTab, setActiveTab] = useState<'devices' | 'reports' | 'ilo'>(initialTab);
  const [iloRows,setIloRows]=useState<IloRecord[]>([]);
  const [iloDrafts,setIloDrafts]=useState<Record<string,IloDraft>>({});
  const [iloLoading,setIloLoading]=useState(false);
  const [iloBusy,setIloBusy]=useState('');
  const [iloError,setIloError]=useState('');
  const [iloNotice,setIloNotice]=useState('');
  useEffect(()=>{
    if(activeTab!=='ilo')return;
    let active=true;
    setIloLoading(true);
    void api.deviceAccess.ilos().then(rows=>{
      if(!active)return;
      setIloRows(rows);
      setIloDrafts(Object.fromEntries(rows.map(row=>[row.branch_id,{name:row.name,managementIp:row.management_ip,esxiVersion:row.esxi_version,serverModel:row.server_model}])));
      setIloError('');
    }).catch(error=>{if(active)setIloError(error instanceof Error?error.message:'iLO inventory could not be loaded.');})
      .finally(()=>{if(active)setIloLoading(false);});
    return()=>{active=false;};
  },[activeTab]);
  const saveIloInfo=async(row:IloRecord)=>{
    const draft=iloDrafts[row.branch_id];if(!draft)return;
    setIloBusy(row.branch_id);setIloError('');setIloNotice('');
    try{
      await api.deviceAccess.saveIlo(row.branch_id,{...draft,credentialId:row.override_credential_id??null});
      const rows=await api.deviceAccess.ilos();setIloRows(rows);
      setIloDrafts(Object.fromEntries(rows.map(item=>[item.branch_id,{name:item.name,managementIp:item.management_ip,esxiVersion:item.esxi_version,serverModel:item.server_model}])));
      setIloNotice('iLO details saved.');
    }catch(error){setIloError(error instanceof Error?error.message:'iLO details could not be saved.');}
    finally{setIloBusy('');}
  };

  const deviceStats = useMemo(() => ({
    total: devices.length,
    online: devices.filter((device) => device.status === 'Online').length,
    offline: devices.filter((device) => device.status === 'Offline').length,
    attention: devices.filter((device) => device.status === 'Warning' || device.status === 'Maintenance').length,
    unknown: devices.filter((device) => device.status === 'Unknown').length,
    withIp: devices.filter((device) => Boolean(device.ip)).length,
  }), [devices]);

  const availableDeviceTypes = useMemo(() => [...new Set(devices.map((device) => device.type))].sort((a, b) => a.localeCompare(b)), [devices]);

  const filtered = useMemo(() => devices.filter((device) => {
    if (branch !== 'all' && device.branch !== branch) return false;
    if (deviceType !== 'all' && device.type !== deviceType) return false;
    if (status !== 'all' && device.status !== status) return false;
    return (device.name + device.ip + device.type + device.branch).toLowerCase().includes(query.toLowerCase());
  }), [devices, branch, deviceType, status, query]);

  return (
    <div className="flex flex-col gap-3">
      <PageHeading page={activeTab === 'reports' ? 'Reports' : activeTab === 'ilo' ? 'Ilo' : 'Devices'} />
      <PageActions>
        {activeTab !== 'ilo' && activeTab !== 'reports' && <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5" aria-label="Device inventory summary">
          <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/70 px-2 py-1 text-[10px]"><span className="text-muted-foreground">Devices</span><b className="tabular-nums">{deviceStats.total}</b></span>
          <span className="inline-flex items-center gap-1 rounded-md border border-success/20 bg-success/5 px-2 py-1 text-[10px]"><span className="text-muted-foreground">Online</span><b className="tabular-nums text-success">{deviceStats.online}</b></span>
          <span className="inline-flex items-center gap-1 rounded-md border border-error/20 bg-error/5 px-2 py-1 text-[10px]"><span className="text-muted-foreground">Offline</span><b className="tabular-nums text-error">{deviceStats.offline}</b></span>
          <span className="inline-flex items-center gap-1 rounded-md border border-warning/20 bg-warning/5 px-2 py-1 text-[10px]" title="Warning or Maintenance"><span className="text-muted-foreground">Attention</span><b className="tabular-nums text-warning">{deviceStats.attention}</b></span>
          <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/70 px-2 py-1 text-[10px]"><span className="text-muted-foreground">Unknown</span><b className="tabular-nums">{deviceStats.unknown}</b></span>
          <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/70 px-2 py-1 text-[10px]"><span className="text-muted-foreground">With IP</span><b className="tabular-nums">{deviceStats.withIp}</b></span>
        </div>}
        {activeTab === 'devices' && <Button size="sm" onClick={() => navigate({ page: 'DeviceEditor' })}><IconPlus className="size-4" /> Add device</Button>}
      </PageActions>
      <PageTabs><div className="flex min-w-0 flex-wrap items-center gap-2"><div role="tablist" aria-label="Devices workspace" className="inline-flex flex-wrap rounded-lg border border-border bg-secondary/50 p-1">
          <button type="button" role="tab" aria-selected={activeTab === 'devices'} onClick={() => { setActiveTab('devices'); navigate({ page: 'Devices' }); }} className={activeTab === 'devices' ? 'inline-flex items-center gap-2 rounded-md bg-card px-3 py-2 text-xs font-semibold text-foreground shadow-sm' : 'inline-flex items-center gap-2 rounded-md px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground'}>
            <IconDeviceDesktop className="size-4" /> Devices
          </button>
          <button type="button" role="tab" aria-selected={activeTab === 'reports'} onClick={() => { setActiveTab('reports'); navigate({ page: 'Reports' }); }} className={activeTab === 'reports' ? 'inline-flex items-center gap-2 rounded-md bg-card px-3 py-2 text-xs font-semibold text-foreground shadow-sm' : 'inline-flex items-center gap-2 rounded-md px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground'}>
            <IconChartHistogram className="size-4" /> Reports
          </button>
          <button type="button" role="tab" aria-selected={activeTab === 'ilo'} onClick={() => { setActiveTab('ilo'); navigate({ page: 'Devices' }); }} className={activeTab === 'ilo' ? 'inline-flex items-center gap-2 rounded-md bg-card px-3 py-2 text-xs font-semibold text-foreground shadow-sm' : 'inline-flex items-center gap-2 rounded-md px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground'}>
            <IconServerBolt className="size-4" /> iLO
          </button>
        </div>
        {activeTab === 'ilo' && <span className="text-[10px] text-muted-foreground">One management controller per branch</span>}
      </div></PageTabs>
      {activeTab === 'reports' ? (
        <div role="tabpanel" className="min-w-0">
          <ReportsView />
        </div>
      ) : activeTab === 'ilo' ? (
        <div role="tabpanel" className="flex flex-col gap-3">
          {iloError&&<div role="alert" className="rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">{iloError}</div>}
          {iloNotice&&<div role="status" className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">{iloNotice}</div>}
          <Card>
            <CardHeader>
              <div><CardTitle className="flex items-center gap-2"><IconServerBolt className="size-4 text-primary"/> Branch iLO inventory</CardTitle><CardDescription>Manage the HPE iLO address and associated ESXi/server details here. Credentials are assigned centrally in Credential Manager.</CardDescription></div>
              <Badge variant="secondary">{iloRows.length} branches</Badge>
            </CardHeader>
            <CardContent className="space-y-3 pt-3">
              {iloLoading&&<p className="py-5 text-center text-xs text-muted-foreground">Loading iLO records…</p>}
              {!iloLoading&&iloRows.map(row=>{
                const draft=iloDrafts[row.branch_id]??{name:row.name,managementIp:row.management_ip,esxiVersion:row.esxi_version,serverModel:row.server_model};
                return <div key={row.branch_id} className="rounded-lg border border-border/70 bg-secondary/10 p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div><p className="text-xs font-semibold">{row.branch_name}</p><p className="text-[10px] text-muted-foreground">{row.credential_name?'Credential assigned: '+row.credential_name:'No credential assigned'}</p></div>
                    <Badge variant={row.management_ip?'success':'warning'}>{row.management_ip?'Configured':'Needs configuration'}</Badge>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                    <div><Label className="text-[10px]">iLO name</Label><Input className="h-8" value={draft.name} onChange={event=>setIloDrafts(current=>({...current,[row.branch_id]:{...draft,name:event.target.value}}))}/></div>
                    <div><Label className="text-[10px]">Management IP</Label><Input className="h-8" placeholder="192.168.10.10" value={draft.managementIp} onChange={event=>setIloDrafts(current=>({...current,[row.branch_id]:{...draft,managementIp:event.target.value}}))}/></div>
                    <div><Label className="text-[10px]">ESXi version</Label><Input className="h-8" placeholder="VMware ESXi 8.0 U3" value={draft.esxiVersion} onChange={event=>setIloDrafts(current=>({...current,[row.branch_id]:{...draft,esxiVersion:event.target.value}}))}/></div>
                    <div><Label className="text-[10px]">Server model</Label><Input className="h-8" placeholder="HPE ProLiant DL380 Gen10" value={draft.serverModel} onChange={event=>setIloDrafts(current=>({...current,[row.branch_id]:{...draft,serverModel:event.target.value}}))}/></div>
                  </div>
                  <div className="mt-3 flex flex-wrap justify-end gap-2">
                    <Button size="sm" variant="outline" onClick={()=>navigate({page:'Credentials'})}>Assign credentials</Button>
                    <Button size="sm" onClick={()=>void saveIloInfo(row)} disabled={iloBusy===row.branch_id||!draft.name.trim()}>{iloBusy===row.branch_id?'Saving…':row.management_ip?'Save iLO details':'Add iLO'}</Button>
                    <Button size="sm" variant="outline" onClick={()=>navigate({page:'RemoteDesktop',targetType:'ilo',targetId:row.branch_id})} disabled={!row.management_ip||!row.credential_id} title={!row.management_ip?'Add an iLO address first':!row.credential_id?'Assign an iLO credential in Credential Manager':'Open in the internal remote workspace'}><IconExternalLink className="size-3.5"/> Open in Remote</Button>
                  </div>
                </div>;
              })}
              {!iloLoading&&iloRows.length===0&&<p className="py-5 text-center text-xs text-muted-foreground">No branches have been registered yet.</p>}
            </CardContent>
          </Card>
        </div>
      ) : (
        <>


      <Card>
        <CardHeader className="flex flex-col items-stretch gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-1.5"><IconDeviceDesktop className="size-4 text-primary" /> Device inventory</CardTitle>
              <CardDescription>{filtered.length} of {devices.length} devices · status is measured automatically</CardDescription>
            </div>
            <Badge variant="secondary">{filtered.filter((device) => device.ip).length} monitorable</Badge>
          </div>
          <div className="flex w-full min-w-0 flex-nowrap items-center gap-2 overflow-x-auto pb-1">
            <div className="relative min-w-[190px] flex-1">
              <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input aria-label="Search devices" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search devices…" className="h-8 w-full pl-8 text-xs" />
            </div>
            <Select value={branch} onValueChange={setBranch}>
              <SelectTrigger aria-label="Filter devices by branch" className="h-8 w-[150px] shrink-0 text-xs"><SelectValue placeholder="All branches" /></SelectTrigger>
              <SelectContent><SelectItem value="all">All branches</SelectItem>{branches.map((item) => <SelectItem key={item.id} value={item.name}>{item.name}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={deviceType} onValueChange={setDeviceType}>
              <SelectTrigger aria-label="Filter devices by type" className="h-8 w-[160px] shrink-0 text-xs"><SelectValue placeholder="All device types" /></SelectTrigger>
              <SelectContent><SelectItem value="all">All device types</SelectItem>{availableDeviceTypes.map((type) => <SelectItem key={type} value={type}>{deviceTypeLabel(type)}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger aria-label="Filter devices by status" className="h-8 w-[145px] shrink-0 text-xs"><SelectValue placeholder="All statuses" /></SelectTrigger>
              <SelectContent>{['all', 'Online', 'Warning', 'Offline', 'Maintenance', 'Unknown'].map((item) => <SelectItem key={item} value={item}>{item === 'all' ? 'All statuses' : item}</SelectItem>)}</SelectContent>
            </Select>
          </div>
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
                      {device.type.toLowerCase() === 'nvr' && (
                        <Button variant="outline" size="xs" onClick={() => navigate({page:'RemoteDesktop',targetType:'device',targetId:device.id})} disabled={!device.ip} title="Open NVR management inside the app"><IconExternalLink className="size-3.5"/> Open in Remote</Button>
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
