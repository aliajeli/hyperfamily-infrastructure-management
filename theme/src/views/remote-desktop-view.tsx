import { useEffect, useMemo, useState } from 'react';
import { IconBroadcast, IconDeviceDesktop, IconExternalLink, IconKey, IconRefresh, IconServerBolt, IconShieldCheck, IconWifi } from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { api, deviceTypeLabel, launchRemoteDesktopDevice, launchTeamViewerDevice, type DeviceAccessRecord } from '@/lib/api';
import { useConsole } from '@/state/use-console';

type TargetType='ilo'|'device';
type RemoteTarget={key:string;type:TargetType;targetId:string;row:DeviceAccessRecord};

export function RemoteDesktopView({targetType,targetId}:{targetType?:TargetType;targetId?:string}){
  const {navigate}=useConsole();
  const [rows,setRows]=useState<DeviceAccessRecord[]>([]);
  const [settings,setSettings]=useState({launcherReady:false,teamviewerConfigured:false});
  const [selectedKey,setSelectedKey]=useState('');
  const [allowInvalidTls,setAllowInvalidTls]=useState(false);
  const [frameUrl,setFrameUrl]=useState('');
  const [frameLoading,setFrameLoading]=useState(false);
  const [expiresAt,setExpiresAt]=useState('');
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');

  const load=async()=>{
    const [deviceRows,accessSettings]=await Promise.all([api.deviceAccess.devices(),api.deviceAccess.settings()]);
    setRows(deviceRows);
    setSettings({launcherReady:accessSettings.launcherReady,teamviewerConfigured:accessSettings.teamviewerConfigured});
  };
  useEffect(()=>{
    let active=true;
    void (async()=>{
      try{await load();if(active)setError('');}
      catch(cause){if(active)setError(cause instanceof Error?cause.message:'Remote access targets could not be loaded.');}
      finally{if(active)setLoading(false);}
    })();
    return()=>{active=false;};
  },[]);

  const targets=useMemo<RemoteTarget[]>(()=>rows
    .filter(row=>row.assignment_type==='ilo'||(row.assignment_type==='device'&&row.device_type==='nvr'))
    .map(row=>({key:row.assignment_type+':'+row.target_id,type:row.assignment_type==='ilo'?'ilo':'device',targetId:row.target_id,row})),
  [rows]);
  const selected=targets.find(item=>item.key===selectedKey)??targets.find(item=>item.type===targetType&&item.targetId===targetId)??targets[0];
  const windows=rows.filter(row=>row.assignment_type==='device'&&['checkout','client','server'].includes(row.device_type));
  const remoteCount=targets.length;

  useEffect(()=>{
    if(!selected)return;
    if(selected.key!==selectedKey)setSelectedKey(selected.key);
  },[selected?.key,selectedKey]);

  const connect=async()=>{
    if(!selected)return;
    setBusy(true);setError('');setNotice('');setFrameUrl('');setExpiresAt('');
    try{
      const session=await api.deviceAccess.startRemoteSession(selected.type,selected.targetId,allowInvalidTls);
      setFrameUrl(session.url);setExpiresAt(session.expiresAt);setFrameLoading(true);
      setNotice('Secure in-app management session started for '+session.deviceName+'.');
    }catch(cause){setError(cause instanceof Error?cause.message:'Could not start the internal remote session.');}
    finally{setBusy(false);}
  };

  const stopSession=()=>{setFrameUrl('');setFrameLoading(false);setExpiresAt('');setNotice('Remote view closed.');};

  const selectTarget=(item:RemoteTarget)=>{
    setSelectedKey(item.key);setFrameUrl('');setFrameLoading(false);setExpiresAt('');setError('');setNotice('');
    setAllowInvalidTls(false);
  };

  return (
    <div className="flex flex-col gap-3">
      <section className="relative overflow-hidden rounded-xl border border-border bg-card shadow-sm">
        <div aria-hidden className="pointer-events-none absolute inset-0 opacity-80" style={{background:'radial-gradient(850px 240px at 7% -18%, color-mix(in srgb, var(--primary) 25%, transparent), transparent 62%), radial-gradient(700px 220px at 100% 0%, color-mix(in srgb, #38bdf8 16%, transparent), transparent 60%)'}}/>
        <div className="relative flex flex-wrap items-center gap-3 p-4">
          <div className="grid size-14 shrink-0 place-items-center rounded-2xl border border-primary/20 bg-primary/10 text-primary"><IconBroadcast className="size-8"/></div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold tracking-wide">IN-APP REMOTE WORKSPACE</p>
            <p className="mt-1 text-xs text-muted-foreground">iLO / ESXi and Hikvision NVR management · embedded browser session</p>
            <p className="mt-1 max-w-3xl text-[10px] text-muted-foreground">The management interface is proxied through the HyperFamily service and displayed in this page. Login credentials are retrieved from the vault for this session and the page attempts automatic sign-in.</p>
          </div>
          <Badge variant="outline">{remoteCount} browser targets</Badge>
          <Button size="sm" variant="outline" onClick={()=>navigate({page:'Credentials'})}><IconKey className="size-3.5"/> Credential Manager</Button>
        </div>
      </section>

      {error&&<div role="alert" className="rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">{error}</div>}
      {notice&&<div role="status" className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">{notice}</div>}

      <div className="grid min-w-0 gap-3 xl:grid-cols-[300px_minmax(0,1fr)]">
        <Card className="min-w-0">
          <CardHeader>
            <div><CardTitle className="flex items-center gap-2"><IconServerBolt className="size-4 text-primary"/> Management targets</CardTitle><CardDescription>Registered branch iLO and NVR devices</CardDescription></div>
            <Button size="iconSm" variant="ghost" aria-label="Refresh remote targets" onClick={()=>void load()} disabled={loading}><IconRefresh className="size-3.5"/></Button>
          </CardHeader>
          <CardContent className="space-y-2 pt-2">
            {loading&&<p className="py-5 text-center text-xs text-muted-foreground">Loading remote devices…</p>}
            {!loading&&targets.map(item=>{
              const active=selected?.key===item.key;
              return <button key={item.key} type="button" onClick={()=>selectTarget(item)} className={'w-full rounded-lg border p-2.5 text-left transition-colors '+(active?'border-primary/50 bg-primary/5':'border-border/70 bg-secondary/10 hover:bg-secondary/40')}>
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-xs font-semibold">{item.row.name}</p>
                  <Badge variant={item.type==='ilo'?'info':'outline'}>{item.type==='ilo'?'iLO':'NVR'}</Badge>
                </div>
                <p className="mt-1 truncate text-[10px] text-muted-foreground">{item.row.branch_name} · {item.row.management_ip||'No IP address'}</p>
                <p className="mt-1 text-[10px] text-muted-foreground">{item.row.credential_name?'Credential: '+item.row.credential_name:'Credential not assigned'}</p>
              </button>;
            })}
            {!loading&&targets.length===0&&<div className="rounded-lg border border-dashed border-border p-5 text-center text-xs text-muted-foreground">No iLO or NVR targets found. Add iLO details in Devices and register NVR devices in the inventory.</div>}
            {selected&&(
              <div className="space-y-2 rounded-lg border border-border/70 bg-secondary/20 p-3">
                <div className="flex items-center gap-2"><IconShieldCheck className="size-4 text-success"/><p className="text-xs font-semibold">Session security</p></div>
                <p className="text-[10px] text-muted-foreground">The connection is limited to this registered device and expires after 20 minutes.</p>
                {Boolean(selected.row.secure)&&<label className="flex cursor-pointer items-start gap-2 text-[10px] leading-relaxed">
                  <input type="checkbox" className="mt-0.5" checked={allowInvalidTls} onChange={event=>setAllowInvalidTls(event.target.checked)}/>
                  <span><b>Allow self-signed / untrusted TLS certificate</b><br/>Use only for this known LAN management device when its certificate is self-signed or expired.</span>
                </label>}
                <Button className="w-full" size="sm" onClick={()=>void connect()} disabled={busy||!selected.row.management_ip||!selected.row.credential_id}>
                  <IconWifi className="size-3.5"/>{busy?'Connecting…':'Connect inside HyperFamily'}
                </Button>
                {(!selected.row.management_ip||!selected.row.credential_id)&&<p className="text-[10px] text-warning">{!selected.row.management_ip?'Set a management IP in Devices.':'Assign a credential in Credential Manager.'}</p>}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0 overflow-hidden">
          <CardHeader>
            <div><CardTitle className="flex items-center gap-2"><IconDeviceDesktop className="size-4 text-primary"/> {selected?.row.name??'Remote console'}</CardTitle><CardDescription>{frameUrl?'Internal browser session · automatic sign-in enabled':'Select a target and connect to open its management interface here.'}</CardDescription></div>
            {frameUrl&&<Button size="sm" variant="outline" onClick={stopSession}>Close session</Button>}
          </CardHeader>
          <CardContent className="pt-2">
            {frameUrl?(
              <div className="overflow-hidden rounded-lg border border-border bg-background">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary/30 px-3 py-2">
                  <div className="flex items-center gap-2 text-[10px] text-muted-foreground"><span className="size-2 rounded-full bg-success"/><span>Embedded management session</span>{expiresAt&&<span>· Expires {new Date(expiresAt).toLocaleTimeString()}</span>}</div>
                  <Badge variant="success">Inside app</Badge>
                </div>
                {frameLoading&&<p className="px-3 py-1 text-[10px] text-muted-foreground">Loading device interface…</p>}
                <iframe key={frameUrl} title={(selected?.row.name??'Device')+' management interface'} src={frameUrl} sandbox="allow-scripts allow-forms allow-downloads" referrerPolicy="no-referrer" onLoad={()=>setFrameLoading(false)} className="h-[72vh] min-h-[520px] w-full border-0 bg-white"/>
              </div>
            ):(
              <div className="grid min-h-[520px] place-items-center rounded-lg border border-dashed border-border bg-secondary/10 p-8 text-center">
                <div className="max-w-md"><div className="mx-auto grid size-14 place-items-center rounded-2xl bg-primary/10 text-primary"><IconBroadcast className="size-7"/></div><p className="mt-3 text-sm font-semibold">Remote console is ready</p><p className="mt-1 text-xs leading-relaxed text-muted-foreground">Connect to an iLO or NVR from the left panel. HyperFamily opens the management page in a sandboxed in-app frame and tries to fill the assigned username and password automatically.</p></div>
              </div>
            )}
            <p className="mt-2 text-[10px] text-muted-foreground">Note: devices using ActiveX, native browser plugins, WebSockets on nonstandard ports, or multi-host redirection may not be fully compatible with an HTTP reverse-proxy session. The embedded web console supports standard HTML/JavaScript management pages.</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><div><CardTitle className="flex items-center gap-2"><IconDeviceDesktop className="size-4 text-primary"/> Windows remote endpoints</CardTitle><CardDescription>Checkout, Client and Server still use the installed Windows RDP client. Credentials are inherited from Credential Manager.</CardDescription></div></CardHeader>
        <CardContent className="space-y-2 pt-2">
          {!settings.launcherReady&&<p className="rounded-md border border-warning/30 bg-warning/10 p-2 text-[10px] text-warning">The HyperFamily Windows launcher is not ready on this workstation.</p>}
          {windows.map(row=>(
            <div key={row.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 p-2.5">
              <div className="min-w-0 flex-1"><p className="truncate text-xs font-semibold">{row.name}</p><p className="text-[10px] text-muted-foreground">{deviceTypeLabel(row.device_type)} · {row.branch_name} · {row.management_ip}</p></div>
              <Badge variant={row.credential_id?'success':'warning'}>{row.credential_name||'No credential'}</Badge>
              <Button size="sm" onClick={()=>launchRemoteDesktopDevice(row.id)} disabled={!settings.launcherReady||!row.management_ip||!row.credential_id}>RDP</Button>
              {row.device_type==='client'&&<Button size="sm" variant="outline" onClick={()=>launchTeamViewerDevice(row.id)} disabled={!settings.launcherReady||!settings.teamviewerConfigured||!row.management_ip}>TeamViewer LAN</Button>}
            </div>
          ))}
          {!windows.length&&<p className="py-4 text-center text-xs text-muted-foreground">No Checkout, Client or Server endpoints are registered.</p>}
        </CardContent>
      </Card>
    </div>
  );
}
