import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  IconAlertTriangle,
  IconDeviceDesktopAnalytics,
  IconLoader2,
  IconNetwork,
  IconPlus,
  IconRefresh,
  IconTrash,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, isUnauthorized, type SwitchPort } from '@/lib/api';
import { useConsole } from '@/state/use-console';

/**
 * Switch ports: the rows an operator types, and the ones a read collected.
 *
 * Nothing here talks to the device. The port table is read from the switch's own CLI by a
 * read — the *Read switch* button on the terminal session, or *Refresh* on the switch page —
 * and this screen edits what was collected. SNMP is not used anywhere: a `source` of `device`
 * means the console read it, `manual` means it was typed, and an operator's row is never
 * renamed or deleted by a later read (only its measured state and VLAN are refreshed).
 */
export function SwitchPortsView({ deviceId }: { deviceId: string }) {
  const { devices, navigate, notify } = useConsole();
  const device = devices.find((item) => item.id === deviceId);

  const [ports, setPorts] = useState<SwitchPort[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  /* manual entry */
  const [number, setNumber] = useState('');
  const [name, setName] = useState('');
  const [vlan, setVlan] = useState('');
  const [status, setStatus] = useState<'unknown' | 'up' | 'down'>('unknown');
  const [details, setDetails] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setPorts(await api.ports.list(deviceId));
      setError('');
    } catch (cause) {
      if (!isUnauthorized(cause)) {
        setError(cause instanceof Error ? cause.message : 'The switch ports could not be loaded.');
      }
    } finally {
      setLoading(false);
    }
  }, [deviceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(() => ({
    total: ports.length,
    up: ports.filter((port) => port.status === 'up').length,
    manual: ports.filter((port) => port.source === 'manual').length,
    // Rows the console read from the switch itself (an older version labelled these 'snmp').
    device: ports.filter((port) => port.source !== 'manual').length,
  }), [ports]);

  const addPort = async () => {
    const portNumber = Number(number);
    if (!Number.isInteger(portNumber) || portNumber < 1) {
      setError('Enter a port number between 1 and 4096.');
      return;
    }
    setBusy('add');
    setError('');
    try {
      await api.ports.create(deviceId, {
        portNumber,
        name: name.trim(),
        status,
        vlanId: vlan.trim() === '' ? null : Number(vlan),
        details: details.trim(),
      });
      setNumber('');
      setName('');
      setVlan('');
      setDetails('');
      setStatus('unknown');
      notify('Port ' + portNumber + ' saved.');
      await load();
    } catch (cause) {
      if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'The port could not be saved.');
    } finally {
      setBusy('');
    }
  };

  const removePort = async (port: SwitchPort) => {
    setBusy(port.id);
    setError('');
    try {
      await api.ports.remove(deviceId, port.id);
      setPorts((current) => current.filter((item) => item.id !== port.id));
      notify('Port ' + port.port_number + ' removed.');
    } catch (cause) {
      if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'The port could not be removed.');
    } finally {
      setBusy('');
    }
  };

  const notASwitch = device && device.type !== 'Switch';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0">
          <p className="truncate text-[13px] font-semibold">{device?.name ?? 'Switch'}</p>
          <p className="text-[11px] text-muted-foreground">
            {device?.branch ?? '—'} · {device?.ip || 'no management address'}
          </p>
        </div>
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => navigate({ page: 'Devices' })}>
          Back to devices
        </Button>
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading || busy !== ''}>
          <IconRefresh className={loading ? 'size-4 animate-spin' : 'size-4'} /> Reload
        </Button>
      </div>

      {notASwitch && (
        <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-[11px] text-warning" role="alert">
          <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>This device is a {device?.type}. Ports can only be managed for a device of type Switch.</span>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-error/30 bg-error/10 px-2 py-1.5 text-[11px] text-error" role="alert">
          <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      <div className="grid gap-3 lg:grid-cols-2">
        {/* ------------------------------------------------------- by hand */}
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-1.5"><IconPlus className="size-4 text-primary" /> Enter a port by hand</CardTitle>
              <CardDescription>
                Anything you type is kept as you wrote it. A later read of the switch only refreshes its status and VLAN.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-2 pt-3">
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label htmlFor="port-number">Port</Label>
                <Input id="port-number" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="1" inputMode="numeric" />
              </div>
              <div className="col-span-2 space-y-1">
                <Label htmlFor="port-name">Label</Label>
                <Input id="port-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Reception desk" maxLength={100} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="port-vlan">VLAN (optional)</Label>
                <Input id="port-vlan" value={vlan} onChange={(event) => setVlan(event.target.value)} placeholder="20" inputMode="numeric" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="port-status">Status</Label>
                <Select value={status} onValueChange={(value) => setStatus(value as typeof status)}>
                  <SelectTrigger id="port-status" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unknown">Unknown</SelectItem>
                    <SelectItem value="up">Up</SelectItem>
                    <SelectItem value="down">Down</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="port-details">Note (optional)</Label>
              <Input id="port-details" value={details} onChange={(event) => setDetails(event.target.value)} placeholder="Uplink to the router, blue cable" maxLength={1000} />
            </div>
            <Button size="sm" onClick={() => void addPort()} disabled={notASwitch || busy === 'add'}>
              {busy === 'add' ? <IconLoader2 className="size-4 animate-spin" /> : <IconPlus className="size-4" />} Save port
            </Button>
          </CardContent>
        </Card>

        {/*
          Two cards were removed here, both on request: the SNMP discovery (the port table
          comes from the switch's own CLI, so a community string, an agent and UDP/161 were
          never needed) and the separate "IP address per port" button (the read collects the
          addresses itself, in the same session as the forwarding table).
        */}
      </div>

      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5"><IconNetwork className="size-4 text-primary" /> Ports on this switch</CardTitle>
            <CardDescription>
              {counts.total === 0 ? 'No ports defined yet.' : counts.up + ' of ' + counts.total + ' up · ' + counts.manual + ' entered by hand · ' + counts.device + ' read from the switch'}
            </CardDescription>
          </div>
          <Badge variant="secondary">{counts.total}</Badge>
        </CardHeader>
        <CardContent className="px-2 pb-2 pt-3">
          {loading ? (
            <p className="flex items-center gap-2 px-2 py-4 text-[11px] text-muted-foreground"><IconLoader2 className="size-3.5 animate-spin" /> Loading ports…</p>
          ) : ports.length === 0 ? (
            <p className="flex items-center gap-2 px-2 py-4 text-[11px] text-muted-foreground">
              <IconDeviceDesktopAnalytics className="size-3.5" /> Add a port by hand, or read the switch from its terminal: the port table is collected there.
            </p>
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH className="w-14">Port</TH>
                  <TH>Label</TH>
                  <TH className="w-20">Status</TH>
                  <TH className="w-16">VLAN</TH>
                  <TH className="w-24">Source</TH>
                  <TH>Details</TH>
                  <TH className="w-10" />
                </TR>
              </THead>
              <TBody>
                {ports.map((port) => (
                  <TR key={port.id}>
                    <TD className="font-mono text-[11px]">{port.port_number}</TD>
                    <TD className="max-w-[16rem] truncate">{port.name || '—'}</TD>
                    <TD>
                      <Badge variant={port.status === 'up' ? 'success' : port.status === 'down' ? 'error' : 'secondary'}>
                        {port.status}
                      </Badge>
                    </TD>
                    <TD className="text-[11px]">{port.vlan_id ?? '—'}</TD>
                    <TD>
                      <Badge variant={port.source === 'manual' ? 'secondary' : 'outline'}>
                        {port.source === 'manual' ? 'by hand' : 'from switch'}
                      </Badge>
                    </TD>
                    <TD className="max-w-[18rem] truncate text-[11px] text-muted-foreground">{port.details || '—'}</TD>
                    <TD>
                      <Button
                        size="iconSm"
                        variant="ghost"
                        onClick={() => void removePort(port)}
                        disabled={busy === port.id}
                        aria-label={'Remove port ' + port.port_number}
                      >
                        {busy === port.id ? <IconLoader2 className="size-3.5 animate-spin" /> : <IconTrash className="size-3.5" />}
                      </Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
