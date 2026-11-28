import {useMemo,useState} from 'react';
import {Activity,AlertTriangle,Bell,CheckCircle2,Clock,HardDrive,Monitor,Network,Router,ShieldCheck,Wifi} from 'lucide-react';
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
 const [read,setRead]=useState<string[]>([]);const [filter,setFilter]=useState<'All'|'Unread'>('All');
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