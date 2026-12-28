import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { PageActions } from '@/components/layout/page-frame';
import { IconKey, IconDeviceDesktop, IconPlus, IconEdit, IconTrash, IconRefresh, IconServerBolt, IconX } from '@tabler/icons-react';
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
  const [formOpen,setFormOpen]=useState(false);
  const [section,setSection]=useState<'credentials'|'defaults'|'devices'>('credentials');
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

  useEffect(()=>{
    if(!formOpen)return;
    const onKeyDown=(event:KeyboardEvent)=>{if(event.key==='Escape')setFormOpen(false);};
    window.addEventListener('keydown',onKeyDown);
    return()=>window.removeEventListener('keydown',onKeyDown);
  },[formOpen]);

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
      setDraft(EMPTY);setEditingId('');setFormOpen(false);await load();
    }catch(cause){setError(cause instanceof Error?cause.message:'Credential could not be saved.');}
    finally{setBusy('');}
  };

  const editCredential=(item:Credential)=>{
    setEditingId(item.id);
    setDraft({name:item.name,username:item.username,password:'',domain:item.domain});
    setError('');setNotice('');setFormOpen(true);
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
    <div className="flex min-w-0 flex-col gap-3">
      <PageActions>
        <Badge variant="outline">{credentials.length} credentials</Badge>
        <Badge variant="outline">{devices.length} assignments</Badge>
        <Button size="sm" variant="outline" onClick={()=>void load()} disabled={loading}><IconRefresh className="size-3.5"/> Refresh</Button>
        <Button size="sm" onClick={()=>{setEditingId('');setDraft(EMPTY);setError('');setNotice('');setFormOpen(true);}}><IconPlus className="size-3.5"/> Add credential</Button>
      </PageActions>

      {error&&<div role="alert" className="rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">{error}</div>}
      {notice&&<div role="status" className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">{notice}</div>}

      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-1.5">
        <div role="tablist" aria-label="Credential manager sections" className="flex min-w-0 flex-wrap items-center gap-1">
          <button type="button" role="tab" aria-selected={section==='credentials'} onClick={()=>setSection('credentials')} className={'rounded-md px-3 py-2 text-xs font-medium '+(section==='credentials'?'bg-primary/10 text-primary':'text-muted-foreground hover:bg-accent hover:text-foreground')}>Stored credentials <span className="ml-1 tabular-nums opacity-70">{credentials.length}</span></button>
          <button type="button" role="tab" aria-selected={section==='defaults'} onClick={()=>setSection('defaults')} className={'rounded-md px-3 py-2 text-xs font-medium '+(section==='defaults'?'bg-primary/10 text-primary':'text-muted-foreground hover:bg-accent hover:text-foreground')}>Equipment defaults <span className="ml-1 tabular-nums opacity-70">{assignments.length}</span></button>
          <button type="button" role="tab" aria-selected={section==='devices'} onClick={()=>setSection('devices')} className={'rounded-md px-3 py-2 text-xs font-medium '+(section==='devices'?'bg-primary/10 text-primary':'text-muted-foreground hover:bg-accent hover:text-foreground')}>Device assignments <span className="ml-1 tabular-nums opacity-70">{actualDevices.length+iloDevices.length}</span></button>
        </div>
        <p className="px-2 text-[10px] text-muted-foreground">Credentials are encrypted in the local vault. Passwords are never displayed.</p>
      </div>

      {section==='credentials'&&(
        <Card>
          <CardHeader className="py-3"><div className="flex items-center gap-2"><IconKey className="size-4 text-primary"/><div><CardTitle className="text-sm">Stored credentials</CardTitle><CardDescription>Reusable accounts available for equipment assignments.</CardDescription></div></div></CardHeader>
          <CardContent className="space-y-1.5 pt-1">
            {loading&&<p className="py-5 text-center text-xs text-muted-foreground">Loading credentials…</p>}
            {!loading&&credentials.map(item=>(
              <div key={item.id} className="flex min-w-0 items-center gap-2 rounded-md border border-border/70 px-2.5 py-2">
                <div className="grid size-7 shrink-0 place-items-center rounded-md bg-secondary text-muted-foreground"><IconKey className="size-3.5"/></div>
                <div className="min-w-0 flex-1"><p className="truncate text-xs font-semibold">{item.name}</p><p className="truncate text-[10px] text-muted-foreground">{item.domain?item.domain+'\\':''}{item.username}</p></div>
                <Badge variant="outline">{item.assigned_count} assigned</Badge>
                <Button size="iconSm" variant="ghost" aria-label={'Edit '+item.name} title="Edit credential" onClick={()=>editCredential(item)}><IconEdit className="size-3.5"/></Button>
                <Button size="iconSm" variant="ghost" className="text-error" aria-label={'Delete '+item.name} title="Delete credential" disabled={busy==='delete:'+item.id} onClick={()=>void deleteCredential(item)}><IconTrash className="size-3.5"/></Button>
              </div>
            ))}
            {!loading&&credentials.length===0&&<div className="rounded-lg border border-dashed border-border p-8 text-center"><IconKey className="mx-auto size-6 text-muted-foreground"/><p className="mt-2 text-xs font-semibold">No credentials stored</p><p className="mt-1 text-[10px] text-muted-foreground">Add a credential to reuse it across switches, servers and management devices.</p><Button size="sm" className="mt-3" onClick={()=>{setEditingId('');setDraft(EMPTY);setFormOpen(true);}}><IconPlus className="size-3.5"/> Add credential</Button></div>}
          </CardContent>
        </Card>
      )}

      {section==='defaults'&&(
        <Card>
          <CardHeader className="py-3"><div className="flex items-center gap-2"><IconServerBolt className="size-4 text-primary"/><div><CardTitle className="text-sm">Equipment-type defaults</CardTitle><CardDescription>A device inherits this credential unless it has an explicit override.</CardDescription></div></div></CardHeader>
          <CardContent className="grid gap-2 pt-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {EQUIPMENT_TYPES.map(type=>{
              const selected=typeDrafts[type]??'none';
              const original=assignments.find(row=>row.device_type===type)?.credential_id??'none';
              return <div key={type} className="flex min-w-0 items-center gap-2 rounded-md border border-border/70 p-2">
                <div className="min-w-0 flex-1"><Label className="text-[10px]">{typeName(type)}</Label><Select value={selected} onValueChange={value=>setTypeDrafts(current=>({...current,[type]:value}))}><SelectTrigger className="mt-1 h-8 text-xs"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="none">No default</SelectItem>{credentials.map(item=><SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent></Select></div>
                <Button size="sm" variant="outline" className="mt-4 shrink-0 px-2" disabled={busy==='type:'+type||selected===original} onClick={()=>void saveType(type)}>{busy==='type:'+type?'…':'Save'}</Button>
              </div>;
            })}
          </CardContent>
        </Card>
      )}

      {section==='devices'&&(
        <Card>
          <CardHeader className="py-3"><div className="flex items-center gap-2"><IconDeviceDesktop className="size-4 text-primary"/><div><CardTitle className="text-sm">Device-specific assignments</CardTitle><CardDescription>Override the equipment-type default for a single device or branch iLO.</CardDescription></div></div></CardHeader>
          <CardContent className="space-y-1.5 pt-1">
            {loading&&<p className="py-5 text-center text-xs text-muted-foreground">Loading device assignments…</p>}
            {!loading&&[...iloDevices,...actualDevices].map(row=>{
              const selected=deviceDrafts[row.id]??row.override_credential_id??'inherit';
              const typeDefault=assignments.find(item=>item.device_type===row.device_type);
              const hasEffective=Boolean(row.credential_id);
              const port=Number(devicePortDrafts[row.id]??row.port);
              const secure=deviceSecureDrafts[row.id]??Boolean(row.secure);
              const unchanged=selected===(row.override_credential_id??'inherit')&&port===Number(row.port)&&secure===Boolean(row.secure);
              return <div key={row.id} className="grid min-w-0 gap-2 rounded-md border border-border/70 px-2.5 py-2 md:grid-cols-[minmax(190px,1.2fr)_minmax(170px,1fr)_86px_66px_auto] md:items-center">
                <div className="min-w-0"><p className="truncate text-xs font-semibold">{row.name}</p><p className="truncate text-[10px] text-muted-foreground">{row.assignment_type==='ilo'?'iLO':typeName(row.device_type)} · {row.branch_name} · {row.management_ip||'No management IP'}</p><p className="truncate text-[10px] text-muted-foreground">{row.override_credential_id?'Override':typeDefault?'Inherits: '+typeDefault.credential_name:'No type default'}{hasEffective?' · Effective: '+row.credential_name:''}</p></div>
                <div><Label className="text-[10px]">Credential</Label><Select value={selected} onValueChange={value=>setDeviceDrafts(current=>({...current,[row.id]:value}))}><SelectTrigger className="mt-1 h-8 text-xs"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="inherit">Use {typeName(row.device_type)} default</SelectItem>{credentials.map(item=><SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent></Select></div>
                <div><Label className="text-[10px]">Port</Label><Input type="number" min="1" max="65535" className="mt-1 h-8 text-xs" value={devicePortDrafts[row.id]??String(row.port)} onChange={event=>setDevicePortDrafts(current=>({...current,[row.id]:event.target.value}))}/></div>
                <label className="flex items-center gap-1.5 text-[10px]"><input type="checkbox" checked={secure} onChange={event=>setDeviceSecureDrafts(current=>({...current,[row.id]:event.target.checked}))}/> HTTPS</label>
                <Button size="sm" variant="outline" disabled={busy==='device:'+row.id||unchanged||port<1||port>65535} onClick={()=>void saveDevice(row)}>{busy==='device:'+row.id?'Saving…':'Save'}</Button>
              </div>;
            })}
            {!loading&&devices.length===0&&<p className="py-5 text-center text-xs text-muted-foreground">No devices or iLO records are available.</p>}
          </CardContent>
        </Card>
      )}

      <p className="text-[10px] text-muted-foreground">An explicit device assignment takes priority over its equipment-type default. Selecting the type default removes the device-specific override. A credential cannot be deleted while it is assigned to any device or equipment type.</p>

      {formOpen&&(
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" role="presentation" onMouseDown={()=>setFormOpen(false)}>
          <section role="dialog" aria-modal="true" aria-labelledby="credential-form-title" className="w-[min(94vw,540px)] overflow-hidden rounded-xl border border-border bg-card shadow-2xl" onMouseDown={event=>event.stopPropagation()}>
            <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
              <div className="flex items-center gap-2"><div className="grid size-8 place-items-center rounded-lg bg-primary/10 text-primary"><IconKey className="size-4"/></div><div><h2 id="credential-form-title" className="text-sm font-semibold">{editingId?'Edit credential':'Add credential'}</h2><p className="text-[10px] text-muted-foreground">{editingId?'Leave password empty to retain the current secret.':'Create an encrypted reusable login profile.'}</p></div></div>
              <button type="button" aria-label="Close credential form" onClick={()=>setFormOpen(false)} className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-accent"><IconX className="size-4"/></button>
            </header>
            <form className="space-y-3 p-4" onSubmit={saveCredential}>
              <div className="grid gap-3 sm:grid-cols-2">
                <div><Label>Credential name *</Label><Input className="mt-1 h-9" value={draft.name} onChange={event=>setDraft(current=>({...current,name:event.target.value}))} placeholder="Network administrator" required/></div>
                <div><Label>Username *</Label><Input className="mt-1 h-9" value={draft.username} onChange={event=>setDraft(current=>({...current,username:event.target.value}))} placeholder="administrator" required autoComplete="off"/></div>
                <div><Label>Password {!editingId&&'*'}</Label><Input className="mt-1 h-9" type="password" value={draft.password} onChange={event=>setDraft(current=>({...current,password:event.target.value}))} placeholder={editingId?'Leave empty to keep current password':'Enter password'} required={!editingId} autoComplete="new-password"/></div>
                <div><Label>Domain (optional)</Label><Input className="mt-1 h-9" value={draft.domain} onChange={event=>setDraft(current=>({...current,domain:event.target.value}))} placeholder="GIG or OKCS"/></div>
              </div>
              <div className="flex justify-end gap-2 border-t border-border pt-3"><Button type="button" size="sm" variant="outline" onClick={()=>setFormOpen(false)}>Cancel</Button><Button type="submit" size="sm" disabled={busy==='credential'||!draft.name.trim()||!draft.username.trim()||(!editingId&&!draft.password)}>{busy==='credential'?'Saving…':editingId?'Save changes':'Create credential'}</Button></div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
