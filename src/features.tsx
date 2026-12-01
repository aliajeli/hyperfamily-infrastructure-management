import {useEffect,useMemo,useState} from 'react';
import {api} from './services/api-client';
import {Activity,AlertTriangle,Bell,CheckCircle2,Clock,Download,FileSpreadsheet,HardDrive,Monitor,Network,Play,Router,ShieldAlert,ShieldCheck,Wifi,Terminal,LockKeyhole,Server,BookOpen,Search,FileText,LifeBuoy,ArrowUpRight,CircleHelp,Settings2} from 'lucide-react';
type DeviceStatus='Online'|'Warning'|'Offline'|'Maintenance';
type Device={id:string;name:string;type:string;branch:string;ip:string;status:DeviceStatus;updated:string};
type Job={id:string;name:string;target:string;status:'Completed'|'Running'|'Queued';created:string};
function Pill({status}:{status:DeviceStatus}){return <span className={'pill '+status.toLowerCase()}><i/>{status}</span>}
function DeviceIcon({type}:{type:string}){return type==='Router'?<Router size={16}/>:type==='Switch'?<Network size={16}/>:type==='NVR'?<Activity size={16}/>:<Monitor size={16}/>}
export function TopologyPage({devices,branches}:{devices:Device[];branches:{id:string;name:string;warehouseId:string}[]}) {
 const [branch,setBranch]=useState('All branches');const [selected,setSelected]=useState<Device|null>(null);
 const visible=devices.filter(d=>branch==='All branches'||d.branch===branch);
 const groups=branches.filter(b=>branch==='All branches'||branch===b.name).map(b=>({branch:b,items:visible.filter(d=>d.branch===b.name)}));
 const online=visible.filter(d=>d.status==='Online').length,attention=visible.filter(d=>d.status==='Warning'||d.status==='Offline').length;
 return <div className="topology-page">
  <section className="panel topology-overview"><div className="topology-overview-copy"><span>NETWORK OVERVIEW</span><h2>Branch topology map</h2><p>Explore every registered branch and its assigned infrastructure devices.</p></div><div className="topology-overview-stats"><div><b>{groups.length}</b><small>Branches</small></div><div><b>{visible.length}</b><small>Devices</small></div><div><b>{online}</b><small>Online</small></div><div><b>{attention}</b><small>Attention</small></div></div></section>
  <section className="panel topology-map-panel"><div className="topology-map-toolbar"><div><b>Infrastructure map</b><small>Logical branch-to-device relationships</small></div><label>Show <select value={branch} onChange={e=>{setBranch(e.target.value);setSelected(null)}}><option>All branches</option>{branches.map(b=><option key={b.id} value={b.name}>{b.name}</option>)}</select></label></div>
   <div className="topology-map-canvas"><div className="topology-hub"><span><Network size={20}/></span><div><b>HyperFamily Central</b><small>Central management workspace</small></div><em>LOCAL HUB</em></div><div className="topology-map-stem"/>
    <div className="topology-branch-grid">{groups.map(({branch:b,items})=>{const branchOnline=items.filter(d=>d.status==='Online').length,branchAttention=items.filter(d=>d.status==='Warning'||d.status==='Offline').length;return <article className="topology-branch-card" key={b.id}>
     <div className="topology-branch-card-head"><span className="topology-branch-glyph"><Router size={17}/></span><div className="topology-branch-name"><b>{b.name}</b><small>{b.id} · {b.warehouseId||'Warehouse not set'}</small></div><span className={'topology-branch-health '+(branchAttention?'attention':items.length?'healthy':'empty')}>{branchAttention?'Attention':items.length?'Healthy':'No devices'}</span></div>
     <div className="topology-branch-stats"><span><b>{items.length}</b><small>Devices</small></span><span><b>{branchOnline}</b><small>Online</small></span><span><b>{branchAttention}</b><small>Attention</small></span></div>
     <div className="topology-device-list">{items.length?items.map(device=><button type="button" key={device.id} className={'topology-device-node '+(selected?.id===device.id?'selected':'')} onClick={()=>setSelected(device)}><span className="topology-device-node-icon"><DeviceIcon type={device.type}/></span><span className="topology-device-node-copy"><b>{device.name}</b><small>{device.type} · {device.ip}</small></span><i className={'topology-status '+device.status.toLowerCase()}/></button>):<div className="topology-empty-branch"><HardDrive size={17}/><span>No devices assigned to this branch yet</span></div>}</div>
    </article>})}</div>{!groups.length&&<div className="topology-empty-state">No registered branches are available to display.</div>}
   </div><div className="topology-map-legend"><span><i className="online-dot"/> Online</span><span><i className="warning-dot"/> Warning</span><span><i className="offline-dot"/> Offline</span><span><i className="maintenance-dot"/> Maintenance</span><small>DEMO DATA · RELATIONSHIPS ARE ILLUSTRATIVE</small></div>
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
  <div className="notification-filters">{(['All','Unread'] as const).map(v=><button key={v} className={filter===v?'chosen':''} aria-pressed={filter===v} onClick={()=>setFilter(v)}>{v}{v==='Unread'&&<b>{unread}</b>}</button>)}</div>
  {shown.length?shown.map(item=><article className={'notification-row '+(read.includes(item.id)?'is-read':'')} key={item.id}><span className={'notification-icon '+item.level}>{item.kind==='device'?(item.level==='critical'?<Wifi/>:<AlertTriangle/>):<Clock/>}</span><div className="notification-copy"><div><b>{item.title}</b>{!read.includes(item.id)&&<i className="unread-dot"/>}</div><small>{item.detail}</small></div><time>{item.time}</time>{!read.includes(item.id)&&<button className="text-btn" onClick={()=>mark(item.id)}>Mark read</button>}</article>):<div className="notification-empty"><CheckCircle2 size={24}/><b>{filter==='Unread'?'You are all caught up':'No notifications'}</b><small>New demo alerts appear when a device or job needs attention.</small></div>}
 </section>
 <div className="demo"><ShieldCheck size={18}/><div><b>Local demo notifications</b><small>Sample alerts only. No email, SMS, push notification or external message is sent.</small></div><span>DEMO</span></div></div>;
}

type DiagnosticCheck={name:string;detail:string;passed:boolean;count:number;scope:'inventory'|'service'};
type SystemStatus=Awaited<ReturnType<typeof api.system.status>>;
export function DiagnosticsPage({devices}:{devices:Device[]}) {
 const [status,setStatus]=useState<SystemStatus|null>(null);
 const [error,setError]=useState('');
 const [loading,setLoading]=useState(true);
 const [lastRun,setLastRun]=useState<string|null>(null);
 const load=async()=>{setLoading(true);try{setStatus(await api.system.status());setError('');setLastRun(new Date().toISOString())}catch(e){setError(e instanceof Error?e.message:'Service status could not be read.')}finally{setLoading(false)}};
 useEffect(()=>{void load();const timer=window.setInterval(()=>void load(),30000);return()=>window.clearInterval(timer)},[]);
 const checks=useMemo<DiagnosticCheck[]>(()=>{
  const validIp=(value:string)=>{const parts=value.split('.');return parts.length===4&&parts.every(part=>/^\d{1,3}$/.test(part)&&Number(part)>=0&&Number(part)<=255)};
  const duplicateIps=devices.filter((d,i)=>devices.findIndex(x=>x.ip===d.ip)!==i);
  const duplicateIds=devices.filter((d,i)=>devices.findIndex(x=>x.id===d.id)!==i);
  const invalidIps=devices.filter(d=>d.ip&&!validIp(d.ip));
  const incomplete=devices.filter(d=>!d.name.trim()||!d.branch.trim()||!d.type.trim());
  const inventory:DiagnosticCheck[]=[
   {name:'IP address format',detail:'Validate IPv4 syntax in the stored inventory',passed:invalidIps.length===0,count:invalidIps.length,scope:'inventory'},
   {name:'Duplicate IP addresses',detail:'Find repeated management IP values',passed:duplicateIps.length===0,count:duplicateIps.length,scope:'inventory'},
   {name:'Duplicate device identifiers',detail:'Check uniqueness of inventory IDs',passed:duplicateIds.length===0,count:duplicateIds.length,scope:'inventory'},
   {name:'Required inventory fields',detail:'Check device name, type and branch assignment',passed:incomplete.length===0,count:incomplete.length,scope:'inventory'}
  ];
  if(!status) return inventory;
  return [...inventory,
   {name:'SQLite integrity',detail:'PRAGMA quick_check on the live service database',passed:status.database.integrity==='ok',count:status.database.integrity==='ok'?0:1,scope:'service'},
   {name:'Foreign key enforcement',detail:'Database connection must enforce referential integrity',passed:status.database.foreignKeysEnabled,count:status.database.foreignKeysEnabled?0:1,scope:'service'},
   {name:'Write-ahead logging',detail:'WAL journal mode keeps reads available during writes',passed:status.database.journalMode.toLowerCase()==='wal',count:status.database.journalMode.toLowerCase()==='wal'?0:1,scope:'service'},
   {name:'Schema migrations',detail:'Applied forward-only migrations recorded in the database',passed:status.database.appliedMigrations>0,count:status.database.appliedMigrations,scope:'service'},
   {name:'Backup availability',detail:'At least one verified SQLite snapshot exists',passed:!!status.backup&&status.backup.verifiedSha256,count:status.backup?1:0,scope:'service'}
  ];
 },[devices,status]);
 const passed=checks.filter(c=>c.passed).length;
 const fmtBytes=(value:number)=>value>=1073741824?(value/1073741824).toFixed(2)+' GB':value>=1048576?(value/1048576).toFixed(1)+' MB':Math.round(value/1024)+' KB';
 const fmtDuration=(seconds:number)=>{const days=Math.floor(seconds/86400),hours=Math.floor(seconds%86400/3600),minutes=Math.floor(seconds%3600/60);return days?days+'d '+hours+'h':hours?hours+'h '+minutes+'m':minutes+'m '+(seconds%60)+'s'};
 return <div className="diagnostics-page">
  <div className="metrics">
   <section className="panel metric"><div className="metric-head">Service uptime <i className="teal"><Activity/></i></div><strong>{status?fmtDuration(status.service.uptimeSeconds):'—'}</strong><div className="metric-foot">{status?'Node '+status.service.nodeVersion+' · '+status.service.platform+'/'+status.service.architecture:'Reading service state'} <b>LIVE</b></div></section>
   <section className="panel metric"><div className="metric-head">Database health <i className="green"><HardDrive/></i></div><strong>{status?status.database.integrity.toUpperCase():'—'}</strong><div className="metric-foot">{status?fmtBytes(status.database.usedBytes)+' used · '+status.database.latencyMs+' ms query':'SQLite integrity is checked live'} <b>{status&&status.database.integrity==='ok'?'PASSED':'PENDING'}</b></div></section>
   <section className="panel metric"><div className="metric-head">Checks passed <i className="green"><CheckCircle2/></i></div><strong>{passed}</strong><div className="metric-foot">Out of {checks.length} automatic checks <b>{loading&&!status?'LOADING':'COMPLETED'}</b></div></section>
   <section className="panel metric"><div className="metric-head">Issues found <i className="orange"><ShieldAlert/></i></div><strong>{checks.length-passed}</strong><div className="metric-foot">Inventory and service checks <b>{status?'LIVE':'OFFLINE'}</b></div></section>
  </div>
  {error&&<div className="dashboard-alert" role="alert"><AlertTriangle size={16}/><span>{error}</span><button className="text-btn" onClick={()=>void load()}>Retry</button></div>}
  <section className="panel diagnostics-panel">
   <div className="panel-head"><div><h3>Diagnostic checklist</h3><p>Automatic inventory validation and live service/database health{lastRun?' · checked '+new Date(lastRun).toLocaleTimeString():''}</p></div><button className="btn primary" onClick={()=>void load()} disabled={loading}><Play size={14}/> {loading?'Checking…':'Re-run checks'}</button></div>
   {checks.map(check=><div className="diagnostic-row" key={check.name}><span className={'diagnostic-icon '+(check.passed?'passed':'failed')}>{check.passed?<CheckCircle2/>:<AlertTriangle/>}</span><div className="diagnostic-copy"><b>{check.name}</b><small>{check.detail}</small></div><span className="pill neutral">{check.scope==='service'?'SERVICE':'INVENTORY'}</span><span className={'diagnostic-result '+(check.passed?'passed':'failed')}>{check.passed?'Passed':check.count+' issue(s)'}</span></div>)}
   {!status&&!error&&<div className="diagnostic-row"><span className="diagnostic-icon pending"><ShieldCheck/></span><div className="diagnostic-copy"><b>Reading service status…</b><small>Inventory checks run immediately; service checks appear once the API responds.</small></div></div>}
  </section>
  {status&&<div className="dashboard-bottom-grid">
   <section className="panel dashboard-panel"><div className="panel-head"><div><h3>Service runtime</h3><p>Local Windows Service and Node.js runtime</p></div></div><div className="dashboard-policy-grid">
    <div><small>Application version</small><b>{status.applicationVersion}</b></div>
    <div><small>Process ID</small><b>{status.service.pid}</b></div>
    <div><small>Resident memory</small><b>{fmtBytes(status.service.memoryRssBytes)}</b></div>
    <div><small>Database file</small><b>{fmtBytes(status.database.fileSizeBytes)}</b></div>
    <div><small>Journal mode</small><b>{status.database.journalMode.toUpperCase()}</b></div>
    <div><small>Applied migrations</small><b>{status.database.appliedMigrations}</b></div>
   </div></section>
   <section className="panel dashboard-panel"><div className="panel-head"><div><h3>Data footprint</h3><p>Records stored in the local SQLite database</p></div></div><div className="dashboard-policy-grid">
    <div><small>Branches</small><b>{status.records.branches}</b></div>
    <div><small>Devices</small><b>{status.records.devices}</b></div>
    <div><small>Switch ports</small><b>{status.records.switchPorts}</b></div>
    <div><small>Monitoring results</small><b>{status.records.latestChecks}</b></div>
    <div><small>Router history samples</small><b>{status.records.routerHistorySamples}</b></div>
    <div><small>Audit events</small><b>{status.records.auditEvents}</b></div>
   </div></section>
  </div>}
  <div className="demo"><ShieldCheck size={18}/><div><b>Read-only diagnostics</b><small>Checks read the local SQLite database and process state only. No Ping, SNMP, Agent, port scan or remote operation is performed by this page.</small></div><span>SAFE</span></div>
 </div>;
}
export function ReportsPage({devices,jobs,branches}:{devices:Device[];jobs:Job[];branches:{id:string;name:string}[]}) {
 const counts=['Online','Warning','Offline','Maintenance'].map(status=>({status,count:devices.filter(d=>d.status===status).length}));
 const exportCsv=()=>{
  const rows=[['Device ID','Name','Type','Branch','IP Address','Status','Last Update'],...devices.map(d=>[d.id,d.name,d.type,d.branch,d.ip,d.status,d.updated])];
  const quote=(value:string)=>{
   const safe=/^\s*[=+\-@]/.test(value)?"'"+value:value;
   return '"'+safe.replace(/"/g,'""')+'"';
  };
  const csv='\uFEFF'+rows.map(row=>row.map(quote).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download='hyperfamily-device-inventory-demo.csv';
  document.body.appendChild(link);link.click();link.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
 };
 return <div className="reports-page">
  <div className="metrics">
   <section className="panel metric"><div className="metric-head">Total devices <i className="teal"><HardDrive/></i></div><strong>{devices.length}</strong><div className="metric-foot">Inventory snapshot <b>DEMO</b></div></section>
   <section className="panel metric"><div className="metric-head">Branches <i className="blue"><Network/></i></div><strong>{branches.length}</strong><div className="metric-foot">With registered devices <b>DEMO</b></div></section>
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


/* Phase 0 workspaces: designed previews with explicit non-operational states */
export function TerminalPage() {
 const targets=[{name:'Windows endpoints',detail:'PowerShell session · Windows Agent',icon:<Terminal/>,state:'Not connected'},{name:'Network infrastructure',detail:'SSH session · Router and switch CLI',icon:<Server/>,state:'Not connected'},{name:'Secure session broker',detail:'Credential vault and audited access',icon:<LockKeyhole/>,state:'Planned'}];
 return <div className="workspace-page terminal-workspace">
  <section className="workspace-hero">
   <div className="workspace-hero-copy"><span className="workspace-kicker"><Terminal size={14}/> COMMAND WORKSPACE</span><h2>Secure terminal access</h2><p>A centralized command-line workspace for approved infrastructure operations. Session execution will be enabled after the backend, credential vault and endpoint integrations are implemented.</p><div className="workspace-hero-meta"><span><i/> Local preview</span><span><LockKeyhole size={13}/> No active sessions</span></div></div>
   <div className="workspace-hero-art"><div className="terminal-window"><div className="terminal-window-bar"><i/><i/><i/><span>hf-terminal</span></div><div className="terminal-window-body"><span className="terminal-muted">HyperFamily Secure Shell</span><p><b>$</b> session status</p><p className="terminal-output">No active connection</p><p><b>$</b> <span className="terminal-cursor"/></p></div></div></div>
  </section>
  <div className="workspace-section-heading"><div><h3>Connection targets</h3><p>Available connection types planned for this workspace</p></div><span className="workspace-count">03 TYPES</span></div>
  <div className="workspace-target-grid">{targets.map(target=><article className="panel workspace-target" key={target.name}><span className="workspace-target-icon">{target.icon}</span><div className="workspace-target-copy"><b>{target.name}</b><small>{target.detail}</small></div><span className="workspace-state">{target.state}</span></article>)}</div>
  <section className="panel workspace-flow"><div className="panel-head"><div><h3>How a secure session will work</h3><p>Planned workflow · not active in this preview</p></div><span className="pill neutral">PLANNED</span></div><div className="workspace-steps"><div><span>01</span><b>Select a managed device</b><small>Choose a registered endpoint or network device</small></div><div><span>02</span><b>Authorize the session</b><small>Resolve credentials securely and apply access policy</small></div><div><span>03</span><b>Connect with audit trail</b><small>Open a session and record operator activity</small></div></div></section>
  <div className="demo"><ShieldCheck size={18}/><div><b>Terminal is a non-operational preview</b><small>No SSH, PowerShell, WinRM, Telnet, command execution or credential retrieval is available in this build.</small></div><span>SAFE</span></div>
 </div>;
}
export function RemoteDesktopPage() {
 const methods=[{name:'Windows Remote Desktop',protocol:'RDP',detail:'Connect to managed Windows clients and checkout endpoints',icon:<Monitor/>},{name:'MikroTik Winbox',protocol:'WINBOX',detail:'Open router and wireless controller management sessions',icon:<Network/>},{name:'Support session',protocol:'HELPER',detail:'Launch an approved desktop support helper in the operator session',icon:<LifeBuoy/>}];
 return <div className="workspace-page remote-workspace">
  <section className="workspace-hero remote-hero"><div className="workspace-hero-copy"><span className="workspace-kicker"><Monitor size={14}/> REMOTE OPERATIONS</span><h2>Remote access center</h2><p>A single workspace for controlled remote support across branches. Connection launch, session authorization and audit logging are planned for a later implementation phase.</p><div className="workspace-hero-meta"><span><i/> Preview environment</span><span><LockKeyhole size={13}/> Session controls unavailable</span></div></div><div className="remote-hero-visual"><div className="remote-screen"><div className="remote-screen-top"><span/><span/><span/></div><div className="remote-screen-content"><div className="remote-screen-sidebar"/><div className="remote-screen-main"><i/><i/><i/><b>REMOTE SESSION</b></div></div></div><span className="remote-orbit orbit-one"/><span className="remote-orbit orbit-two"/></div></section>
  <div className="workspace-section-heading"><div><h3>Connection methods</h3><p>Supported workflows planned for the remote operations module</p></div><span className="workspace-count">03 METHODS</span></div>
  <div className="workspace-target-grid">{methods.map(method=><article className="panel workspace-target" key={method.protocol}><span className="workspace-target-icon">{method.icon}</span><div className="workspace-target-copy"><b>{method.name}</b><small>{method.detail}</small></div><span className="workspace-protocol">{method.protocol}</span></article>)}</div>
  <section className="panel remote-security"><span className="remote-security-icon"><ShieldCheck/></span><div><b>Access control comes first</b><p>Remote sessions will require an explicitly selected target, protected credentials, operator authorization and an audit record. No remote session can be started from this preview.</p></div><span className="pill neutral">NOT CONNECTED</span></section>
  <div className="demo"><ShieldCheck size={18}/><div><b>Remote access is not enabled</b><small>No RDP, Winbox, TeamViewer, remote desktop bridge or remote command is launched by this page.</small></div><span>SAFE</span></div>
 </div>;
}
const helpArticles=[{category:'Getting started',title:'Understand the workspace',detail:'Navigation, dashboard indicators and the local demo environment',icon:<BookOpen/>},{category:'Inventory',title:'Manage branches and devices',detail:'Register branches, review equipment and use inventory filters',icon:<Server/>},{category:'Operations',title:'Monitoring and job center',detail:'Understand simulated health checks, jobs and notifications',icon:<Activity/>},{category:'Administration',title:'Software updates and settings',detail:'Select a release channel and manage local update preferences',icon:<Settings2/>},{category:'Security',title:'Remote access and credentials',detail:'Planned access controls, protected secrets and audit history',icon:<LockKeyhole/>},{category:'Reports',title:'Export inventory data',detail:'Create a CSV snapshot from the current local demo records',icon:<FileText/>}];
export function HelpCenterPage() {
 const [query,setQuery]=useState('');
 const visible=helpArticles.filter(article=>(article.title+' '+article.detail+' '+article.category).toLowerCase().includes(query.trim().toLowerCase()));
 return <div className="workspace-page help-workspace">
  <section className="help-hero"><span className="workspace-kicker"><LifeBuoy size={14}/> HYPERFAMILY SUPPORT</span><h2>How can we help?</h2><p>Browse practical guidance for the current application preview.</p><label className="help-search"><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search help topics..." aria-label="Search help topics"/><kbd>{visible.length} TOPICS</kbd></label></section>
  <div className="workspace-section-heading"><div><h3>Browse by topic</h3><p>Guides and reference topics for your workspace</p></div><span className="workspace-count">{visible.length} RESULTS</span></div>
  <div className="help-article-grid">{visible.map(article=><article className="panel help-article" key={article.title}><span className="help-article-icon">{article.icon}</span><div><small>{article.category}</small><b>{article.title}</b><p>{article.detail}</p></div><ArrowUpRight size={16}/></article>)}</div>
  {visible.length===0&&<div className="panel help-no-results"><Search size={22}/><b>No matching topics</b><small>Try another keyword or clear the search field.</small><button className="btn ghost" onClick={()=>setQuery('')}>Clear search</button></div>}
  <section className="panel help-contact"><span><CircleHelp size={20}/></span><div><b>Need more detailed guidance?</b><p>The help center will expand with setup walkthroughs, troubleshooting guides and operational procedures as the corresponding modules are implemented.</p></div><span className="pill neutral">DOCUMENTATION PREVIEW</span></section>
 </div>;
}
