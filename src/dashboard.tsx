import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Activity,AlertTriangle,Building2,CheckCircle2,ChevronRight,HardDrive,LayoutGrid,RefreshCw,RotateCcw,Router} from 'lucide-react';
import {Responsive,WidthProvider,type Layout} from 'react-grid-layout';
import {api,ApiError,type ProbeMetrics,type ScheduleState} from './services/api-client';
import {
  DASHBOARD_BACKOFF_BASE_MS,
  DASHBOARD_REFRESH_MS,
  computeDashboardAfter,
  mergeDashboardHistories,
  nextBackoffMs,
  sparklinePath,
  summarizeLatency,
  type HistorySample,
} from './services/dashboard-data';
import {
  DASHBOARD_BREAKPOINTS,
  DASHBOARD_COLS,
  defaultDashboardLayouts,
  layoutSignature,
  loadDashboardLayouts,
  saveDashboardLayouts,
  type BreakpointId,
  type DashboardLayouts,
  type WidgetLayout,
} from './services/dashboard-layout';
import type {BranchRecord, Device} from './types';

type Check = Awaited<ReturnType<typeof api.monitoring.latest>>[number];
type DashboardResult = {checks: Check[]; schedule: ScheduleState | null; routerSchedule: ScheduleState | null; retentionDays: number; metrics: ProbeMetrics | null; histories: Record<string, HistorySample[]>; serverTime: string};

const ROW_HEIGHT = 46;
const ResponsiveGrid = WidthProvider(Responsive);

/**
 * Dashboard overview: one batched read per refresh cycle, shown as a
 * draggable/resizable widget grid. The display refresh is read-only and never
 * launches an ICMP probe; probes run from the Windows Service schedulers or an
 * explicit operator check.
 */
export function DashboardOverview({devices,branches,schedule,routerSchedule,retentionDays,onNavigate,onOpenBranch}:{
  devices: Device[];
  branches: BranchRecord[];
  schedule: ScheduleState | null;
  routerSchedule: ScheduleState | null;
  retentionDays: number;
  onNavigate: (page: string, options?: {branchId?: string; deviceId?: string}) => void;
  onOpenBranch: (branchId: string, tab?: string) => void;
}) {
  const [result,setResult]=useState<DashboardResult|null>(null);
  const [loading,setLoading]=useState(true);
  const [running,setRunning]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [stale,setStale]=useState(false);
  const [throttled,setThrottled]=useState(false);
  const [layouts,setLayouts]=useState<Record<BreakpointId,WidgetLayout[]>>(()=>loadDashboardLayouts(typeof window==='undefined'?undefined:window.localStorage));
  const inFlightRef=useRef(false);
  const tickRef=useRef<()=>void>(()=>{});
  const historiesRef=useRef<Record<string,HistorySample[]>>({});
  const routerIds=useMemo(()=>devices.filter(d=>d.type.toLowerCase()==='router'&&d.ip.trim()).map(d=>d.id),[devices]);
  const routerIdsKey=routerIds.join(',');


  useEffect(()=>{
    let cancelled=false,timer:number|undefined,backoffMs=0,firstTick=true;
    const scheduleNext=(delay:number)=>{if(timer!==undefined)window.clearTimeout(timer);timer=window.setTimeout(()=>void tick(),delay);};
    const tick=async()=>{
      if(timer!==undefined){window.clearTimeout(timer);timer=undefined;}
      if(cancelled||inFlightRef.current)return;
      if(document.hidden){scheduleNext(DASHBOARD_REFRESH_MS);return;}
      inFlightRef.current=true;
      if(firstTick)setLoading(true);
      try{
        const after=firstTick?undefined:computeDashboardAfter(historiesRef.current,routerIds);
        const payload=await api.monitoring.dashboard(undefined,after);
        if(cancelled)return;
        firstTick=false;backoffMs=0;
        const merged=mergeDashboardHistories(historiesRef.current,payload.routerHistory);
        historiesRef.current=merged;
        setResult({checks:payload.latest,schedule:payload.schedules.nonRouter,routerSchedule:payload.schedules.router,retentionDays:payload.retentionDays,metrics:payload.probeMetrics,histories:merged,serverTime:payload.serverTime});
        setStale(false);setThrottled(false);setError('');
      }catch(e){
        if(cancelled)return;
        if(e instanceof ApiError&&e.status===429){
          const wait=nextBackoffMs(backoffMs,e.retryAfterMs);
          backoffMs=Math.max(DASHBOARD_BACKOFF_BASE_MS,wait);
          setThrottled(true);setStale(true);
          setError('Monitoring data is temporarily rate-limited. Showing the last known results; refreshing resumes automatically.');
        }else{setStale(true);setError(e instanceof Error?e.message:'Monitoring data could not be refreshed.');}
      }finally{
        inFlightRef.current=false;
        if(firstTick)setLoading(false);
        if(!cancelled)scheduleNext(backoffMs>0?backoffMs:DASHBOARD_REFRESH_MS);
      }
    };
    tickRef.current=()=>void tick();
    void tick();
    const onVisibility=()=>{if(!document.hidden)void tick();};
    document.addEventListener('visibilitychange',onVisibility);
    return ()=>{cancelled=true;if(timer!==undefined)window.clearTimeout(timer);document.removeEventListener('visibilitychange',onVisibility);};
  },[routerIdsKey,routerIds]);

  const onLayoutChange=useCallback((_current:Layout[]|undefined,all:DashboardLayouts)=>{
    setLayouts(previous=>{
      const signature=layoutSignature(all as DashboardLayouts);
      if(signature===layoutSignature(previous))return previous;
      saveDashboardLayouts(window.localStorage,all as DashboardLayouts);
      return all as Record<BreakpointId,WidgetLayout[]>;
    });
  },[]);
  const resetLayout=()=>{const defaults=defaultDashboardLayouts();setLayouts(defaults);saveDashboardLayouts(window.localStorage,defaults);setNotice('Widget layout reset to the default arrangement.');};

  const checks=result?.checks??[];
  const metrics=result?.metrics??null;
  const histories=result?.histories??{};
  const retention=result?.retentionDays??retentionDays;
  const routerPolicy=result?.routerSchedule??routerSchedule;
  const otherPolicy=result?.schedule??schedule;
  const checkedById=useMemo(()=>new Map(checks.map(c=>[c.device_id,c])),[checks]);
  const targets=devices.filter(d=>d.ip.trim());
  const reachable=checks.filter(c=>c.result==='reachable').length;
  const noReply=checks.filter(c=>c.result==='unreachable').length;
  const probeErrors=checks.filter(c=>c.result==='error').length;
  const untested=Math.max(0,targets.length-checks.length);
  const checkedAt=checks.reduce((value,item)=>item.checked_at>value?item.checked_at:value,'');
  const stateFor=(device:Device)=>{const check=checkedById.get(device.id);return !device.ip.trim()?'no-ip':!check?'unchecked':check.result};
  const label=(state:string)=>state==='reachable'?'Reachable':state==='unreachable'?'No reply':state==='error'?'Probe error':state==='no-ip'?'No IP':state==='missing-router'?'No router':'Not checked';
  const tone=(state:string)=>state==='reachable'?'is-good':state==='unreachable'?'is-warning':state==='error'?'is-error':'is-muted';
  const fmt=(value:string|null|undefined)=>value?new Date(value).toLocaleString():'—';
  const fmtLatency=(value:number|null|undefined)=>value===null||value===undefined?'—':value+' ms';
  const now=result?.serverTime??new Date().toISOString();

  const branchRows=branches.map(branch=>{
    const list=devices.filter(device=>device.branch===branch.name);
    const router=list.find(device=>device.type.toLowerCase()==='router')??null;
    const points=list.filter(device=>['checkout','pos'].includes(device.type.toLowerCase()));
    const samples=router?histories[router.id]??[]:[];
    return {branch,list,router,points,samples,summary:summarizeLatency(samples),routerState:router?stateFor(router):'missing-router',pointsUp:points.filter(device=>stateFor(device)==='reachable').length};
  });

  const runCheck=async(branchId?:string)=>{
    if(running)return;
    const scope=branchId?devices.filter(device=>device.branch===branches.find(b=>b.id===branchId)?.name):devices;
    const ids=scope.filter(device=>device.ip.trim()).map(device=>device.id);
    if(ids.length===0){setNotice('No registered management IP targets in this scope.');return;}
    setRunning(true);setError('');setNotice('');
    try{
      let checked=0;
      for(let index=0;index<ids.length;index+=25)checked+=(await api.monitoring.check(ids.slice(index,index+25))).checked;
      tickRef.current();
      setNotice('ICMP check completed for '+checked+' device(s).');
    }catch(e){setError(e instanceof Error?e.message:'The ICMP check could not be completed.');}
    finally{setRunning(false);}
  };

  const renderWidget=useCallback((id:string)=>{
    if(id==='stats') return <div className="widget-stats">
      <WidgetStat title="Branches" value={branches.length} detail="Registered locations" tone="teal" icon={<Building2 size={16}/>} onOpen={()=>onNavigate('Branches')}/>
      <WidgetStat title="Devices" value={devices.length} detail={targets.length+' with management IP'} tone="blue" icon={<HardDrive size={16}/>} onOpen={()=>onNavigate('Devices')}/>
      <WidgetStat title="Reachable" value={reachable} detail={untested+' not checked yet'} tone="green" icon={<CheckCircle2 size={16}/>} onOpen={()=>onNavigate('Monitoring')}/>
      <WidgetStat title="Needs review" value={noReply+probeErrors} detail={noReply+' no reply · '+probeErrors+' probe error'} tone="orange" icon={<AlertTriangle size={16}/>} onOpen={()=>onNavigate('Monitoring')}/>
    </div>;
    if(id==='branches') return <div className="widget-inner">
      <div className="widget-head"><div><h3>Branch connectivity</h3><p>Live ICMP status and ping latency · select a branch to open it</p></div><span className="widget-meta">{checkedAt?'Last probe '+fmt(checkedAt):'No probe yet'}</span></div>
      <div className="widget-branch-grid">
        {branchRows.map(row=>(
          <button type="button" key={row.branch.id} className="widget-branch-card" onClick={()=>onOpenBranch(row.branch.id)}>
            <span className="widget-branch-top"><span className="widget-branch-icon"><Building2 size={15}/></span><span className="widget-branch-title"><b>{row.branch.name}</b><small>{row.list.length} devices · {row.points.length} POS</small></span><ChevronRight size={15}/></span>
            <span className="widget-branch-row"><span>Router</span><span className={'dashboard-result '+tone(row.routerState)}><i/>{label(row.routerState)}</span></span>
            <span className="widget-branch-row"><span>Ping</span><b>{fmtLatency(row.summary.latest)}</b></span>
            <span className="widget-branch-row"><span>Avg / peak</span><b>{fmtLatency(row.summary.average)} / {fmtLatency(row.summary.maximum)}</b></span>
            <span className="widget-branch-row"><span>POS reachable</span><b>{row.points.length?row.pointsUp+'/'+row.points.length:'—'}</b></span>
            <span className="widget-branch-spark">{row.samples.length?<svg viewBox="0 0 84 20" role="img" aria-label={'Ping latency trend for '+row.branch.name}><polyline points={sparklinePath(row.samples)}/></svg>:<small>Awaiting samples</small>}</span>
          </button>
        ))}
        {branchRows.length===0&&<div className="widget-empty"><Building2 size={18}/><b>No branches registered</b><span>Add a branch to start monitoring.</span><button className="btn primary" onClick={()=>onNavigate('Branches')}>Add branch</button></div>}
      </div>
    </div>;
    if(id==='probe') return <div className="widget-inner">
      <div className="widget-head"><div><h3>Probe engine</h3><p>Shared ICMP queue for manual and scheduled runs</p></div><button className="text-btn" onClick={()=>void runCheck()} disabled={running||loading}><RefreshCw size={13}/>{running?'Checking…':'Check all'}</button></div>
      <div className="widget-kpis">
        <div><small>Active</small><b>{metrics?.activeProbes??0}</b></div>
        <div><small>Queued</small><b>{metrics?.queuedProbes??0}</b></div>
        <div><small>Limit</small><b>{metrics?.maxConcurrentProbes??'—'}</b></div>
        <div><small>Probes run</small><b>{metrics?.totalProbes??0}</b></div>
        <div><small>Errors</small><b>{metrics?.probeErrors??0}</b></div>
        <div><small>Last duration</small><b>{metrics?.lastProbeDurationMs!=null?metrics.lastProbeDurationMs+' ms':'—'}</b></div>
      </div>
      <div className="widget-foot-note">Skipped {metrics?.skippedOverlap??0} overlap · {metrics?.skippedBackoff??0} backoff · {metrics?.skippedQueueFull??0} queue full</div>
    </div>;
    if(id==='policy') return <div className="widget-inner">
      <div className="widget-head"><div><h3>Monitoring policy</h3><p>Probe cadence and history retention</p></div><button className="text-btn" onClick={()=>onNavigate('Monitoring')}>Settings <ChevronRight size={13}/></button></div>
      <div className="widget-kpis">
        <div><small>Router checks</small><b>{routerPolicy?.enabled?'Every '+routerPolicy.intervalSeconds+' s':'Disabled'}</b></div>
        <div><small>Other devices</small><b>{otherPolicy?.enabled?'Every '+otherPolicy.intervalSeconds+' s':'Disabled'}</b></div>
        <div><small>History retention</small><b>{retention} days</b></div>
        <div><small>Last router run</small><b>{fmt(routerPolicy?.lastRunAt)}</b></div>
      </div>
      {routerPolicy?.lastError&&<div className="widget-error"><AlertTriangle size={13}/>{routerPolicy.lastError}</div>}
    </div>;
    return <div className="widget-inner">
      <div className="widget-head"><div><h3>Quick actions</h3><p>Inventory and monitoring workflows</p></div></div>
      <div className="widget-actions">
        <button onClick={()=>onNavigate('Branches')}><Building2 size={15}/><span><b>Manage branches</b><small>Records and contacts</small></span></button>
        <button onClick={()=>onNavigate('Devices')}><HardDrive size={15}/><span><b>Manage devices</b><small>Routers, POS and equipment</small></span></button>
        <button onClick={()=>onNavigate('Monitoring')}><Activity size={15}/><span><b>Monitoring</b><small>Probe results and schedules</small></span></button>
        <button onClick={()=>onNavigate('Diagnostics')}><Router size={15}/><span><b>Diagnostics</b><small>Service and database health</small></span></button>
      </div>
    </div>;
  },[branchRows,checkedAt,devices.length,loading,metrics,onNavigate,onOpenBranch,otherPolicy,probeErrors,reachable,retention,routerPolicy,running,noReply,targets.length,untested]);

  return <div className="dashboard-page">
    <div className="dashboard-toolbar">
      <div>
        <span className="dashboard-live-dot"/>
        <span>Branch connectivity</span>
        <small>{loading&&!result?'Loading…':throttled?'Rate-limited · retrying automatically':stale?'Showing last known data':'Updated '+fmt(now)+' · refresh every '+DASHBOARD_REFRESH_MS/1000+'s'}</small>
      </div>
      <div>
        <button className="btn ghost" onClick={()=>tickRef.current()} disabled={loading||running}><RefreshCw size={14}/> Refresh</button>
        <button className="btn ghost" onClick={resetLayout} title="Reset widget arrangement"><RotateCcw size={14}/> Reset layout</button>
        <button className="btn primary" onClick={()=>void runCheck()} disabled={running||loading}><Activity size={14}/>{running?'Checking…':'Run ICMP check'}</button>
      </div>
    </div>
    {error&&<div className="dashboard-alert" role="alert"><AlertTriangle size={16}/><span>{error}</span><button className="text-btn" onClick={()=>tickRef.current()}>Retry</button></div>}
    {notice&&<div className="dashboard-notice" role="status"><CheckCircle2 size={15}/>{notice}</div>}
    <p className="dashboard-hint"><LayoutGrid size={13}/> Drag a widget by its handle to rearrange, or drag the corner to resize. Your arrangement is saved on this browser.</p>
    <ResponsiveGrid
      className="widget-grid"
      layouts={layouts}
      breakpoints={DASHBOARD_BREAKPOINTS}
      cols={DASHBOARD_COLS}
      rowHeight={ROW_HEIGHT}
      margin={[12,12]}
      containerPadding={[0,0]}
      draggableHandle=".widget-drag"
      isResizable
      isDraggable
      isBounded
      measureBeforeMount={false}
      onLayoutChange={onLayoutChange}
    >
      {(['stats','branches','probe','policy','actions'] as const).map(id=>(
        <div key={id} className={'panel widget widget-'+id}>
          {id!=='stats'&&<span className="widget-drag" title="Drag to move"><LayoutGrid size={13}/><span>{id==='branches'?'Branch connectivity':id==='probe'?'Probe engine':id==='policy'?'Monitoring policy':'Quick actions'}</span></span>}
          {renderWidget(id)}
        </div>
      ))}
    </ResponsiveGrid>
  </div>;
}

function WidgetStat({title,value,detail,tone,icon,onOpen}:{title:string;value:number;detail:string;tone:string;icon:React.ReactNode;onOpen:()=>void}){
  return <button type="button" className={'widget-stat tone-'+tone} onClick={onOpen}>
    <span className="widget-stat-head">{title}<i>{icon}</i></span>
    <b>{value}</b>
    <small>{detail}</small>
  </button>;
}
