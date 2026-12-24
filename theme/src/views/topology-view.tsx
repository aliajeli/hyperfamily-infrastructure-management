import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  IconActivity,
  IconAlertTriangle,
  IconCircleDot,
  IconDeviceDesktop,
  IconInfoCircle,
  IconFilter,
  IconNetwork,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconServerBolt,
  IconTrash,
  IconVideo,
  IconX,
  IconWifi,
} from '@tabler/icons-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  api,
  deviceTypeLabel,
  launchWinboxDevice,
  type TopologyBranch,
  type TopologyCamera,
  type TopologyDevice,
  type TopologyInterface,
  type TopologyMap,
} from '@/lib/api';
import { useConsole } from '@/state/use-console';
import { cn } from '@/lib/utils';

type ViewMode = 'physical' | 'vlan' | 'health';
type Relation = 'discovered' | 'manual' | 'observed' | 'inferred' | 'logical';
type Selection = { branchId: string; kind: 'node' | 'edge'; id: string } | null;

type GraphNode = {
  id: string;
  kind: 'device' | 'camera' | 'external';
  name: string;
  deviceType: string;
  status: string;
  ip: string;
  mac: string;
  vendor: string;
  model: string;
  branchId: string;
  branchName: string;
  device?: TopologyDevice;
  camera?: TopologyCamera;
};

type GraphEdge = {
  id: string;
  sourceId: string;
  targetId: string;
  sourcePort: string;
  targetPort: string;
  relation: Relation;
  medium: string;
  status: string;
  vlanId: number | null;
  evidence: string;
  lastSeenAt: string;
  manualLinkId?: string;
  notes?: string;
};

type BranchGraph = {
  branch: TopologyBranch;
  nodes: GraphNode[];
  edges: GraphEdge[];
};

type NodePosition = { x: number; y: number };
type GraphLayout = { width: number; height: number; positions: Map<string, NodePosition> };

const norm = (value: string) => value.trim().toLowerCase().replace(/\.$/, '');
const normaliseMac = (value: string) => value.toLowerCase().replace(/[^a-f0-9]/g, '');
const statusText = (value: string) => value ? value[0].toUpperCase() + value.slice(1).toLowerCase() : 'Unknown';
const statusTone = (value: string): 'success' | 'warning' | 'error' | 'info' | 'secondary' => {
  const status = value.toLowerCase();
  return status === 'online' ? 'success'
    : status === 'offline' ? 'error'
      : status === 'warning' ? 'warning'
        : status === 'maintenance' ? 'info'
          : 'secondary';
};
const statusDot = (value: string) => {
  const status = value.toLowerCase();
  return status === 'online' ? 'bg-success'
    : status === 'offline' ? 'bg-error'
      : status === 'warning' ? 'bg-warning'
        : status === 'maintenance' ? 'bg-info'
          : 'bg-muted-foreground/50';
};
const dateLabel = (value?: string | null) => {
  if (!value) return 'Not recorded';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
};

function iconForNode(node: GraphNode) {
  if (node.kind === 'camera') return <IconVideo className="size-5" />;
  if (node.kind === 'external') return <IconCircleDot className="size-5" />;
  switch (node.deviceType) {
    case 'router': return <IconNetwork className="size-5" />;
    case 'switch': return <IconNetwork className="size-5" />;
    case 'access_point': return <IconWifi className="size-5" />;
    case 'nvr':
    case 'server': return <IconServerBolt className="size-5" />;
    case 'camera': return <IconVideo className="size-5" />;
    default: return <IconDeviceDesktop className="size-5" />;
  }
}

function edgePriority(relation: Relation): number {
  return relation === 'discovered' ? 5 : relation === 'manual' ? 4 : relation === 'observed' ? 3 : relation === 'inferred' ? 2 : 1;
}

function buildBranchGraph(branch: TopologyBranch): BranchGraph {
  const nodes: GraphNode[] = branch.devices.map((device) => ({
    id: device.id,
    kind: 'device',
    name: device.name,
    deviceType: device.deviceType,
    status: device.status,
    ip: device.managementIp,
    mac: device.macAddress,
    vendor: device.vendor,
    model: device.model,
    branchId: branch.id,
    branchName: branch.name,
    device,
  }));

  const cameraNodes: GraphNode[] = branch.cameras.map((camera) => ({
    id: 'camera:' + camera.id,
    kind: 'camera',
    name: camera.name || 'Camera ' + camera.channelId,
    deviceType: 'camera',
    status: camera.state,
    ip: camera.ip,
    mac: '',
    vendor: '',
    model: 'NVR channel ' + camera.channelId,
    branchId: branch.id,
    branchName: branch.name,
    camera,
  }));
  nodes.push(...cameraNodes);

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const deviceById = new Map(branch.devices.map((device) => [device.id, device]));
  const externalNode = (key: string, label: string, ip: string, mac = ''): GraphNode => {
    const id = 'external:' + branch.id + ':' + encodeURIComponent(key || label);
    const existing = nodeById.get(id);
    if (existing) return existing;
    const node: GraphNode = {
      id,
      kind: 'external',
      name: label || ip || 'Unregistered neighbour',
      deviceType: 'unregistered',
      status: 'unknown',
      ip,
      mac,
      vendor: '',
      model: 'Not in inventory',
      branchId: branch.id,
      branchName: branch.name,
    };
    nodes.push(node);
    nodeById.set(id, node);
    return node;
  };

  const findDevice = (address: string, name: string): TopologyDevice | undefined => {
    const addressValue = norm(address);
    if (addressValue) {
      const byIp = branch.devices.find((device) => norm(device.managementIp) === addressValue);
      if (byIp) return byIp;
    }
    const nameValue = norm(name);
    if (!nameValue) return undefined;
    const shortName = nameValue.split('.')[0];
    return branch.devices.find((device) => {
      const aliases = [device.name, device.hostname].map(norm).filter(Boolean);
      return aliases.some((alias) => alias === nameValue || alias === shortName || alias.split('.')[0] === shortName);
    });
  };

  const edgeMap = new Map<string, GraphEdge>();
  const addEdge = (edge: GraphEdge) => {
    const a = edge.sourceId + '|' + edge.sourcePort;
    const b = edge.targetId + '|' + edge.targetPort;
    const key = [a, b].sort().join('::');
    const existing = edgeMap.get(key);
    if (!existing) {
      edgeMap.set(key, edge);
      return;
    }
    if (edgePriority(edge.relation) > edgePriority(existing.relation)) {
      existing.relation = edge.relation;
      existing.medium = edge.medium;
      existing.status = edge.status !== 'unknown' ? edge.status : existing.status;
    }
    existing.evidence = [...new Set((existing.evidence + ' · ' + edge.evidence).split(' · ').filter(Boolean))].join(' · ');
    existing.vlanId = existing.vlanId ?? edge.vlanId;
    existing.lastSeenAt = existing.lastSeenAt || edge.lastSeenAt;
    existing.manualLinkId = existing.manualLinkId ?? edge.manualLinkId;
    existing.notes = existing.notes || edge.notes;
  };

  // Operator-confirmed links are loaded separately from device observations.
  for (const link of branch.manualLinks) {
    addEdge({
      id: 'manual:' + link.id,
      sourceId: link.sourceDeviceId,
      targetId: link.targetDeviceId,
      sourcePort: link.sourceInterface,
      targetPort: link.targetInterface,
      relation: 'manual',
      medium: link.medium,
      status: 'unknown',
      vlanId: null,
      evidence: 'Operator recorded',
      lastSeenAt: link.updatedAt,
      manualLinkId: link.id,
      notes: link.notes,
    });
  }

  // Parent-child inventory relationships are logical, not physical cables.
  for (const device of branch.devices) {
    if (!device.parentDeviceId || !deviceById.has(device.parentDeviceId)) continue;
    addEdge({
      id: 'parent:' + device.parentDeviceId + ':' + device.id,
      sourceId: device.parentDeviceId,
      targetId: device.id,
      sourcePort: '',
      targetPort: '',
      relation: 'logical',
      medium: 'logical',
      status: 'unknown',
      vlanId: device.managementVlan,
      evidence: 'Inventory parent relationship',
      lastSeenAt: device.updatedAt,
    });
  }

  const interfaceByDeviceAndName = new Map<string, TopologyInterface>();
  for (const intf of branch.interfaces) {
    interfaceByDeviceAndName.set(intf.deviceId + '|' + intf.interfaceName, intf);
    if (!intf.neighborName && !intf.neighborAddress) continue;
    const source = deviceById.get(intf.deviceId);
    if (!source) continue;
    const target = findDevice(intf.neighborAddress, intf.neighborName);
    const targetNode = target
      ? nodeById.get(target.id)!
      : externalNode(
          intf.neighborAddress || intf.neighborName,
          intf.neighborName || intf.neighborAddress || 'Unregistered neighbour',
          intf.neighborAddress,
        );
    addEdge({
      id: 'neighbor:' + source.id + ':' + intf.interfaceName + ':' + targetNode.id,
      sourceId: source.id,
      targetId: targetNode.id,
      sourcePort: intf.interfaceName,
      targetPort: intf.neighborPort,
      relation: 'discovered',
      medium: 'ethernet',
      status: intf.operStatus,
      vlanId: intf.vlanId,
      evidence: intf.neighborProtocol || 'Switch neighbour table',
      lastSeenAt: intf.updatedAt,
    });
  }

  // A learned MAC on a switch port is a useful association, but not a promise
  // that the endpoint is directly cabled there (phones, bridges and trunks exist).
  for (const entry of branch.macEntries) {
    if (entry.source !== 'device') continue;
    const mac = normaliseMac(entry.mac);
    if (!mac) continue;
    const endpoint = branch.devices.find((device) => normaliseMac(device.macAddress) === mac);
    if (!endpoint || endpoint.id === entry.deviceId) continue;
    const intf = interfaceByDeviceAndName.get(entry.deviceId + '|' + entry.interfaceName);
    addEdge({
      id: 'mac:' + entry.deviceId + ':' + entry.interfaceName + ':' + endpoint.id,
      sourceId: entry.deviceId,
      targetId: endpoint.id,
      sourcePort: entry.interfaceName,
      targetPort: '',
      relation: 'observed',
      medium: 'ethernet',
      status: intf?.operStatus ?? 'unknown',
      vlanId: entry.vlanId,
      evidence: 'Switch MAC table',
      lastSeenAt: entry.capturedAt,
    });
  }

  // IP bindings enrich known devices/cameras and can also surface an unregistered
  // endpoint. A name-only port match is explicitly weaker evidence.
  for (const address of branch.addresses) {
    if (!address.ip) continue;
    const matchingDevice = branch.devices.find((device) => norm(device.managementIp) === norm(address.ip));
    const matchingCamera = branch.cameras.find((camera) => norm(camera.ip) === norm(address.ip));
    let targetNode: GraphNode;
    if (matchingDevice) {
      targetNode = nodeById.get(matchingDevice.id)!;
    } else if (matchingCamera) {
      targetNode = nodeById.get('camera:' + matchingCamera.id)!;
    } else {
      targetNode = externalNode(address.ip, address.label || address.ip, address.ip, address.mac);
    }
    if (targetNode.id === address.deviceId) continue;
    const intf = interfaceByDeviceAndName.get(address.deviceId + '|' + address.interfaceName);
    const hasMacEntry = branch.macEntries.some((entry) =>
      entry.deviceId === address.deviceId &&
      entry.interfaceName === address.interfaceName &&
      normaliseMac(entry.mac) === normaliseMac(address.mac),
    );
    const relation: Relation = address.source === 'name' || !hasMacEntry ? 'inferred' : 'observed';
    addEdge({
      id: 'address:' + address.deviceId + ':' + address.interfaceName + ':' + targetNode.id,
      sourceId: address.deviceId,
      targetId: targetNode.id,
      sourcePort: address.interfaceName,
      targetPort: '',
      relation,
      medium: 'ethernet',
      status: intf?.operStatus ?? 'unknown',
      vlanId: address.vlanId ?? intf?.vlanId ?? null,
      evidence: 'IP binding · ' + (address.source || address.method),
      lastSeenAt: address.lastSeenAt,
    });
  }

  // The recorder-to-channel edge is logical. A separate switch observation is
  // responsible for showing where the camera's network cable is connected.
  for (const camera of branch.cameras) {
    const cameraNodeId = 'camera:' + camera.id;
    if (!deviceById.has(camera.nvrDeviceId) || !nodeById.has(cameraNodeId)) continue;
    addEdge({
      id: 'nvr-camera:' + camera.nvrDeviceId + ':' + camera.id,
      sourceId: camera.nvrDeviceId,
      targetId: cameraNodeId,
      sourcePort: '',
      targetPort: 'Channel ' + camera.channelId,
      relation: 'logical',
      medium: 'logical',
      status: camera.state,
      vlanId: null,
      evidence: 'NVR channel inventory',
      lastSeenAt: camera.lastCheckedAt || camera.firstSeenAt,
    });
  }

  return { branch, nodes, edges: [...edgeMap.values()] };
}

function layoutGraph(nodes: GraphNode[], edges: GraphEdge[]): GraphLayout {
  const networkNodes = nodes.filter((node) => node.deviceType === 'router' || node.deviceType === 'switch');
  const networkIds = new Set(networkNodes.map((node) => node.id));
  const adjacency = new Map<string, Set<string>>();
  for (const node of networkNodes) adjacency.set(node.id, new Set());
  for (const edge of edges) {
    if (!networkIds.has(edge.sourceId) || !networkIds.has(edge.targetId)) continue;
    if (edge.relation === 'logical' || edge.relation === 'inferred') continue;
    adjacency.get(edge.sourceId)?.add(edge.targetId);
    adjacency.get(edge.targetId)?.add(edge.sourceId);
  }

  const levels = new Map<string, number>();
  const roots = networkNodes.filter((node) => node.deviceType === 'router');
  if (roots.length === 0 && networkNodes.length > 0) {
    const root = [...networkNodes].sort((a, b) =>
      (adjacency.get(b.id)?.size ?? 0) - (adjacency.get(a.id)?.size ?? 0) || a.name.localeCompare(b.name),
    )[0];
    roots.push(root);
  }

  const visit = (root: GraphNode, startLevel: number) => {
    if (levels.has(root.id)) return;
    levels.set(root.id, startLevel);
    const queue = [root.id];
    while (queue.length) {
      const current = queue.shift()!;
      const currentLevel = levels.get(current) ?? startLevel;
      for (const next of adjacency.get(current) ?? []) {
        if (levels.has(next)) continue;
        levels.set(next, currentLevel + 1);
        queue.push(next);
      }
    }
  };
  roots.forEach((root) => visit(root, 0));
  let deepest = Math.max(0, ...levels.values());
  for (const node of networkNodes) {
    if (levels.has(node.id)) continue;
    deepest += 1;
    visit(node, deepest);
    deepest = Math.max(deepest, ...levels.values());
  }

  const rowOf = new Map<string, number>();
  for (const node of networkNodes) rowOf.set(node.id, levels.get(node.id) ?? 0);
  for (const node of nodes.filter((item) => !networkIds.has(item.id))) {
    const connectedNetwork = edges
      .filter((edge) => edge.sourceId === node.id || edge.targetId === node.id)
      .map((edge) => edge.sourceId === node.id ? edge.targetId : edge.sourceId)
      .filter((id) => networkIds.has(id));
    const networkParentLevel = connectedNetwork.length
      ? Math.min(...connectedNetwork.map((id) => levels.get(id) ?? deepest))
      : deepest;
    if (node.kind === 'camera') {
      const nvrEdge = edges.find((edge) => edge.targetId === node.id && edge.relation === 'logical');
      const nvr = nvrEdge ? nodes.find((item) => item.id === nvrEdge.sourceId) : undefined;
      const isOnSwitch = connectedNetwork.length > 0;
      rowOf.set(node.id, isOnSwitch ? networkParentLevel + 1 : nvr ? deepest + 2 : deepest + 1);
    } else {
      rowOf.set(node.id, networkParentLevel + 1);
    }
  }

  const rows = new Map<number, GraphNode[]>();
  for (const node of nodes) {
    const row = rowOf.get(node.id) ?? 0;
    rows.set(row, [...(rows.get(row) ?? []), node]);
  }
  for (const row of rows.values()) {
    row.sort((a, b) => {
      const typeOrder = (type: string) => type === 'router' ? 0 : type === 'switch' ? 1 : type === 'access_point' ? 2 : type === 'nvr' ? 3 : type === 'camera' ? 5 : 4;
      return typeOrder(a.deviceType) - typeOrder(b.deviceType) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
  }

  const positions = new Map<string, NodePosition>();
  const maxColumnsPerRow = 4;
  let visualRow = 0;
  let maxColumns = 1;
  for (const [, entries] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
    const rowChunks = Math.ceil(entries.length / maxColumnsPerRow);
    maxColumns = Math.max(maxColumns, Math.min(entries.length, maxColumnsPerRow));
    entries.forEach((node, index) => {
      const column = index % maxColumnsPerRow;
      const wrappedRow = Math.floor(index / maxColumnsPerRow);
      positions.set(node.id, {
        x: 34 + column * 208,
        y: 34 + (visualRow + wrappedRow) * 132,
      });
    });
    // Preserve a small visual gap between network layers after wrapping a dense row.
    visualRow += rowChunks + 0.45;
  }
  return {
    width: Math.max(680, maxColumns * 208 + 68),
    height: Math.max(260, Math.ceil(visualRow * 132) + 20),
    positions,
  };
}

function edgeColour(edge: GraphEdge, mode: ViewMode, selected: boolean): string {
  if (selected) return 'var(--primary)';
  if (mode === 'health') {
    return edge.status.toLowerCase() === 'down' || edge.status.toLowerCase() === 'offline'
      ? 'var(--error)'
      : edge.status.toLowerCase() === 'up' || edge.status.toLowerCase() === 'online'
        ? 'var(--success)'
        : 'var(--muted-foreground)';
  }
  if (mode === 'vlan' && edge.vlanId !== null) {
    const palette = ['--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5'];
    return `var(${palette[Math.abs(edge.vlanId) % palette.length]})`;
  }
  return edge.relation === 'discovered' ? 'var(--primary)'
    : edge.relation === 'manual' ? 'var(--info)'
      : edge.relation === 'observed' ? 'var(--success)'
        : edge.relation === 'inferred' ? 'var(--warning)'
          : 'var(--muted-foreground)';
}

function EdgeLegend() {
  const items: { relation: Relation; label: string; className: string; detail: string }[] = [
    { relation: 'discovered', label: 'CDP / LLDP', className: 'border-primary', detail: 'Neighbour information read from Cisco switch discovery tables.' },
    { relation: 'manual', label: 'Manual', className: 'border-info border-dashed', detail: 'A connection explicitly recorded by an operator.' },
    { relation: 'observed', label: 'Observed', className: 'border-success border-dotted', detail: 'A MAC or address association seen in switch data.' },
    { relation: 'inferred', label: 'Inferred', className: 'border-warning border-dashed', detail: 'A weaker address or name association, not a confirmed cable.' },
    { relation: 'logical', label: 'Logical', className: 'border-muted-foreground border-dashed', detail: 'Inventory or NVR channel relationship; not a physical link.' },
  ];
  return (
    <details className="border-t border-border/70">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[10px] font-semibold text-muted-foreground transition-colors hover:text-foreground">
        <IconInfoCircle className="size-3.5 text-info" />
        Connection evidence
        <span className="font-normal">· 5 relationship types</span>
        <span className="ml-auto text-[9px] font-normal">Show legend</span>
      </summary>
      <div className="grid grid-cols-1 gap-2 border-t border-border/60 bg-secondary/15 px-3 py-2 sm:grid-cols-2 xl:grid-cols-3">
        {items.map((item) => (
          <div key={item.relation} className="flex min-w-0 items-start gap-2">
            <span className={cn('mt-1.5 w-6 shrink-0 border-t-2', item.className)} />
            <div className="min-w-0">
              <p className="text-[9px] font-semibold">{item.label}</p>
              <p className="text-[9px] leading-relaxed text-muted-foreground">{item.detail}</p>
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

function TopologyBoard({
  graph,
  mode,
  zoom,
  selected,
  onSelectNode,
  onSelectEdge,
}: {
  graph: BranchGraph;
  mode: ViewMode;
  zoom: number;
  selected: Selection;
  onSelectNode: (branchId: string, nodeId: string) => void;
  onSelectEdge: (branchId: string, edgeId: string) => void;
}) {
  const layout = useMemo(() => layoutGraph(graph.nodes, graph.edges), [graph.nodes, graph.edges]);
  const discovered = graph.edges.filter((edge) => edge.relation === 'discovered').length;
  const manual = graph.edges.filter((edge) => edge.manualLinkId).length;
  const attention = graph.nodes.filter((node) => ['offline', 'warning'].includes(node.status.toLowerCase())).length;

  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader className="gap-2 border-b border-border/70 bg-gradient-to-r from-secondary/35 via-card to-card px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
              <IconNetwork className="size-[17px]" />
            </span>
            <div className="min-w-0">
              <CardTitle className="truncate text-sm">{graph.branch.name}</CardTitle>
              <CardDescription className="mt-0.5 truncate text-[9px]">
                {graph.branch.warehouseId || 'No warehouse ID'} · {graph.nodes.length} devices and endpoints
              </CardDescription>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[9px]">
            <span className="rounded-full border border-border/80 bg-background/50 px-2 py-1 text-muted-foreground">{graph.edges.length} links</span>
            <span className="rounded-full border border-primary/25 bg-primary/5 px-2 py-1 text-primary">{discovered} discovered</span>
            {manual > 0 && <span className="rounded-full border border-info/25 bg-info/5 px-2 py-1 text-info">{manual} manual</span>}
            {attention > 0 && <span className="rounded-full border border-warning/30 bg-warning/5 px-2 py-1 text-warning">{attention} attention</span>}
          </div>
        </div>
      </CardHeader>
      {graph.nodes.length === 0 ? (
        <CardContent className="py-12 text-center text-xs text-muted-foreground">No devices match the current filters in this branch.</CardContent>
      ) : (
        <>
          <CardContent className="p-0">
            <div className="relative h-[clamp(280px,52vh,560px)] overflow-auto bg-[radial-gradient(circle_at_1px_1px,color-mix(in_srgb,var(--border)_65%,transparent)_1px,transparent_0)] [background-size:20px_20px]">
              <div className="relative" style={{ width: layout.width * zoom, height: layout.height * zoom }}>
                <div className="absolute left-0 top-0 origin-top-left" style={{ width: layout.width, height: layout.height, transform: `scale(${zoom})` }}>
                  <svg
                    aria-label={graph.branch.name + ' network connections'}
                    className="absolute inset-0"
                    width={layout.width}
                    height={layout.height}
                    viewBox={`0 0 ${layout.width} ${layout.height}`}
                  >
                    <defs>
                      <pattern id={`topology-grid-${graph.branch.id}`} width="20" height="20" patternUnits="userSpaceOnUse">
                        <circle cx="1" cy="1" r="0.8" fill="var(--border)" opacity="0.35" />
                      </pattern>
                    </defs>
                    <rect width="100%" height="100%" fill={`url(#topology-grid-${graph.branch.id})`} pointerEvents="none" />
                    {graph.edges.map((edge) => {
                      const source = layout.positions.get(edge.sourceId);
                      const target = layout.positions.get(edge.targetId);
                      if (!source || !target) return null;
                      const sameRow = Math.abs(source.y - target.y) < 20;
                      let x1 = source.x + 88;
                      let y1 = source.y + 78;
                      let x2 = target.x + 88;
                      let y2 = target.y;
                      if (sameRow) {
                        const sourceBefore = source.x < target.x;
                        x1 = source.x + (sourceBefore ? 176 : 0);
                        y1 = source.y + 39;
                        x2 = target.x + (sourceBefore ? 0 : 176);
                        y2 = target.y + 39;
                      } else if (source.y > target.y) {
                        y1 = source.y;
                        y2 = target.y + 78;
                      }
                      const midY = (y1 + y2) / 2;
                      const midX = (x1 + x2) / 2;
                      const path = sameRow
                        ? `M ${x1} ${y1} C ${midX} ${y1 - 32}, ${midX} ${y2 - 32}, ${x2} ${y2}`
                        : `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
                      const active = selected?.kind === 'edge' && selected.branchId === graph.branch.id && selected.id === edge.id;
                      const dash = edge.relation === 'inferred' ? '2 7' : edge.relation === 'manual' || edge.relation === 'logical' ? '8 6' : edge.relation === 'observed' ? '3 5' : undefined;
                      return (
                        <g key={edge.id}>
                          <path
                            d={path}
                            fill="none"
                            stroke="var(--background)"
                            strokeWidth={active ? 11 : 8}
                            strokeLinecap="round"
                            pointerEvents="stroke"
                            cursor="pointer"
                            onClick={(event) => { event.stopPropagation(); onSelectEdge(graph.branch.id, edge.id); }}
                            opacity="0.9"
                          />
                          <path
                            d={path}
                            fill="none"
                            stroke={edgeColour(edge, mode, Boolean(active))}
                            strokeWidth={active ? 3.5 : 2}
                            strokeDasharray={dash}
                            strokeLinecap="round"
                            pointerEvents="none"
                            opacity={active ? 1 : 0.78}
                          />
                          {edge.sourcePort && (
                            <text
                              x={midX}
                              y={sameRow ? midY - 23 : midY - 4}
                              fill="var(--muted-foreground)"
                              fontSize="8.5"
                              textAnchor="middle"
                            >
                              {edge.sourcePort}{edge.targetPort ? ' ↔ ' + edge.targetPort : ''}
                            </text>
                          )}
                        </g>
                      );
                    })}
                  </svg>

                  {graph.nodes.map((node) => {
                    const position = layout.positions.get(node.id);
                    if (!position) return null;
                    const active = selected?.kind === 'node' && selected.branchId === graph.branch.id && selected.id === node.id;
                    const external = node.kind === 'external';
                    return (
                      <button
                        type="button"
                        key={node.id}
                        onClick={() => onSelectNode(graph.branch.id, node.id)}
                        aria-pressed={Boolean(active)}
                        aria-label={node.name + ', ' + statusText(node.status) + ', ' + (node.ip || 'IP not recorded')}
                        title={node.name}
                        className={cn(
                          'absolute z-10 flex min-h-[78px] w-[176px] flex-col justify-between rounded-xl border bg-card/95 p-2.5 text-left shadow-[0_3px_10px_rgba(0,0,0,0.10)] backdrop-blur transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_8px_22px_rgba(0,0,0,0.16)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
                          active
                            ? 'border-primary/60 ring-2 ring-primary/25 shadow-[0_8px_24px_color-mix(in_srgb,var(--primary)_18%,transparent)]'
                            : external ? 'border-dashed border-warning/60 hover:border-warning' : 'border-border/85 hover:border-primary/45',
                        )}
                        style={{ left: position.x, top: position.y }}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className={cn(
                            'grid size-8 shrink-0 place-items-center rounded-lg',
                            node.kind === 'camera' ? 'bg-info/10 text-info'
                              : external ? 'bg-warning/10 text-warning'
                                : 'bg-primary/10 text-primary',
                          )}>
                            {iconForNode(node)}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[10px] font-bold leading-tight" title={node.name}>{node.name}</p>
                            <p className="mt-0.5 truncate text-[9px] text-muted-foreground">
                              {node.kind === 'camera' ? 'Camera channel'
                                : external ? 'Unregistered neighbour'
                                  : deviceTypeLabel(node.deviceType)}
                            </p>
                          </div>
                          <span className={cn('size-2 shrink-0 rounded-full ring-2 ring-card', statusDot(node.status))} title={statusText(node.status)} />
                        </div>
                        <div className="mt-2 flex min-w-0 items-center justify-between gap-2 border-t border-border/60 pt-1.5">
                          <code className="min-w-0 truncate text-[9px] text-muted-foreground">{node.ip || node.model || 'No IP'}</code>
                          <span className={cn('shrink-0 text-[8px] font-semibold', external ? 'text-warning' : node.status.toLowerCase() === 'online' ? 'text-success' : node.status.toLowerCase() === 'offline' ? 'text-error' : 'text-muted-foreground')}>
                            {external ? 'External' : statusText(node.status)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </CardContent>
          <EdgeLegend />
          {graph.edges.length === 0 && (
            <div className="mx-3 mb-3 flex items-start gap-2 rounded-lg border border-info/25 bg-info/5 px-3 py-2 text-[9px] text-muted-foreground">
              <IconInfoCircle className="mt-0.5 size-3.5 shrink-0 text-info" />
              No confirmed physical links are available. Switch to VLAN or Health to inspect MAC/IP observations and inferred associations, or add an operator-confirmed connection. This map never scans the network.
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function SelectionInspector({
  selection,
  graph,
  onOpenDevice,
  onOpenBranch,
  onDeleteLink,
  onClose,
}: {
  selection: Selection;
  graph: BranchGraph | undefined;
  onOpenDevice: (node: GraphNode) => void;
  onOpenBranch: (branchId: string) => void;
  onDeleteLink: (linkId: string) => void;
  onClose: () => void;
}) {
  if (!selection || !graph) return null;

  const node = selection.kind === 'node' ? graph.nodes.find((item) => item.id === selection.id) : undefined;
  const edge = selection.kind === 'edge' ? graph.edges.find((item) => item.id === selection.id) : undefined;
  const nodeById = new Map(graph.nodes.map((item) => [item.id, item]));

  if (node) {
    const connected = graph.edges.filter((item) => item.sourceId === node.id || item.targetId === node.id);
    const device = node.device;
    return (
      <Card className="h-fit min-w-0 overflow-hidden xl:sticky xl:top-4">
        <CardHeader className="border-b border-border/70 px-3 py-3">
          <div className="flex min-w-0 items-start gap-2">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">{iconForNode(node)}</span>
            <div className="min-w-0 flex-1">
              <CardTitle className="truncate text-sm">{node.name}</CardTitle>
              <CardDescription className="mt-0.5">{node.kind === 'camera' ? 'Camera channel' : node.kind === 'external' ? 'Unregistered neighbour' : deviceTypeLabel(node.deviceType)}</CardDescription>
            </div>
            <Badge variant={statusTone(node.status)}>{statusText(node.status)}</Badge>
            <Button size="iconSm" variant="ghost" className="size-7 shrink-0" onClick={onClose} aria-label="Close inspector"><IconX className="size-4" /></Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 p-3">
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-lg border border-border/70 bg-secondary/25 p-2">
              <p className="text-[9px] text-muted-foreground">Management IP</p>
              <p className="mt-1 break-all font-mono text-[10px] font-semibold">{node.ip || '—'}</p>
            </div>
            <div className="rounded-lg border border-border/70 bg-secondary/25 p-2">
              <p className="text-[9px] text-muted-foreground">MAC address</p>
              <p className="mt-1 break-all font-mono text-[10px] font-semibold">{node.mac || '—'}</p>
            </div>
          </div>
          {device && (
            <div className="space-y-2 rounded-lg border border-border/70 p-2.5 text-[10px]">
              <p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Inventory details</p>
              <div className="flex justify-between gap-3"><span className="text-muted-foreground">Vendor / model</span><span className="text-right font-medium">{[device.vendor, device.model].filter(Boolean).join(' · ') || '—'}</span></div>
              <div className="flex justify-between gap-3"><span className="text-muted-foreground">Location</span><span className="text-right font-medium">{device.location || '—'}</span></div>
              <div className="flex justify-between gap-3"><span className="text-muted-foreground">Management VLAN</span><span className="font-medium">{device.managementVlan ?? '—'}</span></div>
              <div className="flex justify-between gap-3"><span className="text-muted-foreground">Last checked</span><span className="text-right font-medium">{dateLabel(device.lastCheckedAt)}</span></div>
              <div className="flex justify-between gap-3"><span className="text-muted-foreground">ICMP latency</span><span className="font-medium">{device.latencyMs === null ? '—' : device.latencyMs + ' ms'}</span></div>
              {device.monitorDetail && <p className="border-t border-border/70 pt-2 text-muted-foreground">{device.monitorDetail}</p>}
            </div>
          )}
          {node.camera && (
            <div className="space-y-2 rounded-lg border border-border/70 p-2.5 text-[10px]">
              <p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">Camera channel</p>
              <div className="flex justify-between gap-3"><span className="text-muted-foreground">NVR channel</span><span className="font-medium">{node.camera.channelId}</span></div>
              <div className="flex justify-between gap-3"><span className="text-muted-foreground">Management port</span><span className="font-medium">{node.camera.managementPort || '—'}</span></div>
              <div className="flex justify-between gap-3"><span className="text-muted-foreground">Last checked</span><span className="text-right font-medium">{dateLabel(node.camera.lastCheckedAt)}</span></div>
            </div>
          )}
          <div className="border-t border-border/70 pt-3">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-[10px] font-semibold">Connected relationships</p>
              <Badge variant="secondary">{connected.length}</Badge>
            </div>
            {connected.length ? (
              <div className="max-h-52 space-y-1.5 overflow-y-auto">
                {connected.map((item) => {
                  const peerId = item.sourceId === node.id ? item.targetId : item.sourceId;
                  const peer = nodeById.get(peerId);
                  return (
                    <div key={item.id} className="flex items-center gap-2 rounded-lg border border-border/70 px-2 py-1.5">
                      <span className={cn('size-1.5 shrink-0 rounded-full', item.status === 'up' ? 'bg-success' : item.status === 'down' ? 'bg-error' : 'bg-muted-foreground/50')} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[10px] font-semibold">{peer?.name || 'Unknown peer'}</p>
                        <p className="truncate text-[9px] text-muted-foreground">{item.sourcePort || item.targetPort || item.relation} {item.vlanId ? '· VLAN ' + item.vlanId : ''}</p>
                      </div>
                      <span className="text-[8px] text-muted-foreground">{item.relation}</span>
                    </div>
                  );
                })}
              </div>
            ) : <p className="text-[10px] text-muted-foreground">No connection records are associated with this node.</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {device && <Button size="sm" className="flex-1" onClick={() => onOpenBranch(graph.branch.id)}>Open branch</Button>}
            {device?.deviceType === 'switch' && <Button size="sm" variant="outline" className="flex-1" onClick={() => onOpenDevice(node)}>Switch details</Button>}
            {device && ['router', 'access_point'].includes(device.deviceType) && <Button size="sm" variant="outline" className="flex-1" onClick={() => onOpenDevice(node)}>Open in Winbox</Button>}
            {node.kind === 'camera' && <Button size="sm" variant="outline" className="flex-1" onClick={() => onOpenDevice(node)}>Camera inventory</Button>}
          </div>
        </CardContent>
      </Card>
    );
  }

  if (edge) {
    const source = nodeById.get(edge.sourceId);
    const target = nodeById.get(edge.targetId);
    return (
      <Card className="h-fit min-w-0 overflow-hidden xl:sticky xl:top-4">
        <CardHeader className="border-b border-border/70 px-3 py-3">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <CardTitle className="text-sm">Connection details</CardTitle>
              <CardDescription className="mt-0.5">{edge.relation === 'discovered' ? 'CDP / LLDP discovered' : edge.relation === 'manual' ? 'Operator recorded' : edge.relation === 'logical' ? 'Logical inventory relationship' : edge.relation === 'observed' ? 'Observed association' : 'Inferred association'}</CardDescription>
            </div>
            <Button size="iconSm" variant="ghost" className="size-7 shrink-0" onClick={onClose} aria-label="Close inspector"><IconX className="size-4" /></Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 p-3">
          <div className="rounded-lg border border-border/70 bg-secondary/25 p-3">
            <p className="text-[10px] font-semibold">{source?.name || 'Unknown device'}</p>
            <p className="mt-1 font-mono text-[9px] text-muted-foreground">{edge.sourcePort || 'Port not specified'}</p>
            <div className="my-2 border-t border-dashed border-border" />
            <p className="text-[10px] font-semibold">{target?.name || 'Unknown device'}</p>
            <p className="mt-1 font-mono text-[9px] text-muted-foreground">{edge.targetPort || 'Port not specified'}</p>
          </div>
          <div className="space-y-2 text-[10px]">
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">Evidence</span><span className="text-right font-medium">{edge.evidence}</span></div>
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">Medium</span><span className="font-medium">{edge.medium}</span></div>
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">Link state</span><Badge variant={edge.status === 'up' ? 'success' : edge.status === 'down' ? 'error' : 'secondary'}>{statusText(edge.status)}</Badge></div>
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">VLAN</span><span className="font-medium">{edge.vlanId ?? '—'}</span></div>
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">Last observation</span><span className="text-right font-medium">{dateLabel(edge.lastSeenAt)}</span></div>
            {edge.notes && <div className="rounded-md border border-border/70 p-2 text-muted-foreground">{edge.notes}</div>}
          </div>
          {edge.manualLinkId && (
            <Button size="sm" variant="destructive" className="w-full" onClick={() => onDeleteLink(edge.manualLinkId!)}>
              <IconTrash className="size-3.5" /> Remove manual connection
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  return null;
}

export function TopologyView() {
  const { navigate, notify } = useConsole();
  const [data, setData] = useState<TopologyMap | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [connectionFilter, setConnectionFilter] = useState('all');
  const [mode, setMode] = useState<ViewMode>('physical');
  const [vlanFilter, setVlanFilter] = useState('all');
  const [zoom, setZoom] = useState(1);
  const [selection, setSelection] = useState<Selection>(null);

  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkBranchId, setLinkBranchId] = useState('');
  const [sourceDeviceId, setSourceDeviceId] = useState('');
  const [targetDeviceId, setTargetDeviceId] = useState('');
  const [sourceInterface, setSourceInterface] = useState('');
  const [targetInterface, setTargetInterface] = useState('');
  const [linkKind, setLinkKind] = useState<'physical' | 'logical'>('physical');
  const [medium, setMedium] = useState<'ethernet' | 'fiber' | 'wireless' | 'logical' | 'unknown'>('ethernet');
  const [notes, setNotes] = useState('');
  const [linkError, setLinkError] = useState('');
  const [savingLink, setSavingLink] = useState(false);

  const load = useCallback(async (background = false) => {
    if (background) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const result = await api.topology.get();
      setData(result);
      setSelection((current) => {
        if (!current) return current;
        const branch = result.branches.find((item) => item.id === current.branchId);
        if (!branch) return null;
        if (current.kind === 'node') {
          const exists = branch.devices.some((item) => item.id === current.id)
            || branch.cameras.some((item) => 'camera:' + item.id === current.id)
            || current.id.startsWith('external:');
          return exists ? current : null;
        }
        const exists = branch.manualLinks.some((item) => 'manual:' + item.id === current.id)
          || current.id.startsWith('neighbor:') || current.id.startsWith('mac:')
          || current.id.startsWith('address:') || current.id.startsWith('nvr-camera:')
          || current.id.startsWith('parent:');
        return exists ? current : null;
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Topology data could not be loaded.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const allGraphs = useMemo(() => (data?.branches ?? []).map(buildBranchGraph), [data]);
  useEffect(() => {
    if (!data?.branches.length) {
      setBranchFilter('');
      setSelection(null);
      return;
    }
    if (!branchFilter || !data.branches.some((branch) => branch.id === branchFilter)) {
      setBranchFilter(data.branches[0].id);
    }
  }, [data, branchFilter]);
  const graphBranches = useMemo(
    () => branchFilter ? allGraphs.filter((item) => item.branch.id === branchFilter) : allGraphs.slice(0, 1),
    [allGraphs, branchFilter],
  );

  const typeOptions = useMemo(() => {
    const types = new Set<string>();
    for (const graph of graphBranches) {
      for (const node of graph.nodes) types.add(node.deviceType);
    }
    return [...types].sort((a, b) => a.localeCompare(b));
  }, [graphBranches]);

  const vlanOptions = useMemo(() => {
    const ids = new Set<number>();
    for (const graph of graphBranches) {
      graph.branch.vlans.forEach((vlan) => ids.add(vlan.vlanId));
      graph.edges.forEach((edge) => { if (edge.vlanId !== null) ids.add(edge.vlanId); });
    }
    return [...ids].sort((a, b) => a - b);
  }, [graphBranches]);

  const filteredGraphs = useMemo(() => graphBranches.map((graph) => {
    const needle = query.trim().toLowerCase();
    const connectedIds = new Set(graph.edges.flatMap((edge) => [edge.sourceId, edge.targetId]));
    const nodes = graph.nodes.filter((node) => {
      if (typeFilter === 'network' && !['router', 'switch', 'access_point'].includes(node.deviceType)) return false;
      if (typeFilter === 'endpoints' && !['client', 'checkout', 'pos', 'server', 'printer', 'scale', 'pda', 'other'].includes(node.deviceType)) return false;
      if (typeFilter === 'camera' && node.kind !== 'camera' && node.deviceType !== 'camera' && node.deviceType !== 'nvr') return false;
      if (typeFilter === 'unregistered' && node.kind !== 'external') return false;
      if (!['all', 'network', 'endpoints', 'camera', 'unregistered'].includes(typeFilter) && node.deviceType !== typeFilter) return false;
      if (statusFilter !== 'all' && node.status.toLowerCase() !== statusFilter) return false;
      if (connectionFilter === 'connected' && !connectedIds.has(node.id)) return false;
      if (connectionFilter === 'unlinked' && connectedIds.has(node.id)) return false;
      if (!needle) return true;
      return [node.name, node.deviceType, node.ip, node.mac, node.vendor, node.model, node.branchName]
        .join(' ').toLowerCase().includes(needle);
    });
    const visibleIds = new Set(nodes.map((node) => node.id));
    const edges = graph.edges.filter((edge) => {
      if (!visibleIds.has(edge.sourceId) || !visibleIds.has(edge.targetId)) return false;
      if (mode === 'physical' && !['discovered', 'manual'].includes(edge.relation)) return false;
      if (mode === 'vlan' && vlanFilter !== 'all' && String(edge.vlanId ?? '') !== vlanFilter) return false;
      return true;
    });
    return { ...graph, nodes, edges };
  }).filter((graph) => graph.nodes.length > 0), [graphBranches, query, typeFilter, statusFilter, connectionFilter, mode, vlanFilter]);

  const totalDevices = graphBranches.reduce((sum, graph) => sum + graph.branch.devices.length + graph.branch.cameras.length, 0);
  const allVisibleEdges = filteredGraphs.flatMap((graph) => graph.edges);
  const discoveredLinks = allVisibleEdges.filter((edge) => edge.relation === 'discovered').length;
  const manualLinks = graphBranches.reduce((sum, graph) => sum + graph.branch.manualLinks.length, 0);
  const attentionNodes = graphBranches.reduce((sum, graph) => sum + graph.nodes.filter((node) => ['offline', 'warning'].includes(node.status.toLowerCase())).length, 0);
  const lastObservation = graphBranches.flatMap((graph) => [
    ...graph.branch.interfaces.map((item) => item.updatedAt),
    ...graph.branch.addresses.map((item) => item.lastSeenAt),
    ...graph.branch.cameras.map((item) => item.lastCheckedAt || ''),
  ]).filter(Boolean).sort().at(-1) || '';

  const selectedGraph = selection ? allGraphs.find((graph) => graph.branch.id === selection.branchId) : undefined;

  const openAddLink = () => {
    const preferred = graphBranches[0]?.branch ?? data?.branches[0];
    if (!preferred) return;
    setLinkBranchId(preferred.id);
    setSourceDeviceId(preferred.devices[0]?.id ?? '');
    setTargetDeviceId(preferred.devices[1]?.id ?? '');
    setSourceInterface('');
    setTargetInterface('');
    setLinkKind('physical');
    setMedium('ethernet');
    setNotes('');
    setLinkError('');
    setLinkDialogOpen(true);
  };

  const linkBranch = data?.branches.find((branch) => branch.id === linkBranchId);
  const linkDevices = linkBranch?.devices ?? [];

  const changeLinkBranch = (nextId: string) => {
    const next = data?.branches.find((branch) => branch.id === nextId);
    setLinkBranchId(nextId);
    setSourceDeviceId(next?.devices[0]?.id ?? '');
    setTargetDeviceId(next?.devices[1]?.id ?? '');
  };

  const saveLink = async () => {
    if (!sourceDeviceId || !targetDeviceId) {
      setLinkError('Select both devices before saving.');
      return;
    }
    if (sourceDeviceId === targetDeviceId) {
      setLinkError('Choose two different devices.');
      return;
    }
    setSavingLink(true);
    setLinkError('');
    try {
      await api.topology.createLink({
        sourceDeviceId,
        targetDeviceId,
        sourceInterface,
        targetInterface,
        linkKind,
        medium,
        notes,
      });
      setLinkDialogOpen(false);
      await load(true);
      notify('Connection saved to the topology. No device configuration was changed.');
    } catch (cause) {
      setLinkError(cause instanceof Error ? cause.message : 'The connection could not be saved.');
    } finally {
      setSavingLink(false);
    }
  };

  const deleteLink = async (id: string) => {
    if (!window.confirm('Remove this manually recorded connection? No device configuration will be changed.')) return;
    try {
      await api.topology.deleteLink(id);
      setSelection(null);
      await load(true);
      notify('Manual connection removed.');
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'The connection could not be removed.');
    }
  };

  const openNode = (node: GraphNode) => {
    if (node.kind === 'camera') {
      navigate({ page: 'Cameras' });
      return;
    }
    if (node.device?.deviceType === 'switch') {
      navigate({ page: 'SwitchDetails', deviceId: node.id });
      return;
    }
    if (node.device && ['router', 'access_point'].includes(node.device.deviceType)) {
      void launchWinboxDevice(node.id);
    }
  };

  if (loading && !data) {
    return (
      <div className="flex flex-col gap-3" role="status" aria-label="Loading network topology">
        <div className="h-16 animate-pulse rounded-xl bg-muted" />
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => <div key={index} className="h-20 animate-pulse rounded-lg bg-muted" />)}
        </div>
        <div className="h-[420px] animate-pulse rounded-xl bg-muted" />
      </div>
    );
  }

  const activeGraph = filteredGraphs[0];
  const activeFilterCount = Number(typeFilter !== 'all') + Number(statusFilter !== 'all') +
    Number(connectionFilter !== 'all') + Number(mode === 'vlan' && vlanFilter !== 'all');

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-bold tracking-tight">Network topology</h1>
            <Badge variant="outline" className="border-primary/30 bg-primary/5 text-primary">Branch view</Badge>
          </div>
          <p className="mt-1 max-w-2xl text-[10px] leading-relaxed text-muted-foreground">
            A focused map of device relationships and the evidence behind each connection.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="topology-branch">Select branch</label>
          <select
            id="topology-branch"
            value={branchFilter}
            onChange={(event) => { setBranchFilter(event.target.value); setSelection(null); }}
            disabled={!data?.branches.length}
            className="h-9 min-w-[170px] max-w-[260px] rounded-lg border border-border bg-card px-3 text-xs font-medium shadow-sm outline-none transition-colors focus:border-primary/50 focus:ring-2 focus:ring-primary/10"
          >
            {(data?.branches ?? []).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
            {!data?.branches.length && <option value="">No branches registered</option>}
          </select>
          <Button size="sm" variant="outline" className="h-9" onClick={() => void load(true)} disabled={refreshing}>
            <IconRefresh className={cn('size-4', refreshing && 'animate-spin')} /> <span className="hidden sm:inline">{refreshing ? 'Refreshing…' : 'Refresh'}</span>
          </Button>
          <Button size="sm" className="h-9" onClick={openAddLink} disabled={!data?.branches.some((branch) => branch.devices.length >= 2)}>
            <IconPlus className="size-4" /> <span className="hidden sm:inline">Add connection</span><span className="sm:hidden">Add</span>
          </Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
          <span>{error}</span>
          <Button size="xs" variant="outline" onClick={() => void load(true)} disabled={refreshing}>Retry</Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border/75 bg-card/70 px-3 py-2.5 shadow-sm">
        <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold">
          <IconNetwork className="size-3.5 text-primary" /> {totalDevices.toLocaleString()} assets
        </span>
        <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold">
          <IconActivity className="size-3.5 text-info" /> {(discoveredLinks + manualLinks).toLocaleString()} confirmed / discovered links
        </span>
        <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold">
          <IconAlertTriangle className="size-3.5 text-warning" /> {attentionNodes.toLocaleString()} need attention
        </span>
        <span className="ml-auto text-[9px] text-muted-foreground">
          Updated {dateLabel(lastObservation || data?.generatedAt)}
        </span>
      </div>

      <Card className="overflow-hidden">
        <CardContent className="space-y-2.5 p-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="relative min-w-[180px] flex-1">
              <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search device, IP, MAC or model…" aria-label="Search topology" className="h-9 rounded-lg pl-8 text-xs" />
            </div>
            <div className="inline-flex shrink-0 rounded-lg border border-border bg-secondary/55 p-1">
              {([
                ['physical', 'Physical'],
                ['vlan', 'VLAN'],
                ['health', 'Health'],
              ] as const).map(([key, label]) => (
                <button
                  type="button"
                  key={key}
                  onClick={() => setMode(key)}
                  aria-pressed={mode === key}
                  className={cn(
                    'rounded-md px-3 py-1.5 text-[10px] font-semibold transition-all duration-200',
                    mode === key
                      ? 'bg-card text-primary shadow-sm ring-1 ring-border/80'
                      : 'text-muted-foreground hover:bg-card/60 hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <Button
              size="sm"
              variant={filtersOpen || activeFilterCount > 0 ? 'secondary' : 'outline'}
              className="h-9 shrink-0 gap-1.5"
              onClick={() => setFiltersOpen((value) => !value)}
              aria-expanded={filtersOpen}
            >
              <IconFilter className="size-3.5" />
              <span>Filters</span>
              {activeFilterCount > 0 && <Badge variant="secondary" className="min-h-0 px-1.5 py-0 text-[8px]">{activeFilterCount}</Badge>}
            </Button>
          </div>

          {filtersOpen && (
            <div className="grid grid-cols-2 gap-2 border-t border-border/70 pt-2.5 sm:grid-cols-3 lg:grid-cols-4">
              <label className="space-y-1 text-[9px] font-semibold text-muted-foreground">
                Device type
                <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)} aria-label="Filter by device type" className="h-8 w-full rounded-md border border-border bg-input px-2 text-[10px] font-normal text-foreground">
                  <option value="all">All device types</option>
                  <option value="network">Network devices</option>
                  <option value="endpoints">Endpoints</option>
                  <option value="camera">Cameras / NVRs</option>
                  <option value="unregistered">Unregistered</option>
                  {typeOptions.filter((type) => !['router', 'switch', 'access_point', 'client', 'checkout', 'pos', 'server', 'printer', 'scale', 'pda', 'other', 'camera', 'nvr'].includes(type)).map((type) => <option key={type} value={type}>{deviceTypeLabel(type)}</option>)}
                </select>
              </label>
              <label className="space-y-1 text-[9px] font-semibold text-muted-foreground">
                Device status
                <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter by device status" className="h-8 w-full rounded-md border border-border bg-input px-2 text-[10px] font-normal text-foreground">
                  <option value="all">All statuses</option>
                  {['online', 'warning', 'offline', 'maintenance', 'unknown'].map((status) => <option key={status} value={status}>{statusText(status)}</option>)}
                </select>
              </label>
              <label className="space-y-1 text-[9px] font-semibold text-muted-foreground">
                Connections
                <select value={connectionFilter} onChange={(event) => setConnectionFilter(event.target.value)} aria-label="Filter by connection" className="h-8 w-full rounded-md border border-border bg-input px-2 text-[10px] font-normal text-foreground">
                  <option value="all">All devices</option>
                  <option value="connected">Connected only</option>
                  <option value="unlinked">Unlinked only</option>
                </select>
              </label>
              {mode === 'vlan' && (
                <label className="space-y-1 text-[9px] font-semibold text-muted-foreground">
                  VLAN
                  <select value={vlanFilter} onChange={(event) => setVlanFilter(event.target.value)} aria-label="Filter by VLAN" className="h-8 w-full rounded-md border border-border bg-input px-2 text-[10px] font-normal text-foreground">
                    <option value="all">All VLANs</option>
                    {vlanOptions.map((vlan) => <option key={vlan} value={String(vlan)}>VLAN {vlan}</option>)}
                  </select>
                </label>
              )}
              <div className="col-span-full flex items-center justify-between gap-2">
                <span className="text-[9px] text-muted-foreground">Filters are applied to this branch only.</span>
                <Button size="xs" variant="ghost" onClick={() => { setTypeFilter('all'); setStatusFilter('all'); setConnectionFilter('all'); setVlanFilter('all'); setQuery(''); }}>
                  Clear filters
                </Button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2 text-[9px] text-muted-foreground">
            <IconInfoCircle className="size-3.5 shrink-0 text-info" />
            <span>Uses saved observations only · no network scan or router configuration commands</span>
            <span className="ml-auto inline-flex items-center gap-1">
              Zoom
              <Button size="iconSm" variant="ghost" className="size-6" aria-label="Zoom out" onClick={() => setZoom((value) => Math.max(0.65, Number((value - 0.1).toFixed(2))))}>−</Button>
              <span className="w-8 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
              <Button size="iconSm" variant="ghost" className="size-6" aria-label="Zoom in" onClick={() => setZoom((value) => Math.min(1.35, Number((value + 0.1).toFixed(2))))}>+</Button>
              <Button size="xs" variant="ghost" className="h-6 px-1.5" onClick={() => setZoom(1)}>Reset</Button>
            </span>
          </div>
        </CardContent>
      </Card>

      <div className={cn('grid min-w-0 gap-3', selection && 'xl:grid-cols-[minmax(0,1fr)_320px]')}>
        <div className="min-w-0">
          {activeGraph ? (
            <TopologyBoard
              graph={activeGraph}
              mode={mode}
              zoom={zoom}
              selected={selection}
              onSelectNode={(branchId, nodeId) => setSelection({ branchId, kind: 'node', id: nodeId })}
              onSelectEdge={(branchId, edgeId) => setSelection({ branchId, kind: 'edge', id: edgeId })}
            />
          ) : (
            <Card>
              <CardContent className="py-14 text-center">
                <IconNetwork className="mx-auto size-8 text-muted-foreground/70" />
                <p className="mt-2 text-sm font-semibold">No topology items match these filters</p>
                <p className="mt-1 text-[10px] text-muted-foreground">Clear the filters or select another branch.</p>
                <Button size="sm" variant="outline" className="mt-3" onClick={() => { setTypeFilter('all'); setStatusFilter('all'); setConnectionFilter('all'); setVlanFilter('all'); setQuery(''); }}>
                  Clear filters
                </Button>
              </CardContent>
            </Card>
          )}
        </div>
        {selection && (
          <SelectionInspector
            selection={selection}
            graph={selectedGraph}
            onOpenDevice={openNode}
            onOpenBranch={(branchId) => navigate({ page: 'Branch', branchId })}
            onDeleteLink={(id) => void deleteLink(id)}
            onClose={() => setSelection(null)}
          />
        )}
      </div>

      <Dialog open={linkDialogOpen} onOpenChange={setLinkDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record a network connection</DialogTitle>
            <DialogDescription>
              Save an operator-confirmed relationship between two devices. This records inventory metadata only; it does not change either device.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block space-y-1 text-[10px] font-medium">
              Branch
              <select value={linkBranchId} onChange={(event) => changeLinkBranch(event.target.value)} className="h-9 w-full rounded-md border border-border bg-input px-3 text-xs">
                {(data?.branches ?? []).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
              </select>
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1 text-[10px] font-medium">
                Device A
                <select value={sourceDeviceId} onChange={(event) => setSourceDeviceId(event.target.value)} className="h-9 w-full rounded-md border border-border bg-input px-2 text-xs">
                  <option value="">Select device</option>
                  {linkDevices.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
                </select>
              </label>
              <label className="block space-y-1 text-[10px] font-medium">
                Device B
                <select value={targetDeviceId} onChange={(event) => setTargetDeviceId(event.target.value)} className="h-9 w-full rounded-md border border-border bg-input px-2 text-xs">
                  <option value="">Select device</option>
                  {linkDevices.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
                </select>
              </label>
              <label className="block space-y-1 text-[10px] font-medium">
                Device A port (optional)
                <Input value={sourceInterface} onChange={(event) => setSourceInterface(event.target.value)} placeholder="e.g. ether2 / Gi1/0/48" />
              </label>
              <label className="block space-y-1 text-[10px] font-medium">
                Device B port (optional)
                <Input value={targetInterface} onChange={(event) => setTargetInterface(event.target.value)} placeholder="e.g. Gi1/0/24" />
              </label>
              <label className="block space-y-1 text-[10px] font-medium">
                Relationship
                <select value={linkKind} onChange={(event) => { const next = event.target.value as 'physical' | 'logical'; setLinkKind(next); setMedium(next === 'logical' ? 'logical' : 'ethernet'); }} className="h-9 w-full rounded-md border border-border bg-input px-3 text-xs">
                  <option value="physical">Physical connection</option>
                  <option value="logical">Logical relationship</option>
                </select>
              </label>
              <label className="block space-y-1 text-[10px] font-medium">
                Medium
                <select value={medium} onChange={(event) => setMedium(event.target.value as typeof medium)} disabled={linkKind === 'logical'} className="h-9 w-full rounded-md border border-border bg-input px-3 text-xs disabled:opacity-50">
                  <option value="ethernet">Ethernet</option>
                  <option value="fiber">Fiber</option>
                  <option value="wireless">Wireless</option>
                  <option value="unknown">Unknown</option>
                  {linkKind === 'logical' && <option value="logical">Logical</option>}
                </select>
              </label>
            </div>
            <label className="block space-y-1 text-[10px] font-medium">
              Notes
              <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={2} maxLength={500} placeholder="Optional context, cable label or installation note…" className="w-full resize-y rounded-md border border-border bg-input px-3 py-2 text-xs outline-none focus:border-primary/60 focus:ring-[3px] focus:ring-ring" />
            </label>
            {linkError && <p role="alert" className="rounded-md border border-error/30 bg-error/10 px-3 py-2 text-[10px] text-error">{linkError}</p>}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
              <span className="text-[9px] text-muted-foreground">This action never sends commands to the devices.</span>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setLinkDialogOpen(false)} disabled={savingLink}>Cancel</Button>
                <Button size="sm" onClick={() => void saveLink()} disabled={savingLink || !sourceDeviceId || !targetDeviceId || linkDevices.length < 2}>
                  {savingLink ? 'Saving…' : 'Save connection'}
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
