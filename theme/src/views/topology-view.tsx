import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  IconActivity,
  IconAlertTriangle,
  IconDeviceCctv,
  IconCheck,
  IconCircleDot,
  IconDeviceDesktop,
  IconInfoCircle,
  IconNetwork,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconServerBolt,
  IconTrash,
  IconVideo,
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
  type TopologyAddress,
  type TopologyBranch,
  type TopologyCamera,
  type TopologyDevice,
  type TopologyInterface,
  type TopologyMap,
  type TopologyManualLink,
  type TopologyVlan,
} from '@/lib/api';
import { statusVariant } from '@/lib/status';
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
    case 'camera': return <IconCamera className="size-5" />;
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
  let maxRow = 0;
  let maxColumns = 1;
  for (const [row, entries] of rows) {
    maxRow = Math.max(maxRow, row);
    maxColumns = Math.max(maxColumns, entries.length);
    entries.forEach((node, index) => positions.set(node.id, { x: 54 + index * 232, y: 48 + row * 158 }));
  }
  return {
    width: Math.max(920, maxColumns * 232 + 108),
    height: Math.max(300, (maxRow + 1) * 158 + 98),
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
  const items: { relation: Relation; label: string; className: string }[] = [
    { relation: 'discovered', label: 'CDP / LLDP', className: 'border-primary' },
    { relation: 'manual', label: 'Manual', className: 'border-info border-dashed' },
    { relation: 'observed', label: 'MAC / IP observed', className: 'border-success border-dotted' },
    { relation: 'inferred', label: 'Inferred', className: 'border-warning border-dashed' },
    { relation: 'logical', label: 'Logical relation', className: 'border-muted-foreground border-dashed' },
  ];
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2 border-t border-border/70 px-3 py-2.5">
      {items.map((item) => (
        <span key={item.relation} className="inline-flex items-center gap-1.5 text-[10px] text-muted-foreground">
          <span className={cn('w-6 border-t-2', item.className)} />
          {item.label}
        </span>
      ))}
    </div>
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
  const nodeById = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph.nodes]);
  const discovered = graph.edges.filter((edge) => edge.relation === 'discovered').length;
  const manual = graph.edges.filter((edge) => edge.manualLinkId).length;
  const attention = graph.nodes.filter((node) => ['offline', 'warning'].includes(node.status.toLowerCase())).length;

  return (
    <Card className="overflow-hidden">
      <CardHeader className="gap-2 border-b border-border/70 bg-secondary/20 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-sm">
              <IconNetwork className="size-4 text-primary" />
              {graph.branch.name}
            </CardTitle>
            <CardDescription className="mt-1">
              {graph.branch.warehouseId || 'No warehouse ID'} · {graph.nodes.length} visible nodes · {graph.edges.length} connections
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline">{discovered} discovered</Badge>
            <Badge variant="outline">{manual} manual</Badge>
            {attention > 0 && <Badge variant="warning">{attention} need attention</Badge>}
          </div>
        </div>
      </CardHeader>
      {graph.nodes.length === 0 ? (
        <CardContent className="py-12 text-center text-xs text-muted-foreground">No devices match the current filters in this branch.</CardContent>
      ) : (
        <>
          <CardContent className="p-0">
            <div className="relative max-h-[590px] overflow-auto bg-secondary/10">
              <div
                className="relative"
                style={{ width: layout.width * zoom, height: layout.height * zoom }}
              >
                <div
                  className="absolute left-0 top-0 origin-top-left"
                  style={{ width: layout.width, height: layout.height, transform: `scale(${zoom})` }}
                >
                  <svg
                    aria-label={graph.branch.name + ' network connections'}
                    className="absolute inset-0"
                    width={layout.width}
                    height={layout.height}
                    viewBox={`0 0 ${layout.width} ${layout.height}`}
                  >
                    <defs>
                      <pattern id={`topology-grid-${graph.branch.id}`} width="22" height="22" patternUnits="userSpaceOnUse">
                        <circle cx="1" cy="1" r="0.8" fill="var(--border)" opacity="0.55" />
                      </pattern>
                    </defs>
                    <rect width="100%" height="100%" fill={`url(#topology-grid-${graph.branch.id})`} />
                    {graph.edges.map((edge) => {
                      const source = layout.positions.get(edge.sourceId);
                      const target = layout.positions.get(edge.targetId);
                      if (!source || !target) return null;
                      const sameRow = Math.abs(source.y - target.y) < 20;
                      let x1 = source.x + 94;
                      let y1 = source.y + 92;
                      let x2 = target.x + 94;
                      let y2 = target.y;
                      if (sameRow) {
                        const sourceBefore = source.x < target.x;
                        x1 = sourceBefore ? source.x + 190 : source.x;
                        y1 = source.y + 45;
                        x2 = sourceBefore ? target.x : target.x + 190;
                        y2 = target.y + 45;
                      } else if (source.y > target.y) {
                        y1 = source.y;
                        y2 = target.y + 92;
                      }
                      const midY = (y1 + y2) / 2;
                      const midX = (x1 + x2) / 2;
                      const path = sameRow
                        ? `M ${x1} ${y1} C ${midX} ${y1 - 42}, ${midX} ${y2 - 42}, ${x2} ${y2}`
                        : `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
                      const active = selected?.kind === 'edge' && selected.branchId === graph.branch.id && selected.id === edge.id;
                      const dash = edge.relation === 'inferred' ? '2 7' : edge.relation === 'manual' || edge.relation === 'logical' ? '8 6' : edge.relation === 'observed' ? '3 5' : undefined;
                      return (
                        <g key={edge.id}>
                          <path
                            d={path}
                            fill="none"
                            stroke={edgeColour(edge, mode, Boolean(active))}
                            strokeWidth={active ? 4 : 2.2}
                            strokeDasharray={dash}
                            strokeLinecap="round"
                            pointerEvents="stroke"
                            cursor="pointer"
                            onClick={(event) => { event.stopPropagation(); onSelectEdge(graph.branch.id, edge.id); }}
                            opacity={active ? 1 : 0.82}
                          />
                          {edge.sourcePort && (
                            <text
                              x={midX}
                              y={sameRow ? midY - 30 : midY - 5}
                              fill="var(--muted-foreground)"
                              fontSize="9"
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
                    const isExternal = node.kind === 'external';
                    return (
                      <button
                        type="button"
                        key={node.id}
                        onClick={() => onSelectNode(graph.branch.id, node.id)}
                        aria-pressed={Boolean(active)}
                        className={cn(
                          'absolute z-10 flex min-h-[92px] w-[190px] flex-col justify-between rounded-xl border bg-card/95 p-3 text-left shadow-md backdrop-blur transition-all hover:-translate-y-0.5 hover:border-primary/60 hover:shadow-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary',
                          active ? 'border-primary ring-2 ring-primary/25 shadow-lg' : isExternal ? 'border-dashed border-warning/60' : 'border-border',
                        )}
                        style={{ left: position.x, top: position.y }}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className={cn(
                            'grid size-9 shrink-0 place-items-center rounded-lg',
                            node.kind === 'camera' ? 'bg-info/10 text-info'
                              : node.kind === 'external' ? 'bg-warning/10 text-warning'
                                : 'bg-primary/10 text-primary',
                          )}>
                            {iconForNode(node)}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[11px] font-semibold" title={node.name}>{node.name}</p>
                            <p className="truncate text-[9px] text-muted-foreground">
                              {node.kind === 'camera' ? 'Camera channel'
                                : node.kind === 'external' ? 'Unregistered neighbour'
                                  : deviceTypeLabel(node.deviceType)}
                            </p>
                          </div>
                          <span className={cn('size-2 shrink-0 rounded-full', statusDot(node.status))} />
                        </div>
                        <div className="mt-2 flex min-w-0 items-center justify-between gap-2">
                          <code className="truncate text-[9px] text-muted-foreground">{node.ip || node.model || 'No management IP'}</code>
                          <Badge variant={statusTone(node.status)} className="shrink-0 px-1.5 py-0 text-[8px]">
                            {isExternal ? 'External' : statusText(node.status)}
                          </Badge>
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
            <div className="mx-3 mb-3 flex items-start gap-2 rounded-lg border border-info/30 bg-info/5 px-3 py-2 text-[10px] text-muted-foreground">
              <IconInfoCircle className="mt-0.5 size-4 shrink-0 text-info" />
              No persisted links are available yet. Read registered Cisco switches to collect CDP/LLDP data, or record a confirmed connection manually. The map does not scan the network.
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function MetricCard({ label, value, detail, icon, tone }: {
  label: string; value: number; detail: string; icon: ReactNode; tone: string;
}) {
  return (
    <Card>
      <CardContent className="flex min-w-0 items-center gap-3 p-3">
        <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg', tone)}>{icon}</span>
        <div className="min-w-0">
          <p className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
          <p className="text-xl font-bold tabular-nums">{value.toLocaleString()}</p>
          <p className="truncate text-[9px] text-muted-foreground">{detail}</p>
        </div>
      </CardContent>
    </Card>
  );
}

function SelectionInspector({
  selection,
  graph,
  onOpenDevice,
  onOpenBranch,
  onDeleteLink,
}: {
  selection: Selection;
  graph: BranchGraph | undefined;
  onOpenDevice: (node: GraphNode) => void;
  onOpenBranch: (branchId: string) => void;
  onDeleteLink: (linkId: string) => void;
}) {
  if (!selection || !graph) {
    return (
      <Card className="xl:sticky xl:top-4">
        <CardHeader>
          <CardTitle className="text-sm">Topology inspector</CardTitle>
          <CardDescription>Select a device or a connection on the map.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 pt-0">
          <div className="rounded-lg border border-dashed border-border bg-secondary/20 p-4 text-center">
            <IconNetwork className="mx-auto size-8 text-primary/70" />
            <p className="mt-2 text-xs font-semibold">Network context</p>
            <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">
              Inspect device identity, reachability, discovered neighbours, port pairs and the evidence behind every connection.
            </p>
          </div>
          <div className="space-y-2 text-[10px] text-muted-foreground">
            <p className="font-semibold text-foreground">Connection evidence</p>
            <p><span className="font-semibold text-primary">Discovered</span> · Read from CDP or LLDP on a switch.</p>
            <p><span className="font-semibold text-info">Manual</span> · Explicitly recorded by an operator.</p>
            <p><span className="font-semibold text-success">Observed</span> · Based on a learned MAC or address association.</p>
            <p><span className="font-semibold text-warning">Inferred</span> · An address/name association without a matching learned MAC.</p>
            <p><span className="font-semibold">Logical</span> · Inventory parent or NVR channel relationship, not a cable.</p>
          </div>
        </CardContent>
      </Card>
    );
  }

  const node = selection.kind === 'node' ? graph.nodes.find((item) => item.id === selection.id) : undefined;
  const edge = selection.kind === 'edge' ? graph.edges.find((item) => item.id === selection.id) : undefined;
  const nodeById = new Map(graph.nodes.map((item) => [item.id, item]));

  if (node) {
    const connected = graph.edges.filter((item) => item.sourceId === node.id || item.targetId === node.id);
    const device = node.device;
    return (
      <Card className="xl:sticky xl:top-4">
        <CardHeader className="border-b border-border/70 px-4 py-3">
          <div className="flex items-start gap-2">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">{iconForNode(node)}</span>
            <div className="min-w-0 flex-1">
              <CardTitle className="truncate text-sm">{node.name}</CardTitle>
              <CardDescription className="mt-1">{node.kind === 'camera' ? 'Camera channel' : node.kind === 'external' ? 'Unregistered neighbour' : deviceTypeLabel(node.deviceType)}</CardDescription>
            </div>
            <Badge variant={statusTone(node.status)}>{statusText(node.status)}</Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 p-4">
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-md bg-secondary/40 p-2">
              <p className="text-[9px] text-muted-foreground">Management IP</p>
              <p className="mt-1 break-all font-mono text-[10px] font-semibold">{node.ip || '—'}</p>
            </div>
            <div className="rounded-md bg-secondary/40 p-2">
              <p className="text-[9px] text-muted-foreground">MAC address</p>
              <p className="mt-1 break-all font-mono text-[10px] font-semibold">{node.mac || '—'}</p>
            </div>
          </div>
          {device && (
            <>
              <div className="space-y-2 text-[10px]">
                <div className="flex justify-between gap-3"><span className="text-muted-foreground">Vendor / model</span><span className="text-right font-medium">{[device.vendor, device.model].filter(Boolean).join(' · ') || '—'}</span></div>
                <div className="flex justify-between gap-3"><span className="text-muted-foreground">Location</span><span className="text-right font-medium">{device.location || '—'}</span></div>
                <div className="flex justify-between gap-3"><span className="text-muted-foreground">Management VLAN</span><span className="font-medium">{device.managementVlan ?? '—'}</span></div>
                <div className="flex justify-between gap-3"><span className="text-muted-foreground">Last checked</span><span className="text-right font-medium">{dateLabel(device.lastCheckedAt)}</span></div>
                <div className="flex justify-between gap-3"><span className="text-muted-foreground">ICMP latency</span><span className="font-medium">{device.latencyMs === null ? '—' : device.latencyMs + ' ms'}</span></div>
              </div>
              {device.monitorDetail && <p className="rounded-md border border-border/70 p-2 text-[10px] text-muted-foreground">{device.monitorDetail}</p>}
            </>
          )}
          {node.camera && (
            <div className="space-y-2 text-[10px]">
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
              <div className="space-y-1.5">
                {connected.map((item) => {
                  const peerId = item.sourceId === node.id ? item.targetId : item.sourceId;
                  const peer = nodeById.get(peerId);
                  return (
                    <div key={item.id} className="flex items-center gap-2 rounded-md border border-border/70 px-2 py-1.5">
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
      <Card className="xl:sticky xl:top-4">
        <CardHeader className="border-b border-border/70 px-4 py-3">
          <CardTitle className="text-sm">Connection details</CardTitle>
          <CardDescription>{edge.relation === 'discovered' ? 'Observed by switch neighbour discovery' : edge.relation === 'manual' ? 'Operator-recorded connection' : edge.relation === 'logical' ? 'Logical inventory relationship' : 'Address / MAC association'}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 p-4">
          <div className="rounded-lg bg-secondary/40 p-3">
            <p className="text-[10px] font-semibold">{source?.name || 'Unknown device'}</p>
            <p className="my-1 font-mono text-[10px] text-muted-foreground">{edge.sourcePort || 'Port not specified'}</p>
            <div className="my-1 border-t border-dashed border-border" />
            <p className="text-[10px] font-semibold">{target?.name || 'Unknown device'}</p>
            <p className="mt-1 font-mono text-[10px] text-muted-foreground">{edge.targetPort || 'Port not specified'}</p>
          </div>
          <div className="space-y-2 text-[10px]">
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">Evidence</span><span className="text-right font-medium">{edge.evidence}</span></div>
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">Connection</span><span className="font-medium">{edge.medium}</span></div>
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
  const [branchFilter, setBranchFilter] = useState('all');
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
  const graphBranches = useMemo(
    () => branchFilter === 'all' ? allGraphs : allGraphs.filter((item) => item.branch.id === branchFilter),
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
      if (mode === 'physical' && edge.relation === 'logical') return false;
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

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-bold tracking-tight">Network topology</h1>
            <Badge variant="outline" className="border-primary/30 text-primary">Interactive map</Badge>
          </div>
          <p className="mt-1 max-w-3xl text-[11px] leading-relaxed text-muted-foreground">
            Explore branch connectivity, switch neighbours, VLAN membership and endpoint observations from the latest saved inventory data.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[9px] text-muted-foreground">
            <span className="inline-flex items-center gap-1"><IconCircleDot className="size-3 text-success" /> Saved observations</span>
            <span className="inline-flex items-center gap-1"><IconInfoCircle className="size-3 text-info" /> Read-only discovery</span>
            <span>Last map refresh: {dateLabel(data?.generatedAt)}</span>
            {lastObservation && <span>Last network observation: {dateLabel(lastObservation)}</span>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void load(true)} disabled={refreshing}>
            <IconRefresh className={cn('size-4', refreshing && 'animate-spin')} /> {refreshing ? 'Refreshing…' : 'Refresh map'}
          </Button>
          <Button size="sm" onClick={openAddLink} disabled={!data?.branches.some((branch) => branch.devices.length >= 2)}>
            <IconPlus className="size-4" /> Add connection
          </Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
          <span>{error}</span>
          <Button size="xs" variant="outline" onClick={() => void load(true)} disabled={refreshing}>Retry</Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 xl:grid-cols-4">
        <MetricCard label="Registered assets" value={totalDevices} detail={graphBranches.length + ' branches in view'} icon={<IconNetwork className="size-5" />} tone="bg-primary/10 text-primary" />
        <MetricCard label="Discovered links" value={discoveredLinks} detail="CDP / LLDP observations" icon={<IconActivity className="size-5" />} tone="bg-info/10 text-info" />
        <MetricCard label="Manual connections" value={manualLinks} detail="Operator-confirmed records" icon={<IconCheck className="size-5" />} tone="bg-success/10 text-success" />
        <MetricCard label="Needs attention" value={attentionNodes} detail="Offline or warning status" icon={<IconAlertTriangle className="size-5" />} tone="bg-warning/10 text-warning" />
      </div>

      <Card>
        <CardContent className="flex flex-col gap-3 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[190px] flex-1">
              <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search device, IP, MAC, model…" aria-label="Search topology" className="pl-8" />
            </div>
            <select value={branchFilter} onChange={(event) => setBranchFilter(event.target.value)} aria-label="Filter by branch" className="h-9 min-w-[150px] rounded-md border border-border bg-input px-3 text-xs">
              <option value="all">All branches</option>
              {(data?.branches ?? []).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
            </select>
            <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)} aria-label="Filter by device type" className="h-9 min-w-[140px] rounded-md border border-border bg-input px-3 text-xs">
              <option value="all">All device types</option>
              <option value="network">Network devices</option>
              <option value="endpoints">Endpoints</option>
              <option value="camera">Cameras / NVRs</option>
              <option value="unregistered">Unregistered</option>
              {typeOptions.filter((type) => !['router', 'switch', 'access_point', 'client', 'checkout', 'pos', 'server', 'printer', 'scale', 'pda', 'other', 'camera', 'nvr'].includes(type)).map((type) => <option key={type} value={type}>{deviceTypeLabel(type)}</option>)}
            </select>
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter by device status" className="h-9 min-w-[125px] rounded-md border border-border bg-input px-3 text-xs">
              <option value="all">All statuses</option>
              {['online', 'warning', 'offline', 'maintenance', 'unknown'].map((status) => <option key={status} value={status}>{statusText(status)}</option>)}
            </select>
            <select value={connectionFilter} onChange={(event) => setConnectionFilter(event.target.value)} aria-label="Filter by connection" className="h-9 min-w-[125px] rounded-md border border-border bg-input px-3 text-xs">
              <option value="all">All devices</option>
              <option value="connected">Connected only</option>
              <option value="unlinked">Unlinked only</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
            <div className="inline-flex rounded-lg border border-border bg-secondary/50 p-1">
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
                    'rounded-md px-3 py-1.5 text-[10px] font-semibold transition-colors',
                    mode === key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {mode === 'vlan' && (
                <select value={vlanFilter} onChange={(event) => setVlanFilter(event.target.value)} aria-label="Filter by VLAN" className="h-8 rounded-md border border-border bg-input px-2 text-[10px]">
                  <option value="all">All VLANs</option>
                  {vlanOptions.map((vlan) => <option key={vlan} value={String(vlan)}>VLAN {vlan}</option>)}
                </select>
              )}
              <span className="text-[9px] text-muted-foreground">Canvas zoom</span>
              <Button size="iconSm" variant="outline" aria-label="Zoom out" onClick={() => setZoom((value) => Math.max(0.65, Number((value - 0.1).toFixed(2))))}>−</Button>
              <span className="w-10 text-center text-[10px] tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>
              <Button size="iconSm" variant="outline" aria-label="Zoom in" onClick={() => setZoom((value) => Math.min(1.35, Number((value + 0.1).toFixed(2))))}>+</Button>
              <Button size="xs" variant="ghost" onClick={() => setZoom(1)}>Reset</Button>
            </div>
          </div>
          <div className="flex items-center gap-2 rounded-md bg-secondary/30 px-2.5 py-2 text-[10px] text-muted-foreground">
            <IconInfoCircle className="size-4 shrink-0 text-info" />
            Refresh reads saved observations only. It does not scan the network, log in to routers, or send configuration commands.
          </div>
        </CardContent>
      </Card>

      <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-3">
          {filteredGraphs.map((graph) => (
            <TopologyBoard
              key={graph.branch.id}
              graph={graph}
              mode={mode}
              zoom={zoom}
              selected={selection}
              onSelectNode={(branchId, nodeId) => setSelection({ branchId, kind: 'node', id: nodeId })}
              onSelectEdge={(branchId, edgeId) => setSelection({ branchId, kind: 'edge', id: edgeId })}
            />
          ))}
          {!loading && filteredGraphs.length === 0 && (
            <Card>
              <CardContent className="py-12 text-center">
                <IconSearch className="mx-auto size-7 text-muted-foreground" />
                <p className="mt-2 text-sm font-semibold">No topology items match these filters</p>
                <p className="mt-1 text-[10px] text-muted-foreground">Clear the search or widen the branch, status or device filters.</p>
                <Button size="sm" variant="outline" className="mt-3" onClick={() => { setQuery(''); setTypeFilter('all'); setStatusFilter('all'); setConnectionFilter('all'); setBranchFilter('all'); }}>
                  Clear filters
                </Button>
              </CardContent>
            </Card>
          )}
        </div>
        <SelectionInspector
          selection={selection}
          graph={selectedGraph}
          onOpenDevice={openNode}
          onOpenBranch={(branchId) => navigate({ page: 'Branch', branchId })}
          onDeleteLink={(id) => void deleteLink(id)}
        />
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
