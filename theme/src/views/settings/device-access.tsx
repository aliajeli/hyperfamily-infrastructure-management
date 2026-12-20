import { useEffect, useRef, useState } from 'react';
import { IconDeviceDesktop, IconFolderOpen, IconKey, IconRefresh, IconTrash } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';

type Credential = { id:string; name:string; username:string; domain:string; assigned_count:number };
type AccessDevice = { id:string; name:string; device_type:string; management_ip:string; port:number; credential_id:string|null; credential_name:string|null };
type WinboxSettings = { winboxPath:string; configured:boolean };
export function DeviceAccessSettings() {
 const [credentials,setCredentials]=useState<Credential[]>([]); const [devices,setDevices]=useState<AccessDevice[]>([]);
 const [name,setName]=useState(''); const [username,setUsername]=useState(''); const [password,setPassword]=useState(''); const [domain,setDomain]=useState('');
 const [busy,setBusy]=useState(false); const [winboxBusy,setWinboxBusy]=useState(false); const [error,setError]=useState(''); const [notice,setNotice]=useState('');
 const [winboxSettings,setWinboxSettings]=useState<WinboxSettings>({winboxPath:'',configured:false}); const fileInputRef=useRef<HTMLInputElement>(null);
 const load=async()=>{const [c,d,w]=await Promise.all([api.deviceAccess.credentials(),api.deviceAccess.devices(),api.deviceAccess.settings()]);setCredentials(c);setDevices(d);setWinboxSettings(w);};
 useEffect(()=>{void load().catch(e=>setError(e instanceof Error?e.message:'Could not load Device Access settings.'));},[]);
 const browseWinbox=()=>{setError('');fileInputRef.current?.click();};
 const uploadWinbox=async(file:File|null)=>{if(!file)return;setError('');setNotice('');if(!['winbox.exe','winbox64.exe'].includes(file.name.toLowerCase())){setError('Select winbox.exe or winbox64.exe.');return;}if(file.size<1||file.size>50*1024*1024){setError('The Winbox executable must be smaller than 50 MB.');return;}setWinboxBusy(true);try{const saved=await api.deviceAccess.uploadWinbox(file);setWinboxSettings(saved);setNotice('Winbox executable uploaded and configured successfully.');}catch(e){setError(e instanceof Error?e.message:'Could not save the Winbox executable.');}finally{setWinboxBusy(false);}};
 const addCredential=async()=>{setBusy(true);setError('');try{await api.deviceAccess.createCredential({name,username,password,domain});setName('');setUsername('');setPassword('');setDomain('');await load();setNotice('Credential saved encrypted.');}catch(e){setError(e instanceof Error?e.message:'Could not save credential.');}finally{setBusy(false);}};
 const saveDevice=async(d:AccessDevice,port:number,credentialId:string|null)=>{try{await api.deviceAccess.saveDevice(d.id,{port,credentialId});await load();}catch(e){setError(e instanceof Error?e.message:'Could not save device access.');}};
 const removeCredential=async(id:string)=>{if(!window.confirm('Delete this credential?'))return;try{await api.deviceAccess.deleteCredential(id);await load();}catch(e){setError(e instanceof Error?e.message:'Could not delete credential.');}};
 return <div className="space-y-3">
  {error&&<p role="alert" className="rounded border border-error/30 bg-error/10 p-2 text-xs text-error">{error}</p>}
  {notice&&<p role="status" className="rounded border border-success/30 bg-success/10 p-2 text-xs">{notice}</p>}
  <Card><CardHeader><div><CardTitle>Winbox application</CardTitle><CardDescription>Select the Winbox executable from this PC. HyperFamily stores a managed local copy for the Windows launcher.</CardDescription></div></CardHeader>
   <CardContent className="space-y-2 pt-3">
    <div className="flex flex-wrap items-center gap-2">
     <Button size="sm" onClick={browseWinbox} disabled={winboxBusy}><IconFolderOpen className="size-3.5"/> {winboxBusy?'Uploading…':'Browse for Winbox'}</Button>
     <input ref={fileInputRef} type="file" accept=".exe,application/x-msdownload" className="hidden" tabIndex={-1} aria-hidden="true" onChange={event=>{const file=event.currentTarget.files?.[0]??null;event.currentTarget.value='';void uploadWinbox(file);}}/>
     <Button size="sm" variant="outline" onClick={()=>void load()} disabled={winboxBusy}><IconRefresh className="size-3.5"/> Reload</Button>
    </div>
    <p className="text-[11px] text-muted-foreground">{winboxSettings.configured?'Configured executable: '+winboxSettings.winboxPath.split(/[\\/]/).pop():'No Winbox executable is configured yet.'}</p>
    <p className="text-[11px] text-muted-foreground">Browse opens the standard file chooser in this browser. The selected file is validated and copied into the local HyperFamily data folder so the Windows launcher can start it later. The source file is not modified.</p>
   </CardContent>
  </Card>
  <Card><CardHeader><div><CardTitle className="flex items-center gap-1.5"><IconKey className="size-4 text-primary"/> Credential Manager</CardTitle><CardDescription>Shared credentials; passwords are encrypted and never returned to the browser.</CardDescription></div></CardHeader>
   <CardContent className="space-y-3 pt-3">
    <div className="grid gap-2 sm:grid-cols-2"><div><Label>Name</Label><Input value={name} onChange={e=>setName(e.target.value)} placeholder="MikroTik Admin"/></div><div><Label>Username</Label><Input value={username} onChange={e=>setUsername(e.target.value)} autoComplete="off"/></div><div><Label>Password</Label><Input type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="new-password"/></div><div><Label>Domain (optional)</Label><Input value={domain} onChange={e=>setDomain(e.target.value)} placeholder="Leave empty for devices without a domain"/></div></div>
    <Button size="sm" onClick={()=>void addCredential()} disabled={busy||!name.trim()||!username.trim()||!password}>Add credential</Button>
    {credentials.map(c=><div key={c.id} className="flex items-center gap-2 rounded border border-border p-2 text-xs"><div className="min-w-0 flex-1"><b>{c.name}</b><p className="text-muted-foreground">{c.username}{c.domain?' @ '+c.domain:''} · {c.assigned_count} assigned</p></div><Button size="xs" variant="ghost" onClick={()=>void removeCredential(c.id)} disabled={c.assigned_count>0} title={c.assigned_count?'Unassign from devices first':'Delete credential'}><IconTrash className="size-3.5"/></Button></div>)}
   </CardContent>
  </Card>
  <Card><CardHeader><div><CardTitle className="flex items-center gap-1.5"><IconDeviceDesktop className="size-4 text-primary"/> Router & Access Point access</CardTitle><CardDescription>Set a management port and optionally assign a saved credential. Port defaults to 2121.</CardDescription></div></CardHeader>
   <CardContent className="space-y-2 pt-3">
    <p className="text-[11px] text-muted-foreground">Assigned credentials are stored encrypted for centralized reference. Passwords are not injected into Winbox command-line arguments; sign in inside Winbox to prevent exposure to other local processes.</p>
    {devices.length===0&&<p className="text-xs text-muted-foreground">No routers or access points are registered.</p>}
    {devices.map(d=><DeviceRow key={d.id} device={d} credentials={credentials} onSave={saveDevice}/>)}
   </CardContent>
  </Card>
 </div>;
}
function DeviceRow({device,credentials,onSave}:{device:AccessDevice;credentials:Credential[];onSave:(d:AccessDevice,p:number,c:string|null)=>Promise<void>}){
 const [port,setPort]=useState(String(device.port||2121));const [credential,setCredential]=useState(device.credential_id||'none');
 return <div className="grid gap-2 rounded border border-border p-2 sm:grid-cols-[1fr_110px_1fr_auto] sm:items-end">
  <div className="min-w-0"><b className="text-xs">{device.name}</b><p className="text-[10px] text-muted-foreground">{device.device_type.replace('_',' ')} · {device.management_ip||'No IP'}</p></div>
  <div><Label className="text-[10px]">Port</Label><Input type="number" min="1" max="65535" value={port} onChange={e=>setPort(e.target.value)} className="h-8"/></div>
  <div><Label className="text-[10px]">Credential</Label><Select value={credential} onValueChange={setCredential}><SelectTrigger className="h-8"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="none">No credential</SelectItem>{credentials.map(c=><SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent></Select></div>
  <Button size="sm" onClick={()=>void onSave(device,Number(port),credential==='none'?null:credential)}>Save</Button>
 </div>;
}
