import {useEffect,useMemo,useState} from 'react';
import {Activity,AlertTriangle,Bell,CheckCircle2,Clock,Download,FileSpreadsheet,HardDrive,Monitor,Network,Play,Router,ShieldAlert,ShieldCheck,Wifi} from 'lucide-react';
type DeviceStatus='Online'|'Warning'|'Offline'|'Maintenance';
type Device={id:string;name:string;type:string;branch:string;ip:string;status:DeviceStatus;updated:string};
type Job={id:string;name:string;target:string;status:'Completed'|'Running'|'Queued';created:string};
function Pill({status}:{status:DeviceStatus}){return <span className={'pill '+status.toLowerCase()}><i/>{status}</span>}
function DeviceIcon({type}:{type:string}){return type==='Router'?<Router size={16}/>:type==='Switch'?<Network size={16}/>:type==='NVR'?<Activity size={16}/>:<Monitor size={16}/>}
export function TopologyPage({devices}:{devices:Device[]}) {
 const branches=useMemo(()=>Array.from(new Set(devices.map(d=>d.branch))).sort(),[devices]);
 const [branch,setBranch]=useState('All branches');const [selected,setSelected]=useState<Device|null>(null);
 const visible=devices.filter(d=>branch==='All branches'||d.branch===branch);
 const groups=branches.filter(b=>branch==='All branches'||branch===b).map(b=>({name:b,items:visible.filter(d=>d.branch===b)}));
 return <div className="topology-page">
  <section className="panel topology-toolbar"><div><b>Logical network map</b><small>Illustrative relationships based on the demo inventory</small></div><label>Branch <select value={branch} onChange={e=>{setBranch(e.target.value);setSelected(null)}}><option>All branches</option>{branches.map(b=><option key={b}>{b}</option>)}</select></label></section>
  <section className="panel topology-panel"><div className="topology-legend"><span><i className="online-dot"/> Online</span><span><i className="warning-dot"/> Warning</span><span><i className="offline-dot"/> Offline</span><small>DEMO TOPOLOGY · NOT DISCOVERED FROM NETWORK</small></div>
   <div className="topology-root"><div className="topology-node"><span><Network size={19}/></span><div><b>HyperFamily Central</b><small>Logical management root</small></div><em>DEMO</em></div></div>
   <div className="topology-branches">{groups.map(group=><div className="topology-branch" key={group.name}><div className="topology-connector"/><div className="topology-branch-title"><span><Router size={16}/></span><div><b>{group.name}</b><small>{group.items.length} registered devices</small></div></div><div className="topology-devices">{group.items.map(device=><button key={device.id} className={'topology-device '+(selected?.id===device.id?'selected':'')} onClick={()=>setSelected(device)}><span className="topology-device-icon"><DeviceIcon type={device.type}/></span><span className="topology-device-info"><b>{device.name}</b><small>{device.ip} · {device.type}</small></span><i className={'topology-status '+device.status.toLowerCase()}/></button>)}</div></div>)}</div>
   {visible.length===0&&<div className="empty">No demo devices available for this branch.</div>}
  </section>
  {selected&&<section className="panel topology-detail"><div className="topology-device-icon"><DeviceIcon type={selected.type}/></div><div className="topology-detail-main"><b>{selected.name}</b><small>{selected.id} · {selected.branch} · {selected.ip}</small></div><Pill status={selected.status}/><button className="text-btn" onClick={()=>setSelected(null)}>Close</button></section>}
  <div className="demo"><ShieldCheck size={18}/><div><b>Topology preview only</b><small>Connections are illustrative. No LLDP, CDP, SNMP or network discovery is performed.</small></div><span>DEMO</span></div>
 </div>;
}
export function NotificationsPage({devices,jobs}:{devices:Device[];jobs:Job[]}) {
 const items=useMemo(()=>[
  ...devices.filter(d=>d.status==='Warning'||d.status==='Offline').map(d=>({id:'device-'+d.id,title:d.status==='Offline'?'Device is offline':'Device needs attention',detail:d.name+' · '+d.branch+' · '+d.ip,time:d.updated,level:d.status==='Offline'?'critical':'warning',kind:'device'})),
  ...jobs.filter(j=>j.status==='Queued'||j.status==='Running').map(j=>({id:'job-'+j.id,title:j.status==='Queued'?'Job waiting in queue':'Job is currently running',detail:j.name+' · '+j.target,time:j.created,level:'info',kind:'job'}))
 ],[devices,jobs]);
 const [read,setRead]=useState<string[]>(()=>{try{const saved=JSON.parse(localStorage.getItem('hf-demo-notification-read')||'[]');return Array.isArray(saved)?saved.filter((id):id is string=>typeof id==='string'):[]}catch{return[]}});
 useEffect(()=>{try{localStorage.setItem('hf-demo-notification-read',JSON.stringify(read))}catch{}},[read]);
 const [filter,setFilter]=useState<'All'|'Unread'>('All');
 const unread=items.filter(i=>!read.includes(i.id)).length;const shown=items.filter(i=>filter==='All'||!read.includes(i.id));
 const mark=(id:string)=>setRead(v=>v.includes(id)?v:[...v,id]);
 return <div className="notifications-page"><div className="metrics">
  <section className="panel metric"><div className="metric-head">Total alerts <i className="teal"><Bell/></i></div><strong>{items.length}</strong><div className="metric-foot">Generated from demo data <b>DEMO</b></div></section>
  <section className="panel metric"><div className="metric-head">Unread <i className="orange"><AlertTriangle/></i></div><strong>{unread}</strong><div className="metric-foot">Require your review <b>{unread?'Pending':'Clear'}</b></div></section>
  <section className="panel metric"><div className="metric-head">Device alerts <i className="blue"><HardDrive/></i></div><strong>{devices.filter(d=>d.status==='Warning'||d.status==='Offline').length}</strong><div className="metric-foot">Warning or offline <b>DEMO</b></div></section>
  <section className="panel metric"><div className="metric-head">Job updates <i className="green"><CheckCircle2/></i></div><strong>{jobs.filter(j=>j.status==='Queued'||j.status==='Running').length}</strong><div className="metric-foot">Queued or running <b>DEMO</b></div></section>
 </div>
 <section className="panel notifications-panel"><div className="panel-head"><div><h3>Notification inbox</h3><p>Alerts derived from local demo devices and jobs</p></div><button className="btn ghost" onClick={()=>setRead(items.map(i=>i.id))} disabled={!unread}>Mark all as read</button></div>
  <div className="notification-filters">{(['All','Unread'] as const).map(v=><button key={v} className={filter===v?'chosen':''} onClick={()=>setFilter(v)}>{v}{v==='Unread'&&<b>{unread}</b>}</button>)}</div>
  {shown.length?shown.map(item=><article className={'notification-row '+(read.includes(item.id)?'is-read':'')} key={item.id}><span className={'notification-icon '+item.level}>{item.kind==='device'?(item.level==='critical'?<Wifi/>:<AlertTriangle/>):<Clock/>}</span><div className="notification-copy"><div><b>{item.title}</b>{!read.includes(item.id)&&<i className="unread-dot"/>}</div><small>{item.detail}</small></div><time>{item.time}</time>{!read.includes(item.id)&&<button className="text-btn" onClick={()=>mark(item.id)}>Mark read</button>}</article>):<div className="notification-empty"><CheckCircle2 size={24}/><b>{filter==='Unread'?'You are all caught up':'No notifications'}</b><small>New demo alerts appear when a device or job needs attention.</small></div>}
 </section>
 <div className="demo"><ShieldCheck size={18}/><div><b>Local demo notifications</b><small>Sample alerts only. No email, SMS, push notification or external message is sent.</small></div><span>DEMO</span></div></div>;
}

type DiagnosticCheck={name:string;detail:string;passed:boolean;count:number};
export function DiagnosticsPage({devices}:{devices:Device[]}) {
 const [hasRun,setHasRun]=useState(false);
 const checks=useMemo<DiagnosticCheck[]>(()=>{
  const validIp=(value:string)=>{const parts=value.split('.');return parts.length===4&&parts.every(part=>/^\d{1,3}$/.test(part)&&Number(part)>=0&&Number(part)<=255)};
  const duplicateIps=devices.filter((d,i)=>devices.findIndex(x=>x.ip===d.ip)!==i);
  const duplicateIds=devices.filter((d,i)=>devices.findIndex(x=>x.id===d.id)!==i);
  const invalidIps=devices.filter(d=>!validIp(d.ip));
  const incomplete=devices.filter(d=>!d.name.trim()||!d.branch.trim()||!d.type.trim());
  return [
   {name:'IP address format',detail:'Validate IPv4 syntax in the local inventory',passed:invalidIps.length===0,count:invalidIps.length},
   {name:'Duplicate IP addresses',detail:'Find repeated IP values in registered devices',passed:duplicateIps.length===0,count:duplicateIps.length},
   {name:'Duplicate device identifiers',detail:'Check uniqueness of inventory IDs',passed:duplicateIds.length===0,count:duplicateIds.length},
   {name:'Required inventory fields',detail:'Check device name, type and branch assignment',passed:incomplete.length===0,count:incomplete.length}
  ];
 },[devices]);
 const passed=checks.filter(c=>c.passed).length;
 return <div className="diagnostics-page">
  <div className="metrics">
   <section className="panel metric"><div className="metric-head">Inventory records <i className="teal"><HardDrive/></i></div><strong>{devices.length}</strong><div className="metric-foot">Local demo inventory <b>DEMO</b></div></section>
   <section className="panel metric"><div className="metric-head">Checks passed <i className="green"><CheckCircle2/></i></div><strong>{hasRun?passed:'—'}</strong><div className="metric-foot">Out of {checks.length} checks <b>{hasRun?'Completed':'Not run'}</b></div></section>
   <section className="panel metric"><div className="metric-head">Issues found <i className="orange"><ShieldAlert/></i></div><strong>{hasRun?checks.length-passed:'—'}</strong><div className="metric-foot">Inventory validation only <b>DEMO</b></div></section>
   <section className="panel metric"><div className="metric-head">Network tests <i className="blue"><Wifi/></i></div><strong>0</strong><div className="metric-foot">No live probes executed <b>SAFE</b></div></section>
  </div>
  <section className="panel diagnostics-panel">
   <div className="panel-head"><div><h3>Diagnostic checklist</h3><p>Validate local inventory consistency before operational rollout</p></div><button className="btn primary" onClick={()=>setHasRun(true)}><Play size={14}/> Run demo checks</button></div>
   {checks.map(check=><div className="diagnostic-row" key={check.name}><span className={'diagnostic-icon '+(hasRun?(check.passed?'passed':'failed'):'pending')}>{hasRun?(check.passed?<CheckCircle2/>:<AlertTriangle/>):<ShieldCheck/>}</span><div className="diagnostic-copy"><b>{check.name}</b><small>{check.detail}</small></div><span className={'diagnostic-result '+(hasRun?(check.passed?'passed':'failed'):'pending')}>{hasRun?(check.passed?'Passed':check.count+' issue(s)'):'Not run'}</span></div>)}
  </section>
  <div className="demo"><ShieldCheck size={18}/><div><b>Safe local diagnostics</b><small>Checks inspect only records stored in this demo. No Ping, SNMP, Agent, port scan or remote operation is performed.</small></div><span>DEMO</span></div>
 </div>;
}
export function ReportsPage({devices,jobs}:{devices:Device[];jobs:Job[]}) {
 const counts=['Online','Warning','Offline','Maintenance'].map(status=>({status,count:devices.filter(d=>d.status===status).length}));
 const exportCsv=()=>{
  const rows=[['Device ID','Name','Type','Branch','IP Address','Status','Last Update'],...devices.map(d=>[d.id,d.name,d.type,d.branch,d.ip,d.status,d.updated])];
  const quote=(value:string)=>'"'+value.replace(/"/g,'""')+'"';
  const csv='\uFEFF'+rows.map(row=>row.map(quote).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download='hyperfamily-device-inventory-demo.csv';link.click();URL.revokeObjectURL(url);
 };
 return <div className="reports-page">
  <div className="metrics">
   <section className="panel metric"><div className="metric-head">Total devices <i className="teal"><HardDrive/></i></div><strong>{devices.length}</strong><div className="metric-foot">Inventory snapshot <b>DEMO</b></div></section>
   <section className="panel metric"><div className="metric-head">Branches <i className="blue"><Network/></i></div><strong>{new Set(devices.map(d=>d.branch)).size}</strong><div className="metric-foot">With registered devices <b>DEMO</b></div></section>
   <section className="panel metric"><div className="metric-head">Total jobs <i className="green"><Activity/></i></div><strong>{jobs.length}</strong><div className="metric-foot">Local job history <b>DEMO</b></div></section>
   <section className="panel metric"><div className="metric-head">Needs attention <i className="orange"><AlertTriangle/></i></div><strong>{devices.filter(d=>d.status==='Warning'||d.status==='Offline').length}</strong><div className="metric-foot">Warning or offline <b>DEMO</b></div></section>
  </div>
  <section className="panel report-panel"><div className="panel-head"><div><h3>Device inventory report</h3><p>Current local demo inventory grouped by operational status</p></div><button className="btn primary" onClick={exportCsv}><Download size={14}/> Export CSV</button></div>
   <div className="report-status-grid">{counts.map(item=><div className="report-status" key={item.status}><span className={'report-status-dot '+item.status.toLowerCase()}/><span>{item.status}</span><b>{item.count}</b></div>)}</div>
   <div className="table-scroll"><table><thead><tr><th>DEVICE</th><th>BRANCH</th><th>IP ADDRESS</th><th>STATUS</th></tr></thead><tbody>{devices.map(d=><tr key={d.id}><td><div className="device"><span><FileSpreadsheet/></span><div><b>{d.name}</b><small>{d.id} · {d.type}</small></div></div></td><td>{d.branch}</td><td><code>{d.ip}</code></td><td><label className={'pill '+d.status.toLowerCase()}><i/>{d.status}</label></td></tr>)}</tbody></table>{devices.length===0&&<div className="empty">No inventory records to report.</div>}</div>
  </section>
  <div className="demo"><ShieldCheck size={18}/><div><b>Local report export</b><small>CSV contains only current demo inventory. No server-side report or external data transfer is used.</small></div><span>DEMO</span></div>
 </div>;
}
