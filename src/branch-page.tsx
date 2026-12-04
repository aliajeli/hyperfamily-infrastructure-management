import {useEffect,useMemo,useState} from 'react';
import {Activity,AlertTriangle,ArrowLeft,Building2,ChevronRight,Clock,HardDrive,Link2,Mail,Phone,Router,ShieldCheck,Users} from 'lucide-react';
import {CartesianGrid,Line,LineChart,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts';
import {api} from './services/api-client';
import {buildLatencySeries,latencyDomain,summarizeLatency,type HistorySample} from './services/dashboard-data';
import type {BranchRecord,Device} from './types';

type Tab='Overview'|'Equipment'|'Ping history'|'Contacts';
const TABS:Tab[]=['Overview','Equipment','Ping history','Contacts'];
const fmt=(value:string|null|undefined,fallback='—')=>value?new Date(value).toLocaleString():fallback;
const clock=(value:string|null|undefined)=>value?new Date(value).toLocaleTimeString():'—';

/**
 * Full-page branch view. Opens from the dashboard (and from the Branches list)
 * as its own route so the dashboard stays a compact widget board. Router ping
 * history is fetched on demand for the selected retention window and is
 * plotted as latency in milliseconds, not just online/offline.
 */
export function BranchPage({branch,devices,onBack,onOpenDevices,onEdit,onCheck,checking,notice,error}:{
  branch: BranchRecord;
  devices: Device[];
  onBack: () => void;
  onOpenDevices: (branchName: string) => void;
  onEdit: (branch: BranchRecord) => void;
  onCheck: (branch: BranchRecord) => void;
  checking: boolean;
  notice: string;
  error: string;
}){
  const [tab,setTab]=useState<Tab>('Overview');
  const [history,setHistory]=useState<HistorySample[]>([]);
  const [historyLoading,setHistoryLoading]=useState(false);
  const [historyError,setHistoryError]=useState('');
  const [days,setDays]=useState(1);
  const [checks,setChecks]=useState<Awaited<ReturnType<typeof api.monitoring.latest>>>([]);
  const router=useMemo(()=>devices.find(device=>device.type.toLowerCase()==='router')??null,[devices]);
  const byType=useMemo(()=>{
    const groups=new Map<string,Device[]>();
    for(const device of devices){const list=groups.get(device.type)??[];list.push(device);groups.set(device.type,list);}
    return [...groups.entries()].sort((a,b)=>a[0].localeCompare(b[0]));
  },[devices]);

  useEffect(()=>{let active=true;api.monitoring.latest().then(rows=>{if(active)setChecks(rows)}).catch(()=>{if(active)setChecks([])});return()=>{active=false}},[branch.id,notice]);
  useEffect(()=>{
    if(!router){setHistory([]);return;}
    let active=true;setHistoryLoading(true);setHistoryError('');
    api.monitoring.routerHistory(router.id,days).then(rows=>{if(active)setHistory(rows)}).catch(error=>{if(active)setHistoryError(error instanceof Error?error.message:'Router history could not be loaded.')}).finally(()=>{if(active)setHistoryLoading(false)});
    return()=>{active=false};
  },[router?.id,days,notice]);

  const checkFor=(device:Device)=>checks.find(row=>row.device_id===device.id)??null;
  const summary=summarizeLatency(history);
  const series=buildLatencySeries(history,80);
  const domain=latencyDomain(history);
  const reachable=devices.filter(device=>checkFor(device)?.result==='reachable').length;
  const noReply=devices.filter(device=>checkFor(device)?.result==='unreachable').length;
  const probeErrors=devices.filter(device=>checkFor(device)?.result==='error').length;
  const unchecked=devices.length-reachable-noReply-probeErrors;

  return <div className="branch-page">
    <button className="back-link" onClick={onBack}><ArrowLeft size={14}/> Back to dashboard</button>
    <div className="branch-hero panel">
      <div className="branch-hero-main">
        <span className="branch-hero-icon"><Building2 size={22}/></span>
        <div><h2>{branch.name}</h2><p>Warehouse {branch.warehouseId||'not set'} · Branch ID {branch.id}</p></div>
      </div>
      <div className="branch-hero-actions">
        <button className="btn ghost" onClick={()=>onEdit(branch)}>Edit branch</button>
        <button className="btn ghost" onClick={()=>onOpenDevices(branch.name)}><HardDrive size={14}/> Equipment</button>
        <button className="btn primary" onClick={()=>onCheck(branch)} disabled={checking}>{checking?'Checking…':'Run branch check'}</button>
      </div>
      <div className="branch-hero-stats">
        <div><small>Devices</small><b>{devices.length}</b></div>
        <div><small>Reachable</small><b>{reachable}</b></div>
        <div><small>No reply</small><b>{noReply}</b></div>
        <div><small>Probe errors</small><b>{probeErrors}</b></div>
        <div><small>Router ping</small><b>{summary.latest===null?'—':summary.latest+' ms'}</b></div>
      </div>
    </div>
    {notice&&<div className="dashboard-notice" role="status"><ShieldCheck size={15}/>{notice}</div>}
    {error&&<div className="dashboard-alert" role="alert"><AlertTriangle size={15}/><span>{error}</span></div>}
    <div className="branch-tabs" role="tablist" aria-label="Branch sections">
      {TABS.map(item=><button key={item} role="tab" aria-selected={tab===item} className={tab===item?'is-active':''} onClick={()=>setTab(item)}>{item}</button>)}
    </div>

    {tab==='Overview'&&<div className="branch-overview-grid">
      <section className="panel widget-inner">
        <div className="widget-head"><div><h3>Router ping latency</h3><p>{router?router.name+' · '+router.ip:'No router registered for this branch'}</p></div><span className="widget-meta">{history.length} samples</span></div>
        {router&&series.some(point=>point.latency!==null)?<div className="branch-chart">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={series} margin={{top:10,right:16,left:0,bottom:0}}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--line)"/>
              <XAxis dataKey="label" minTickGap={40} tick={{fontSize:10,fill:'var(--muted)'}}/>
              <YAxis domain={domain} tick={{fontSize:10,fill:'var(--muted)'}} width={54} unit=" ms"/>
              <Tooltip content={({active,payload})=>active&&payload?.length?<div className="dashboard-chart-tooltip"><b>{payload[0].payload.label}</b><span>{payload[0].payload.latency===null?'No reply (gap)':payload[0].payload.latency+' ms'}</span><small>{payload[0].payload.result}</small></div>:null}/>
              <Line type="monotone" dataKey="latency" name="Ping latency" stroke="var(--teal)" strokeWidth={2.4} dot={false} connectNulls={false} isAnimationActive={false}/>
            </LineChart>
          </ResponsiveContainer>
        </div>:<div className="widget-empty"><Activity size={18}/><b>{router?'No ping samples yet':'Router not registered'}</b><span>{router?'Run a branch check or wait for the scheduled router probe to record latency.':'Register a router with a management IPv4 address to chart latency.'}</span></div>}
        <div className="branch-latency-grid">
          <div><small>Latest</small><b>{summary.latest===null?'—':summary.latest+' ms'}</b></div>
          <div><small>Average</small><b>{summary.average===null?'—':summary.average+' ms'}</b></div>
          <div><small>Minimum</small><b>{summary.minimum===null?'—':summary.minimum+' ms'}</b></div>
          <div><small>Maximum</small><b>{summary.maximum===null?'—':summary.maximum+' ms'}</b></div>
          <div><small>Replies</small><b>{summary.reachable}/{summary.total}</b></div>
        </div>
      </section>
      <section className="panel widget-inner">
        <div className="widget-head"><div><h3>Equipment mix</h3><p>Registered devices by type</p></div><span className="widget-meta">{devices.length} total</span></div>
        <div className="branch-type-list">{byType.map(([type,list])=><div key={type}><span>{type}</span><b>{list.length}</b><span className="branch-type-bar"><i style={{width:Math.round(list.length/Math.max(1,devices.length)*100)+'%'}}/></span></div>)}{byType.length===0&&<div className="widget-empty"><HardDrive size={18}/><b>No equipment yet</b><span>Register devices for this branch.</span></div>}</div>
        <div className="branch-status-split"><span><i className="tone-good"/>{reachable} reachable</span><span><i className="tone-warn"/>{noReply} no reply</span><span><i className="tone-bad"/>{probeErrors} errors</span><span><i className="tone-muted"/>{unchecked} unchecked</span></div>
      </section>
      <section className="panel widget-inner">
        <div className="widget-head"><div><h3>Contacts and links</h3><p>Branch ownership and WAN links</p></div><button className="text-btn" onClick={()=>setTab('Contacts')}>Details <ChevronRight size={13}/></button></div>
        <div className="branch-contact-list">
          <div><Users size={14}/><span><small>Manager</small><b>{branch.manager||'Not assigned'}</b></span></div>
          <div><Phone size={14}/><span><small>Manager phone</small><b>{branch.managerPhone||'—'}</b></span></div>
          <div><Users size={14}/><span><small>Deputy</small><b>{branch.deputy||'Not assigned'}</b></span></div>
          <div><Phone size={14}/><span><small>Deputy phone</small><b>{branch.deputyPhone||'—'}</b></span></div>
          <div><Link2 size={14}/><span><small>Configured links</small><b>{branch.links.filter(value=>value.trim()).length}/3</b></span></div>
        </div>
      </section>
    </div>}

    {tab==='Equipment'&&<section className="panel branch-equipment-panel">
      <div className="widget-head"><div><h3>Branch equipment</h3><p>Latest ICMP reachability for every device in this branch</p></div><button className="text-btn" onClick={()=>onOpenDevices(branch.name)}>Open inventory <ChevronRight size={13}/></button></div>
      <div className="branch-equipment-list">
        {devices.map(device=>{const check=checkFor(device);const state=!device.ip.trim()?'no-ip':!check?'unchecked':check.result;return <div className="branch-equipment-row" key={device.id}>
          <span className="branch-equipment-type">{device.type==='Router'?<Router size={14}/>:<HardDrive size={14}/>}<b>{device.name}</b></span>
          <code>{device.ip||'No IP'}</code>
          <span className={'dashboard-result '+(state==='reachable'?'is-good':state==='unreachable'?'is-warning':state==='error'?'is-error':'is-muted')}><i/>{state==='reachable'?'Reachable':state==='unreachable'?'No reply':state==='error'?'Probe error':state==='no-ip'?'No IP':'Not checked'}</span>
          <span className="branch-equipment-latency">{check&&typeof check.latency_ms==='number'?check.latency_ms+' ms':'—'}</span>
          <span className="branch-equipment-time">{check?clock(check.checked_at):'Never'}</span>
        </div>;})}
        {devices.length===0&&<div className="widget-empty"><HardDrive size={18}/><b>No equipment registered</b><span>Add devices and assign them to {branch.name}.</span><button className="btn primary" onClick={()=>onOpenDevices(branch.name)}>Add equipment</button></div>}
      </div>
    </section>}

    {tab==='Ping history'&&<section className="panel branch-history-panel">
      <div className="widget-head"><div><h3>Ping history</h3><p>{router?router.name+' · '+router.ip:'No router registered'}</p></div><label className="branch-history-range">Range<select value={days} onChange={event=>setDays(Number(event.target.value))}>{[1,3,7,14,30].map(value=><option key={value} value={value}>{value} day{value===1?'':'s'}</option>)}</select></label></div>
      {historyLoading?<div className="widget-empty"><Clock size={18}/><b>Loading history…</b></div>:historyError?<div className="dashboard-alert" role="alert"><AlertTriangle size={15}/><span>{historyError}</span></div>:!router?<div className="widget-empty"><Router size={18}/><b>Router not registered</b><span>History is only stored for routers.</span></div>:<>
        <div className="branch-chart branch-chart-tall"><ResponsiveContainer width="100%" height="100%"><LineChart data={series} margin={{top:10,right:16,left:0,bottom:0}}><CartesianGrid strokeDasharray="3 3" stroke="var(--line)"/><XAxis dataKey="label" minTickGap={44} tick={{fontSize:10,fill:'var(--muted)'}}/><YAxis domain={domain} tick={{fontSize:10,fill:'var(--muted)'}} width={54} unit=" ms"/><Tooltip content={({active,payload})=>active&&payload?.length?<div className="dashboard-chart-tooltip"><b>{payload[0].payload.label}</b><span>{payload[0].payload.latency===null?'No reply (gap)':payload[0].payload.latency+' ms'}</span><small>{payload[0].payload.result}</small></div>:null}/><Line type="monotone" dataKey="latency" stroke="var(--teal)" strokeWidth={2.2} dot={false} connectNulls={false} isAnimationActive={false}/></LineChart></ResponsiveContainer></div>
        <div className="branch-history-table"><table><thead><tr><th>TIME</th><th>RESULT</th><th>LATENCY</th><th>DETAIL</th></tr></thead><tbody>{[...history].reverse().slice(0,60).map(sample=><tr key={sample.id}><td>{fmt(sample.checked_at)}</td><td><span className={'dashboard-result '+(sample.result==='reachable'?'is-good':sample.result==='unreachable'?'is-warning':'is-error')}><i/>{sample.result==='reachable'?'Reachable':sample.result==='unreachable'?'No reply':'Probe error'}</span></td><td>{typeof sample.latency_ms==='number'?sample.latency_ms+' ms':'—'}</td><td>{sample.detail||'—'}</td></tr>)}</tbody></table>{history.length===0&&<div className="widget-empty"><Activity size={18}/><b>No samples in this range</b><span>Run a branch check to record the first sample.</span></div>}</div>
      </>}
    </section>}

    {tab==='Contacts'&&<div className="branch-overview-grid">
      <section className="panel widget-inner"><div className="widget-head"><div><h3>Ownership</h3><p>Branch manager and deputy</p></div></div>
        <div className="branch-contact-list">
          <div><Users size={14}/><span><small>Manager</small><b>{branch.manager||'Not assigned'}</b></span><span><small>Phone</small><b>{branch.managerPhone||'—'}</b></span></div>
          <div><Users size={14}/><span><small>Deputy manager</small><b>{branch.deputy||'Not assigned'}</b></span><span><small>Phone</small><b>{branch.deputyPhone||'—'}</b></span></div>
        </div></section>
      <section className="panel widget-inner"><div className="widget-head"><div><h3>Branch links</h3><p>Up to three WAN or inter-branch references</p></div><button className="text-btn" onClick={()=>onEdit(branch)}>Edit <ChevronRight size={13}/></button></div>
        <div className="branch-contact-list">{branch.links.map((link,index)=><div key={index}><Link2 size={14}/><span><small>Link {index+1}</small><b>{link||'Not configured'}</b></span></div>)}</div></section>
      <section className="panel widget-inner"><div className="widget-head"><div><h3>Identity</h3><p>Stored in the local SQLite inventory</p></div></div>
        <div className="branch-contact-list"><div><Building2 size={14}/><span><small>Branch name</small><b>{branch.name}</b></span></div><div><Mail size={14}/><span><small>Branch ID</small><b>{branch.id}</b></span></div><div><HardDrive size={14}/><span><small>Warehouse ID</small><b>{branch.warehouseId||'—'}</b></span></div></div></section>
    </div>}
    <div className="demo"><ShieldCheck size={16}/><div><b>Read-only view</b><small>This page reads stored inventory and ICMP history from the local service. Editing a branch or running a check is explicit and audited.</small></div><span>LIVE</span></div>
  </div>;
}
