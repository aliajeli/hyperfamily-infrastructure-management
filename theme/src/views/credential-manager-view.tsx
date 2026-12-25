import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { IconKey, IconDeviceDesktop, IconShieldCheck, IconPlus, IconEdit, IconTrash, IconRefresh, IconServerBolt } from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, deviceTypeLabel, type CredentialTypeAssignment, type DeviceAccessRecord } from '@/lib/api';

type Credential = {id:string;name:string;username:string;domain:string;assigned_count:number};
type CredentialDraft = {name:string;username:string;password:string;domain:string};

const EMPTY:CredentialDraft={name:'',username:'',password:'',domain:''};
const EQUIPMENT_TYPES=[
  'ilo','nvr','camera','router','access_point','switch','checkout','client','pos','server','printer','scale','pda','other',
];
const typeName=(value:string)=>value==='ilo'?'iLO':deviceTypeLabel(value);

export function CredentialManagerView(){
  const [credentials,setCredentials]=useState<Credential[]>([]);
  const [assignments,setAssignments]=useState<CredentialTypeAssignment[]>([]);
  const [devices,setDevices]=useState<DeviceAccessRecord[]>([]);
  const [draft,setDraft]=useState<CredentialDraft>(EMPTY);
  const [editingId,setEditingId]=useState('');
  const [typeDrafts,setTypeDrafts]=useState<Record<string,string>>({});
  const [deviceDrafts,setDeviceDrafts]=useState<Record<string,string>>({});
  const [devicePortDrafts,setDevicePortDrafts]=useState<Record<string,string>>({});
  const [deviceSecureDrafts,setDeviceSecureDrafts]=useState<Record<string,boolean>>({});
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');

  const load=async()=>{
    const [credentialRows,typeRows,deviceRows]=await Promise.all([
      api.deviceAccess.credentials(),
      api.deviceAccess.credentialTypes(),
      api.deviceAccess.devices(),
    ]);
    setCredentials(credentialRows);
    setAssignments(typeRows);
    setDevices(deviceRows);
    setTypeDrafts(Object.fromEntries(typeRows.map(row=>[row.device_type,row.credential_id])));
    setDeviceDrafts(Object.fromEntries(deviceRows.map(row=>[row.id,row.override_credential_id??'inherit'])));
    setDevicePortDrafts(Object.fromEntries(deviceRows.map(row=>[row.id,String(row.port)])));
    setDeviceSecureDrafts(Object.fromEntries(deviceRows.map(row=>[row.id,Boolean(row.secure)])));
  };

  useEffect(()=>{
    let active=true;
    void (async()=>{
      try{await load();if(active)setError('');}
      catch(cause){if(active)setError(cause instanceof Error?cause.message:'Credential Manager could not be loaded.');}
      finally{if(active)setLoading(false);}
    })();
    return()=>{active=false;};
  },[]);

  const actualDevices=useMemo(()=>devices.filter(row=>row.assignment_type==='device'),[devices]);
  const iloDevices=useMemo(()=>devices.filter(row=>row.assignment_type==='ilo'),[devices]);

  const saveCredential=async(event:FormEvent)=>{
    event.preventDefault();
    if(!draft.name.trim()||!draft.username.trim()||(!editingId&&!draft.password)){
      setError('Credential name, username and password are required.');return;
    }
    setBusy('credential');setError('');setNotice('');
    try{
      if(editingId){
        const body:Record<string,string>={name:draft.name,username:draft.username,domain:draft.domain};
        if(draft.password)body.password=draft.password;
        await api.deviceAccess.updateCredential(editingId,body);
        setNotice('Credential updated.');
      }else{
        await api.deviceAccess.createCredential(draft);
        setNotice('Credential created and encrypted in the local vault.');
      }
      setDraft(EMPTY);setEditingId('');await load();
    }catch(cause){setError(cause instanceof Error?cause.message:'Credential could not be saved.');}
    finally{setBusy('');}
  };

  const editCredential=(item:Credential)=>{
    setEditingId(item.id);
    setDraft({name:item.name,username:item.username,password:'',domain:item.domain});
    setError('');setNotice('');
  };

  const deleteCredential=async(item:Credential)=>{
    if(!window.confirm('Delete credential "'+item.name+'"? It must be unassigned from all equipment first.'))return;
    setBusy('delete:'+item.id);setError('');setNotice('');
    try{
      await api.deviceAccess.deleteCredential(item.id);
      setNotice('Credential deleted.');await load();
      if(editingId===item.id){setEditingId('');setDraft(EMPTY);}
    }catch(cause){setError(cause instanceof Error?cause.message:'Credential could not be deleted.');}
    finally{setBusy('');}
  };

  const saveType=async(deviceType:string)=>{
    const selected=typeDrafts[deviceType]??'none';
    setBusy('type:'+deviceType);setError('');setNotice('');
    try{
      await api.deviceAccess.saveCredentialType(deviceType,selected==='none'?null:selected);
      await load();setNotice('Default credential for '+typeName(deviceType)+' saved.');
    }catch(cause){setError(cause instanceof Error?cause.message:'Equipment-type assignment failed.');}
    finally{setBusy('');}
  };

  const saveDevice=async(row:DeviceAccessRecord)=>{
    const selected=deviceDrafts[row.id]??'inherit';
    setBusy('device:'+row.id);setError('');setNotice('');
    try{
      await api.deviceAccess.saveDevice(row.id,{
        port:Number(devicePortDrafts[row.id]??row.port)||80,
        secure:deviceSecureDrafts[row.id]??Boolean(row.secure),
        credentialId:selected==='inherit'?null:selected,
      });
      await load();setNotice('Credential assignment saved for '+row.name+'.');
    }catch(cause){setError(cause instanceof Error?cause.message:'Device credential assignment failed.');}
    finally{setBusy('');}
  };

  return (
    <div className="flex flex-col gap-3">
      <section className="relative overflow-hidden rounded-xl border border-border bg-card shadow-sm">
        <div aria-hidden className="pointer-events-none absolute inset-0 opacity-80" style={{background:'radial-gradient(850px 240px at 5% -20%, color-mix(in srgb, var(--primary) 25%, transparent), transparent 62%)'}}/>
        <div className="relative flex flex-wrap items-center gap-3 p-4">
          <div className="grid size-14 place-items-center rounded-2xl border border-primary/20 bg-primary/10 text-primary"><IconKey className="size-8"/></div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold tracking-wide">CREDENTIAL MANAGER</p>
            <p className="mt-1 text-xs text-muted-foreground">Central credential vault · device-level overrides · equipment-type defaults</p>
            <p className="mt-1 max-w-3xl text-[10px] text-muted-foreground">Passwords are encrypted at rest by the local service. They are never shown in the credential list and are retrieved only when an authenticated operation needs them.</p>
          </div>
          <Badge variant="outline">{credentials.length} credentials</Badge>
          <Badge variant="outline">{devices.length} assignments</Badge>
        </div>
      </section>

      {error&&<div role="alert" className="rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">{error}</div>}
      {notice&&<div role="status" className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">{notice}</div>}

      <div className="grid gap-3 xl:grid-cols-[minmax(300px,0.8fr)_minmax(0,1.2fr)]">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2"><IconShieldCheck className="size-4 text-primary"/><div><CardTitle>{editingId?'Edit credential':'Add credential'}</CardTitle><CardDescription>{editingId?'Leave password empty to keep the current secret.':'Create a reusable login profile.'}</CardDescription></div></div>
          </CardHeader>
          <CardContent className="pt-2">
            <form className="space-y-3" onSubmit={saveCredential}>
              <div><Label>Credential name *</Label><Input value={draft.name} onChange={event=>setDraft(current=>({...current,name:event.target.value}))} placeholder="Network administrator" required/></div>
              <div><Label>Username *</Label><Input value={draft.username} onChange={event=>setDraft(current=>({...current,username:event.target.value}))} placeholder="administrator" required autoComplete="off"/></div>
              <div><Label>Password {!editingId&&'*'}</Label><Input type="password" value={draft.password} onChange={event=>setDraft(current=>({...current,password:event.target.value}))} placeholder={editingId?'Leave empty to keep current password':'Enter password'} required={!editingId} autoComplete="new-password"/></div>
              <div><Label>Domain (optional)</Label><Input value={draft.domain} onChange={event=>setDraft(current=>({...current,domain:event.target.value}))} placeholder="GIG or OKCS"/></div>
              <div className="flex gap-2 pt-1">
                <Button type="submit" className="flex-1" disabled={busy==='credential'||!draft.name.trim()||!draft.username.trim()||(!editingId&&!draft.password)}>{busy==='credential'?'Saving…':editingId?'Save changes':'Create credential'}</Button>
                {editingId&&<Button type="button" variant="outline" onClick={()=>{setEditingId('');setDraft(EMPTY);}}>Cancel</Button>}
              </div>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2"><IconKey className="size-4 text-primary"/><div><CardTitle>Stored credentials</CardTitle><CardDescription>Passwords stay hidden. Assignments are managed below.</CardDescription></div></div>
            <Button size="xs" variant="ghost" onClick={()=>void load()} disabled={loading}><IconRefresh className="size-3.5"/> Refresh</Button>
          </CardHeader>
          <CardContent className="space-y-2 pt-2">
            {loading&&<p className="py-5 text-center text-xs text-muted-foreground">Loading credentials…</p>}
            {!loading&&credentials.map(item=>(
              <div key={item.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 p-2.5">
                <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-muted-foreground"><IconKey className="size-4"/></div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold">{item.name}</p>
                  <p className="truncate text-[10px] text-muted-foreground">{item.domain?item.domain+'\\':''}{item.username}</p>
                </div>
                <Badge variant="outline">{item.assigned_count} assignments</Badge>
                <Button size="iconSm" variant="ghost" aria-label={'Edit '+item.name} onClick={()=>editCredential(item)}><IconEdit className="size-3.5"/></Button>
                <Button size="iconSm" variant="ghost" className="text-error" aria-label={'Delete '+item.name} disabled={busy==='delete:'+item.id} onClick={()=>void deleteCredential(item)}><IconTrash className="size-3.5"/></Button>
              </div>
            ))}
            {!loading&&credentials.length===0&&<div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground"><IconPlus className="mx-auto mb-2 size-5"/>No credentials yet. Add the first credential using the form.</div>}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><div><CardTitle className="flex items-center gap-2"><IconServerBolt className="size-4 text-primary"/> Equipment-type defaults</CardTitle><CardDescription>Assign one default credential to an equipment type. Each individual device can override that default below.</CardDescription></div><Badge variant="secondary">{assignments.length} defaults</Badge></CardHeader>
        <CardContent className="grid gap-2 pt-2 sm:grid-cols-2 xl:grid-cols-3">
          {EQUIPMENT_TYPES.map(type=>{
            const selected=typeDrafts[type]??'none';
            return <div key={type} className="flex min-w-0 items-end gap-2 rounded-lg border border-border/70 p-2">
              <div className="min-w-0 flex-1">
                <Label className="text-[10px]">{typeName(type)}</Label>
                <Select value={selected} onValueChange={value=>setTypeDrafts(current=>({...current,[type]:value}))}>
                  <SelectTrigger className="mt-1 h-8"><SelectValue/></SelectTrigger>
                  <SelectContent><SelectItem value="none">No default credential</SelectItem>{credentials.map(item=><SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <Button size="sm" variant="outline" disabled={busy==='type:'+type||selected===(assignments.find(row=>row.device_type===type)?.credential_id??'none')} onClick={()=>void saveType(type)}>{busy==='type:'+type?'…':'Save'}</Button>
            </div>;
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><div className="flex items-center gap-2"><IconDeviceDesktop className="size-4 text-primary"/><div><CardTitle>Device-specific assignments</CardTitle><CardDescription>Override the equipment-type default for a single device or branch iLO.</CardDescription></div></div><Badge variant="secondary">{actualDevices.length+iloDevices.length} targets</Badge></CardHeader>
        <CardContent className="space-y-2 pt-2">
          {loading&&<p className="py-5 text-center text-xs text-muted-foreground">Loading device assignments…</p>}
          {!loading&&[...iloDevices,...actualDevices].map(row=>{
            const selected=deviceDrafts[row.id]??row.override_credential_id??'inherit';
            const typeDefault=assignments.find(item=>item.device_type===row.device_type);
            const hasEffective=Boolean(row.credential_id);
            const port=Number(devicePortDrafts[row.id]??row.port);
            const secure=deviceSecureDrafts[row.id]??Boolean(row.secure);
            const unchanged=selected===(row.override_credential_id??'inherit')&&port===Number(row.port)&&secure===Boolean(row.secure);
            return <div key={row.id} className="grid gap-2 rounded-lg border border-border/70 p-2.5 md:grid-cols-[minmax(170px,1fr)_minmax(170px,1fr)_88px_80px_auto] md:items-end">
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold">{row.name}</p>
                <p className="text-[10px] text-muted-foreground">{row.assignment_type==='ilo'?'iLO':typeName(row.device_type)} · {row.branch_name} · {row.management_ip||'No management IP'}</p>
                <p className="text-[10px] text-muted-foreground">{row.override_credential_id?'Device-specific override':typeDefault?'Inherits type default: '+typeDefault.credential_name:'No equipment-type default'}{hasEffective?' · Effective: '+row.credential_name:''}</p>
              </div>
              <div>
                <Label className="text-[10px]">Credential</Label>
                <Select value={selected} onValueChange={value=>setDeviceDrafts(current=>({...current,[row.id]:value}))}>
                  <SelectTrigger className="mt-1 h-8"><SelectValue/></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="inherit">Use {typeName(row.device_type)} default</SelectItem>
                    {credentials.map(item=><SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-[10px]">Port</Label><Input type="number" min="1" max="65535" className="mt-1 h-8" value={devicePortDrafts[row.id]??String(row.port)} onChange={event=>setDevicePortDrafts(current=>({...current,[row.id]:event.target.value}))}/></div>
              <label className="flex items-center gap-1.5 pb-2 text-[10px]"><input type="checkbox" checked={secure} onChange={event=>setDeviceSecureDrafts(current=>({...current,[row.id]:event.target.checked}))}/> HTTPS</label>
              <Button size="sm" variant="outline" disabled={busy==='device:'+row.id||unchanged||port<1||port>65535} onClick={()=>void saveDevice(row)}>{busy==='device:'+row.id?'Saving…':'Save'}</Button>
            </div>;
          })}
          {!loading&&devices.length===0&&<p className="py-5 text-center text-xs text-muted-foreground">No devices or iLO records are available.</p>}
        </CardContent>
      </Card>
      <p className="text-[10px] text-muted-foreground">An explicit device assignment takes priority over its equipment-type default. Selecting the type default removes the device-specific override. A credential cannot be deleted while it is assigned to any device or equipment type.</p>
    </div>
  );
}
