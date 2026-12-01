import {useState} from 'react';
import {AlertTriangle,ArrowLeft,Building2,HardDrive,Link2,Network,Save,ShieldCheck,Trash2} from 'lucide-react';
import {deviceTypeOptions} from './inventory-options';
import type {BranchRecord,Device} from './types';

const emptyBranch=():BranchRecord=>({id:'',name:'',warehouseId:'',manager:'',managerPhone:'',deputy:'',deputyPhone:'',links:['','','']});

/** Full-page branch editor (add or edit) with a persistent summary sidebar. */
export function BranchEditorPage({initial,branches,devices,saving,onCancel,onSave,onDelete}:{
  initial: BranchRecord | null;
  branches: BranchRecord[];
  devices: Device[];
  saving: boolean;
  onCancel: () => void;
  onSave: (draft: BranchRecord) => void;
  onDelete: (record: BranchRecord) => void;
}){
  const [draft,setDraft]=useState<BranchRecord>(()=>initial?{...initial,links:[...initial.links] as [string,string,string]}:emptyBranch());
  const [touched,setTouched]=useState(false);
  const assigned=initial?devices.filter(device=>device.branch===initial.name):[];
  const duplicateName=branches.some(branch=>branch.id!==initial?.id&&branch.name.trim().toLowerCase()===draft.name.trim().toLowerCase());
  const nameError=!draft.name.trim()?'Branch name is required.':duplicateName?'Another branch already uses this name.':'';
  const canSave=!nameError&&!saving;
  const submit=()=>{setTouched(true);if(!canSave)return;onSave(draft);};
  const setLink=(index:number,value:string)=>setDraft(current=>({...current,links:current.links.map((link,position)=>position===index?value:link) as [string,string,string]}));
  return <div className="editor-page">
    <button className="back-link" onClick={onCancel}><ArrowLeft size={14}/> Back</button>
    <header className="editor-hero panel">
      <span className="editor-hero-icon"><Building2 size={22}/></span>
      <div><h2>{initial?'Edit branch':'Add a new branch'}</h2><p>Branch identity, ownership and WAN link references. Stored in the local SQLite inventory; no router or external system is configured.</p></div>
      <div className="editor-hero-actions">
        {initial&&<button className="btn danger" onClick={()=>onDelete(initial)} disabled={saving}><Trash2 size={14}/> Delete</button>}
        <button className="btn ghost" onClick={onCancel} disabled={saving}>Cancel</button>
        <button className="btn primary" onClick={submit} disabled={!canSave}><Save size={14}/> {saving?'Saving…':initial?'Save changes':'Add branch'}</button>
      </div>
    </header>
    <div className="editor-layout">
      <div className="editor-main">
        <section className="panel editor-section">
          <div className="widget-head"><div><h3>Branch identity</h3><p>Name and warehouse reference</p></div></div>
          <div className="editor-grid">
            <label className="editor-field">Branch name<span aria-hidden>*</span><input autoFocus value={draft.name} maxLength={120} placeholder="e.g. Tehran North" onChange={event=>setDraft({...draft,name:event.target.value})} onBlur={()=>setTouched(true)} aria-invalid={touched&&!!nameError}/>{touched&&nameError&&<small className="editor-error">{nameError}</small>}</label>
            <label className="editor-field">Warehouse ID<input value={draft.warehouseId} maxLength={60} placeholder="WH-007" onChange={event=>setDraft({...draft,warehouseId:event.target.value})}/></label>
          </div>
        </section>
        <section className="panel editor-section">
          <div className="widget-head"><div><h3>Contacts</h3><p>Branch manager and deputy</p></div></div>
          <div className="editor-grid">
            <label className="editor-field">Manager name<input value={draft.manager} maxLength={120} placeholder="Manager name" onChange={event=>setDraft({...draft,manager:event.target.value})}/></label>
            <label className="editor-field">Manager phone<input value={draft.managerPhone} maxLength={40} inputMode="tel" placeholder="Phone number" onChange={event=>setDraft({...draft,managerPhone:event.target.value})}/></label>
            <label className="editor-field">Deputy name<input value={draft.deputy} maxLength={120} placeholder="Deputy name" onChange={event=>setDraft({...draft,deputy:event.target.value})}/></label>
            <label className="editor-field">Deputy phone<input value={draft.deputyPhone} maxLength={40} inputMode="tel" placeholder="Phone number" onChange={event=>setDraft({...draft,deputyPhone:event.target.value})}/></label>
          </div>
        </section>
        <section className="panel editor-section">
          <div className="widget-head"><div><h3>Branch links</h3><p>Up to three WAN or inter-branch link references</p></div><span className="pill neutral">{draft.links.filter(value=>value.trim()).length}/3</span></div>
          <div className="editor-grid">
            {draft.links.map((link,index)=><label className="editor-field" key={index}><span className="editor-label"><Link2 size={12}/> Link {index+1}</span><input value={link} maxLength={120} placeholder={'Link '+(index+1)+' reference'} onChange={event=>setLink(index,event.target.value)}/></label>)}
          </div>
        </section>
        <div className="warning-note"><AlertTriangle size={15}/> Saving writes only the local inventory record. It does not configure routers, WAN links or external systems.</div>
      </div>
      <aside className="editor-side">
        <section className="panel editor-section">
          <div className="widget-head"><div><h3>Summary</h3><p>Preview of the saved record</p></div></div>
          <div className="editor-summary">
            <div><small>Branch name</small><b>{draft.name.trim()||'Not set'}</b></div>
            <div><small>Warehouse</small><b>{draft.warehouseId.trim()||'—'}</b></div>
            <div><small>Manager</small><b>{draft.manager.trim()||'Not assigned'}</b></div>
            <div><small>Deputy</small><b>{draft.deputy.trim()||'Not assigned'}</b></div>
            <div><small>Links configured</small><b>{draft.links.filter(value=>value.trim()).length}/3</b></div>
            {initial&&<div><small>Devices assigned</small><b>{assigned.length}</b></div>}
          </div>
        </section>
        {initial&&<section className="panel editor-section"><div className="widget-head"><div><h3>Assigned devices</h3><p>Moving a branch name updates these records</p></div></div>
          <div className="editor-device-mini">{assigned.slice(0,8).map(device=><div key={device.id}><HardDrive size={13}/><span><b>{device.name}</b><small>{device.type} · {device.ip||'No IP'}</small></span></div>)}{assigned.length===0&&<small className="editor-muted">No devices are assigned yet.</small>}{assigned.length>8&&<small className="editor-muted">+{assigned.length-8} more</small>}</div>
        </section>}
        <div className="demo"><ShieldCheck size={15}/><div><b>Local inventory only</b><small>Validation happens in the browser and again in the API.</small></div></div>
      </aside>
    </div>
  </div>;
}

/** Full-page device editor (add or edit), including manual switch ports. */
export function DeviceEditorPage({initial,branches,devices,saving,defaultBranchId,onCancel,onSave,onDelete}:{
  initial: Device | null;
  branches: BranchRecord[];
  devices: Device[];
  saving: boolean;
  defaultBranchId: string;
  onCancel: () => void;
  onSave: (draft: {name:string;type:string;ip:string;branchId:string;status:string}) => void;
  onDelete?: (device: Device) => void;
}){
  const initialBranchId=branches.find(branch=>branch.name===initial?.branch)?.id??defaultBranchId??branches[0]?.id??'';
  const [name,setName]=useState(initial?.name??'');
  const [type,setType]=useState(initial?.type??'Client');
  const [ip,setIp]=useState(initial?.ip??'');
  const [branchId,setBranchId]=useState(initialBranchId);
  const [status,setStatus]=useState(initial?.status??'Warning');
  const [touched,setTouched]=useState(false);
  const nameError=!name.trim()?'Device name is required.':'';
  const ipError=ip.trim()&&!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip.trim())?'Enter a valid IPv4 address.':devices.some(device=>device.id!==initial?.id&&device.ip.trim()===ip.trim()&&ip.trim())?'Another device already uses this address.':'';
  const branchError=branches.length===0?'Register a branch before adding devices.':!branchId?'Select a branch.':'';
  const canSave=!nameError&&!ipError&&!branchError&&!saving;
  const submit=()=>{setTouched(true);if(!canSave)return;onSave({name:name.trim(),type,ip:ip.trim(),branchId,status});};
  const branch=devices.length;void branch;
  return <div className="editor-page">
    <button className="back-link" onClick={onCancel}><ArrowLeft size={14}/> Back</button>
    <header className="editor-hero panel">
      <span className="editor-hero-icon"><HardDrive size={22}/></span>
      <div><h2>{initial?'Edit device':'Add a new device'}</h2><p>Register infrastructure in the local inventory. No discovery, port scan or remote configuration is performed.</p></div>
      <div className="editor-hero-actions">
        {initial&&onDelete&&<button className="btn danger" onClick={()=>onDelete(initial)} disabled={saving}><Trash2 size={14}/> Delete</button>}
        <button className="btn ghost" onClick={onCancel} disabled={saving}>Cancel</button>
        <button className="btn primary" onClick={submit} disabled={!canSave}><Save size={14}/> {saving?'Saving…':initial?'Save changes':'Add device'}</button>
      </div>
    </header>
    <div className="editor-layout">
      <div className="editor-main">
        <section className="panel editor-section">
          <div className="widget-head"><div><h3>Device identity</h3><p>Name and device category</p></div></div>
          <div className="editor-grid">
            <label className="editor-field">Device name<span aria-hidden>*</span><input autoFocus value={name} maxLength={120} placeholder="e.g. Front office PC" onChange={event=>setName(event.target.value)} onBlur={()=>setTouched(true)} aria-invalid={touched&&!!nameError}/>{touched&&nameError&&<small className="editor-error">{nameError}</small>}</label>
            <label className="editor-field">Device type<select value={type} onChange={event=>setType(event.target.value)}>{deviceTypeOptions.map(option=><option key={option}>{option}</option>)}</select></label>
          </div>
        </section>
        <section className="panel editor-section">
          <div className="widget-head"><div><h3>Network</h3><p>Management address used for ICMP monitoring</p></div></div>
          <div className="editor-grid">
            <label className="editor-field">Management IPv4 address<input value={ip} maxLength={15} inputMode="decimal" placeholder="172.18.168.60" onChange={event=>setIp(event.target.value)} onBlur={()=>setTouched(true)} aria-invalid={touched&&!!ipError}/>{touched&&ipError&&<small className="editor-error">{ipError}</small>}<small className="editor-hint">Leave empty for devices with no management address. ICMP checks use this value.</small></label>
            <label className="editor-field">Branch<span aria-hidden>*</span><select value={branchId} onChange={event=>setBranchId(event.target.value)}>{branches.length===0&&<option value="">No branches registered</option>}{branches.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select>{touched&&branchError&&<small className="editor-error">{branchError}</small>}</label>
          </div>
        </section>
        <section className="panel editor-section">
          <div className="widget-head"><div><h3>Operational status</h3><p>Manual field; ICMP results are stored separately</p></div></div>
          <div className="editor-grid">
            <label className="editor-field">Status<select value={status} onChange={event=>setStatus(event.target.value as Device['status'])}>{['Online','Warning','Offline','Maintenance'].map(item=><option key={item}>{item}</option>)}</select><small className="editor-hint">Reachability from ICMP is always shown separately from this field.</small></label>
          </div>
        </section>
        {type==='Switch'&&<section className="panel editor-section"><div className="widget-head"><div><h3>Manual switch ports</h3><p>Port records are maintained by hand; no SNMP polling</p></div><span className="pill neutral">MANUAL</span></div><p className="editor-hint">Save the device first, then open it from the inventory to maintain its port list and VLAN assignments.</p></section>}
        <div className="warning-note"><Network size={15}/> Saving writes only the local inventory record. No discovery, port scan, SNMP or remote change is performed.</div>
      </div>
      <aside className="editor-side">
        <section className="panel editor-section">
          <div className="widget-head"><div><h3>Summary</h3><p>Preview of the saved record</p></div></div>
          <div className="editor-summary">
            <div><small>Name</small><b>{name.trim()||'Not set'}</b></div>
            <div><small>Type</small><b>{type}</b></div>
            <div><small>Branch</small><b>{branches.find(item=>item.id===branchId)?.name??'Not set'}</b></div>
            <div><small>Management IP</small><b>{ip.trim()||'No address'}</b></div>
            <div><small>Status</small><b>{status}</b></div>
            <div><small>Monitoring</small><b>{ip.trim()?'Eligible for ICMP':'Not monitored'}</b></div>
          </div>
        </section>
        <section className="panel editor-section"><div className="widget-head"><div><h3>Branch inventory</h3><p>Devices already registered here</p></div></div><div className="editor-summary"><div><small>Registered branches</small><b>{branches.length}</b></div><div><small>Devices in this branch</small><b>{devices.filter(device=>device.branch===branches.find(item=>item.id===branchId)?.name).length}</b></div></div></section>
        <div className="demo"><ShieldCheck size={15}/><div><b>Validated twice</b><small>Browser checks plus API DTO validation and audit logging.</small></div></div>
      </aside>
    </div>
  </div>;
}
