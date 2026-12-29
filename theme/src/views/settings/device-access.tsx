import { useEffect, useMemo, useState } from 'react';
import { IconDeviceDesktop, IconFolderOpen, IconKey, IconRefresh, IconTrash, IconExternalLink } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, configureNativeApplication, launchTeamViewerDevice } from '@/lib/api';

type Credential = { id:string; name:string; username:string; domain:string; assigned_count:number };
type AccessDevice = {
  id:string; target_id:string; assignment_type:'device'|'ilo'; name:string; device_type:string; management_ip:string; port:number;
  secure:number|boolean; credential_id:string|null; credential_name:string|null;
};
type NativeSettings = {
  launcherReady:boolean; winboxPath:string; configured:boolean;
  teamviewerPath:string; teamviewerConfigured:boolean;
};

export function DeviceAccessSettings() {
  const [credentials,setCredentials]=useState<Credential[]>([]);
  const [devices,setDevices]=useState<AccessDevice[]>([]);
  const [name,setName]=useState('');
  const [username,setUsername]=useState('');
  const [password,setPassword]=useState('');
  const [domain,setDomain]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [settings,setSettings]=useState<NativeSettings>({
    launcherReady:false,winboxPath:'',configured:false,teamviewerPath:'',teamviewerConfigured:false
  });

  const load=async()=>{
    const [c,d,w]=await Promise.all([
      api.deviceAccess.credentials(),api.deviceAccess.devices(),api.deviceAccess.settings()
    ]);
    setCredentials(c);setDevices(d);setSettings(w);
    return w;
  };

  useEffect(()=>{
    void load().catch(e=>setError(e instanceof Error?e.message:'Could not load Device Access settings.'));
  },[]);

  const browse=async(app:'winbox'|'teamviewer')=>{
    setError('');
    const previous = app === 'winbox' ? settings.winboxPath : settings.teamviewerPath;
    setNotice('Select the executable in the Windows file picker. HyperFamily will refresh the selected path automatically.');
    await configureNativeApplication(app);
    for(let attempt=0;attempt<20;attempt++){
      await new Promise(resolve=>window.setTimeout(resolve,500));
      try{
        const next=await load();
        const selected=app==='winbox'?next.winboxPath:next.teamviewerPath;
        if(selected&&selected!==previous){
          setNotice(`${selected} is now the selected ${app==='winbox'?'Winbox':'TeamViewer'} executable.`);
          return;
        }
      }catch(e){setError(e instanceof Error?e.message:'Could not refresh application settings.');return;}
    }
    await load();
    setNotice('Application selection dialog closed. Current configuration has been refreshed.');
  };

  const changeTeamViewerPassword=async()=>{
    setError('');
    setNotice('A secure Windows dialog will open to set the shared TeamViewer LAN password.');
    await configureNativeApplication('teamviewer-password');
  };

  const addCredential=async()=>{
    setBusy(true);setError('');
    try{
      await api.deviceAccess.createCredential({name,username,password,domain});
      setName('');setUsername('');setPassword('');setDomain('');
      await load();setNotice('Credential saved encrypted.');
    }catch(e){setError(e instanceof Error?e.message:'Could not save credential.');}
    finally{setBusy(false);}
  };

  const saveDevice=async(d:AccessDevice,port:number,credentialId:string|null,secure=Boolean(d.secure))=>{
    try{
      await api.deviceAccess.saveDevice(d.id,{port,credentialId,secure});
      await load();setNotice('Device access settings saved.');
    }catch(e){setError(e instanceof Error?e.message:'Could not save device access.');}
  };

  const removeCredential=async(id:string)=>{
    if(!window.confirm('Delete this credential?'))return;
    try{await api.deviceAccess.deleteCredential(id);await load();}
    catch(e){setError(e instanceof Error?e.message:'Could not delete credential.');}
  };

  const networkDevices=useMemo(
    ()=>devices.filter(d=>d.assignment_type==='device'&&['router','access_point'].includes(d.device_type)),
    [devices]
  );
  const browserManagementDevices=useMemo(
    ()=>devices.filter(d=>d.assignment_type==='ilo'||d.device_type==='nvr'),
    [devices]
  );

  return <div className="space-y-3">
    {error&&<p role="alert" className="rounded border border-error/30 bg-error/10 p-2 text-xs text-error">{error}</p>}
    {notice&&<p role="status" className="rounded border border-success/30 bg-success/10 p-2 text-xs">{notice}</p>}

    <Card>
      <CardHeader>
        <div>
          <CardTitle>Native Application Launcher</CardTitle>
          <CardDescription>
            Applications are configured locally on this Windows workstation and launched in the signed-in user's desktop session.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-secondary/30 p-2">
          <div className="min-w-0">
            <p className="text-xs font-semibold">HyperFamily Launcher</p>
            <p className="text-[11px] text-muted-foreground">
              {settings.launcherReady?'Native launcher is installed and its Windows protocol registration is verified.':'Native launcher is not installed or registered on this workstation. Install the latest HyperFamily Windows setup before configuring local applications.'}
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={()=>void load()}>
            <IconRefresh className="size-3.5"/> Reload status
          </Button>
        </div>

        <div className="grid gap-2 md:grid-cols-2">
          <div className="rounded-md border border-border p-3">
            <div className="flex items-center gap-2">
              <IconDeviceDesktop className="size-4 text-primary"/>
              <p className="text-xs font-semibold">Winbox</p>
            </div>
            <p className="mt-1 break-all text-[11px] text-muted-foreground">
              {settings.configured?'Selected: '+settings.winboxPath:'No Winbox executable is configured on this workstation.'}
            </p>
            <Button className="mt-2" size="sm" onClick={()=>browse('winbox')} disabled={!settings.launcherReady}>
              <IconFolderOpen className="size-3.5"/> Browse for Winbox
            </Button>
          </div>
          <div className="rounded-md border border-border p-3">
            <div className="flex items-center gap-2">
              <IconExternalLink className="size-4 text-primary"/>
              <p className="text-xs font-semibold">TeamViewer</p>
            </div>
            <p className="mt-1 break-all text-[11px] text-muted-foreground">
              {settings.teamviewerConfigured?'Selected: '+settings.teamviewerPath:'No TeamViewer executable is configured on this workstation.'}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" onClick={()=>void browse('teamviewer')} disabled={!settings.launcherReady}>
                <IconFolderOpen className="size-3.5"/> Browse for TeamViewer
              </Button>
              <Button size="sm" variant="outline" onClick={()=>void changeTeamViewerPassword()} disabled={!settings.launcherReady}>
                <IconKey className="size-3.5"/> Change LAN password
              </Button>
            </div>
          </div>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Selected executable paths are stored locally and are never uploaded. The shared TeamViewer LAN password is stored in this Windows user's Credential Manager and is not included in launch tickets.
        </p>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-1.5"><IconKey className="size-4 text-primary"/> Credential Manager</CardTitle>
          <CardDescription>Reusable credentials for routers, access points, Windows Remote Desktop and branch iLO. Passwords are encrypted and never returned in inventory lists.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 pt-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <div><Label>Name</Label><Input value={name} onChange={e=>setName(e.target.value)} placeholder="MikroTik Admin"/></div>
          <div><Label>Username</Label><Input value={username} onChange={e=>setUsername(e.target.value)} autoComplete="off"/></div>
          <div><Label>Password</Label><Input type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="new-password"/></div>
          <div><Label>Domain (optional)</Label><Input value={domain} onChange={e=>setDomain(e.target.value)} placeholder="Leave empty for devices without a domain"/></div>
        </div>
        <Button size="sm" onClick={()=>void addCredential()} disabled={busy||!name.trim()||!username.trim()||!password}>Add credential</Button>
        {credentials.map(c=><div key={c.id} className="flex items-center gap-2 rounded border border-border p-2 text-xs">
          <div className="min-w-0 flex-1"><b>{c.name}</b><p className="text-muted-foreground">{c.username}{c.domain?' @ '+c.domain:''} · {c.assigned_count} assigned</p></div>
          <Button size="xs" variant="ghost" onClick={()=>void removeCredential(c.id)} disabled={c.assigned_count>0} title={c.assigned_count?'Unassign from devices first':'Delete credential'}><IconTrash className="size-3.5"/></Button>
        </div>)}
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-1.5"><IconDeviceDesktop className="size-4 text-primary"/> Router & Access Point access</CardTitle>
          <CardDescription>Set a management port and optionally assign a saved credential. Port defaults to 2121.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 pt-3">
        <p className="text-[11px] text-muted-foreground">Assigned credentials are securely retrieved by the local launcher through a one-time loopback handoff and supplied to Winbox for automatic sign-in.</p>
        {networkDevices.length===0&&<p className="text-xs text-muted-foreground">No routers or access points are registered.</p>}
        {networkDevices.map(d=><DeviceRow key={d.id} device={d} credentials={credentials} onSave={saveDevice}/>)}
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-1.5"><IconDeviceDesktop className="size-4 text-primary"/> Browser management access</CardTitle>
          <CardDescription>Configure the HTTP/HTTPS protocol, TCP port and Credential Manager assignment for NVRs and branch iLO controllers.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 pt-3">
        <p className="text-[11px] text-muted-foreground">Defaults are HTTP/80 for NVR and HTTPS/443 for iLO. Use the actual Web UI port configured on the device. Redirects to the same IP on ports 80 or 443 are supported.</p>
        {browserManagementDevices.length===0&&<p className="text-xs text-muted-foreground">No NVR or iLO management endpoints are registered.</p>}
        {browserManagementDevices.map(d=><BrowserDeviceRow key={d.id} device={d} credentials={credentials} onSave={saveDevice}/>)}
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <div>
          <CardTitle>TeamViewer device access</CardTitle>
          <CardDescription>Connect to Client computers over the local network using their management IP addresses.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 pt-3">
        <p className="text-[11px] text-muted-foreground">Connections use each Client's management IP. The default shared password is FMR@ICT; it can be changed above. Incoming LAN connections must be enabled on each remote TeamViewer client.</p>
        {devices.filter(d=>d.device_type==='client').length===0&&<p className="text-xs text-muted-foreground">No Client devices are registered.</p>}
        {devices.filter(d=>d.device_type==='client').map(d=><TeamViewerRow key={d.id} device={d} launcherReady={settings.launcherReady} teamviewerConfigured={settings.teamviewerConfigured}/>)}
      </CardContent>
    </Card>
  </div>;
}

function DeviceRow({device,credentials,onSave}:{device:AccessDevice;credentials:Credential[];onSave:(d:AccessDevice,p:number,c:string|null)=>Promise<void>}){
  const [port,setPort]=useState(String(device.port||2121));
  const [credential,setCredential]=useState(device.credential_id||'none');
  return <div className="grid gap-2 rounded border border-border p-2 sm:grid-cols-[1fr_110px_1fr_auto] sm:items-end">
    <div className="min-w-0"><b className="text-xs">{device.name}</b><p className="text-[10px] text-muted-foreground">{device.device_type.replace('_',' ')} · {device.management_ip||'No IP'}</p></div>
    <div><Label className="text-[10px]">Port</Label><Input type="number" min="1" max="65535" value={port} onChange={e=>setPort(e.target.value)} className="h-8"/></div>
    <div><Label className="text-[10px]">Credential</Label><Select value={credential} onValueChange={setCredential}><SelectTrigger className="h-8"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="none">No credential</SelectItem>{credentials.map(c=><SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent></Select></div>
    <Button size="sm" onClick={()=>void onSave(device,Number(port),credential==='none'?null:credential)}>Save</Button>
  </div>;
}

function BrowserDeviceRow({device,credentials,onSave}:{device:AccessDevice;credentials:Credential[];onSave:(d:AccessDevice,p:number,c:string|null,secure:boolean)=>Promise<void>}){
  const [port,setPort]=useState(String(device.port||(device.assignment_type==='ilo'?443:80)));
  const [secure,setSecure]=useState(Boolean(device.secure));
  const [credential,setCredential]=useState(device.credential_id||'none');
  return <div className="grid gap-2 rounded border border-border p-2 lg:grid-cols-[1fr_100px_110px_1fr_auto] lg:items-end">
    <div className="min-w-0"><b className="text-xs">{device.name}</b><p className="text-[10px] text-muted-foreground">{device.assignment_type==='ilo'?'iLO':'NVR'} · {device.management_ip||'No IP'}</p></div>
    <div><Label className="text-[10px]">Protocol</Label><Select value={secure?'https':'http'} onValueChange={value=>setSecure(value==='https')}><SelectTrigger className="h-8"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="http">HTTP</SelectItem><SelectItem value="https">HTTPS</SelectItem></SelectContent></Select></div>
    <div><Label className="text-[10px]">TCP port</Label><Input type="number" min="1" max="65535" value={port} onChange={event=>setPort(event.target.value)} className="h-8"/></div>
    <div><Label className="text-[10px]">Credential</Label><Select value={credential} onValueChange={setCredential}><SelectTrigger className="h-8"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="none">No credential</SelectItem>{credentials.map(item=><SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent></Select></div>
    <Button size="sm" onClick={()=>void onSave(device,Number(port),credential==='none'?null:credential,secure)} disabled={!port||!Number.isInteger(Number(port))||Number(port)<1||Number(port)>65535}>Save</Button>
  </div>;
}

function TeamViewerRow({device,launcherReady,teamviewerConfigured}:{
  device:AccessDevice;
  launcherReady:boolean;
  teamviewerConfigured:boolean;
}){
  const launch=()=>launchTeamViewerDevice(device.id);
  return <div className="grid gap-2 rounded border border-border p-2 sm:grid-cols-[1fr_auto] sm:items-center">
    <div className="min-w-0"><b className="text-xs">{device.name}</b><p className="text-[10px] text-muted-foreground">Client · {device.management_ip||'No management IP'}</p></div>
    <Button size="sm" onClick={launch} disabled={!device.management_ip||!launcherReady||!teamviewerConfigured}>Connect over LAN</Button>
  </div>;
}
