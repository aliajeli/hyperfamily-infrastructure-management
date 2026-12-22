import { useEffect, useMemo, useState } from 'react';
import { IconDeviceDesktop, IconFolderOpen, IconKey, IconRefresh, IconTrash, IconExternalLink } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';

type Credential = { id:string; name:string; username:string; domain:string; assigned_count:number };
type AccessDevice = {
  id:string; name:string; device_type:string; management_ip:string; port:number;
  credential_id:string|null; credential_name:string|null; teamviewer_id:string;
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
  };

  useEffect(()=>{
    void load().catch(e=>setError(e instanceof Error?e.message:'Could not load Device Access settings.'));
  },[]);

  const browse=(app:'winbox'|'teamviewer')=>{
    setError('');
    setNotice('Windows will open its native file picker. After selecting the executable, return here and select Reload status.');
    window.location.assign('/api/v1/device-access/configure/'+app);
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

  const saveDevice=async(d:AccessDevice,port:number,credentialId:string|null)=>{
    try{
      await api.deviceAccess.saveDevice(d.id,{port,credentialId});
      await load();setNotice('Device access settings saved.');
    }catch(e){setError(e instanceof Error?e.message:'Could not save device access.');}
  };

  const saveTeamViewer=async(deviceId:string,teamviewerId:string)=>{
    setError('');setNotice('');
    try{
      await api.deviceAccess.saveTeamViewerId(deviceId,teamviewerId);
      await load();setNotice('TeamViewer ID saved.');
    }catch(e){setError(e instanceof Error?e.message:'Could not save the TeamViewer ID.');}
  };

  const removeCredential=async(id:string)=>{
    if(!window.confirm('Delete this credential?'))return;
    try{await api.deviceAccess.deleteCredential(id);await load();}
    catch(e){setError(e instanceof Error?e.message:'Could not delete credential.');}
  };

  const networkDevices=useMemo(
    ()=>devices.filter(d=>['router','access_point'].includes(d.device_type)),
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
              {settings.launcherReady?'Native launcher is installed and the server signing keys are ready.':'Native launcher is not initialized. Install the latest HyperFamily Windows setup before configuring local applications.'}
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
            <p className="mt-1 text-[11px] text-muted-foreground">
              {settings.configured?'Configured: '+settings.winboxPath:'No Winbox executable is configured on this workstation.'}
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
            <p className="mt-1 text-[11px] text-muted-foreground">
              {settings.teamviewerConfigured?'Configured: '+settings.teamviewerPath:'No TeamViewer executable is configured on this workstation.'}
            </p>
            <Button className="mt-2" size="sm" onClick={()=>browse('teamviewer')} disabled={!settings.launcherReady}>
              <IconFolderOpen className="size-3.5"/> Browse for TeamViewer
            </Button>
          </div>
        </div>
        <p className="text-[11px] text-muted-foreground">
          The native file picker stores the selected executable path in this workstation's local HyperFamily data folder. The executable is not uploaded to the central service, and application passwords are never passed in launch arguments.
        </p>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-1.5"><IconKey className="size-4 text-primary"/> Credential Manager</CardTitle>
          <CardDescription>Shared router credentials; passwords are encrypted and never returned to the browser.</CardDescription>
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
        <p className="text-[11px] text-muted-foreground">Credentials remain reference data in HyperFamily. They are not injected into Winbox command-line arguments; sign in inside Winbox.</p>
        {networkDevices.length===0&&<p className="text-xs text-muted-foreground">No routers or access points are registered.</p>}
        {networkDevices.map(d=><DeviceRow key={d.id} device={d} credentials={credentials} onSave={saveDevice}/>)}
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <div>
          <CardTitle>TeamViewer device access</CardTitle>
          <CardDescription>Assign a TeamViewer partner ID to a device, then launch the local TeamViewer client from this workstation.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 pt-3">
        <p className="text-[11px] text-muted-foreground">Only the partner ID is stored here. TeamViewer handles authentication and prompts for a password unless Easy Access is already configured. HyperFamily never stores or passes a TeamViewer password.</p>
        {devices.length===0&&<p className="text-xs text-muted-foreground">No devices are registered.</p>}
        {devices.map(d=><TeamViewerRow key={d.id} device={d} onSave={saveTeamViewer} launcherReady={settings.launcherReady} teamviewerConfigured={settings.teamviewerConfigured}/>)}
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

function TeamViewerRow({device,onSave,launcherReady,teamviewerConfigured}:{
  device:AccessDevice;
  onSave:(id:string,value:string)=>Promise<void>;
  launcherReady:boolean;
  teamviewerConfigured:boolean;
}){
  const [partnerId,setPartnerId]=useState(device.teamviewer_id||'');
  const [busy,setBusy]=useState(false);
  const save=async()=>{
    setBusy(true);
    try{await onSave(device.id,partnerId.trim());}
    finally{setBusy(false);}
  };
  const launch=()=>window.location.assign('/api/v1/device-access/devices/'+encodeURIComponent(device.id)+'/teamviewer/launch');
  return <div className="grid gap-2 rounded border border-border p-2 sm:grid-cols-[1fr_180px_auto_auto] sm:items-end">
    <div className="min-w-0"><b className="text-xs">{device.name}</b><p className="text-[10px] text-muted-foreground">{device.device_type.replace('_',' ')} · {device.management_ip||'No management IP'}</p></div>
    <div><Label className="text-[10px]">TeamViewer ID</Label><Input value={partnerId} onChange={e=>setPartnerId(e.target.value)} inputMode="numeric" placeholder="123456789" className="h-8"/></div>
    <Button size="sm" variant="outline" onClick={()=>void save()} disabled={busy||partnerId===device.teamviewer_id}>Save ID</Button>
    <Button size="sm" onClick={launch} disabled={!device.teamviewer_id||!launcherReady||!teamviewerConfigured}>Connect</Button>
  </div>;
}
