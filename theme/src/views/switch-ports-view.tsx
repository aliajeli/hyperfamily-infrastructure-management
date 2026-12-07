import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  IconAlertTriangle,
  IconCheck,
  IconDeviceDesktopAnalytics,
  IconLoader2,
  IconNetwork,
  IconPlugConnected,
  IconPlus,
  IconRefresh,
  IconTrash,
  IconWand,
} from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, isUnauthorized, type IpBindingSettings, type IpResolution, type PortDiscovery, type SwitchPort } from '@/lib/api';
import { useConsole } from '@/state/use-console';

/**
 * Switch ports, by hand or from the switch itself.
 *
 * Both paths write the same table, and the `source` column decides what happens
 * on the next discovery: a port typed in by an operator is never renamed or
 * deleted by a probe, it only has its measured status and VLAN refreshed. That is
 * deliberate — the manual row is where the patch-panel note lives, and nothing on
 * the switch knows it.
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

  /* SNMP discovery */
  const [community, setCommunity] = useState('public');
  const [snmpPort, setSnmpPort] = useState('');
  const [discovery, setDiscovery] = useState<PortDiscovery | null>(null);

  /* IP per port: the operator's choice between the ARP sweep and the switch's own table */
  const [ipSettings, setIpSettings] = useState<IpBindingSettings | null>(null);
  const [ipResolution, setIpResolution] = useState<IpResolution | null>(null);
  const [ipMethod, setIpMethod] = useState<'arp' | 'snmp'>('snmp');
  const [ipSubnet, setIpSubnet] = useState('');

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

  const loadIpSettings = useCallback(async () => {
    try {
      const settings = await api.ipBindings.settings(deviceId);
      setIpSettings(settings);
      setIpMethod(settings.method);
      setIpSubnet(settings.subnet || settings.localSubnets[0] || '');
    } catch {
      /* Not a switch, or no services row yet: the card simply stays empty. */
    }
  }, [deviceId]);

  useEffect(() => {
    void load();
    void loadIpSettings();
  }, [load, loadIpSettings]);

  const resolveIps = async () => {
    setBusy('ips');
    setError('');
    try {
      // The choice is saved first, so the next page load starts where this run ended.
      await api.ipBindings.saveSettings(deviceId, { method: ipMethod, subnet: ipSubnet.trim() });
      const result = await api.ipBindings.resolve(deviceId, { method: ipMethod, subnet: ipSubnet.trim() });
      setIpResolution(result);
      await load();
      notify(result.message);
    } catch (cause) {
      if (!isUnauthorized(cause)) setError(cause instanceof Error ? cause.message : 'The addresses could not be resolved.');
    } finally {
      setBusy('');
      void loadIpSettings();
    }
  };

  const counts = useMemo(() => ({
    total: ports.length,
    up: ports.filter((port) => port.status === 'up').length,
    manual: ports.filter((port) => port.source === 'manual').length,
    snmp: ports.filter((port) => port.source === 'snmp').length,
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

  /**
   * Ask the switch which ports it has. A failed query writes nothing: a flaky
   * network must not be allowed to empty the inventory.
   */
  const discover = async () => {
    if (!community.trim()) {
      setError('Enter the SNMP community string configured on the switch.');
      return;
    }
    setBusy('discover');
    setError('');
    setDiscovery(null);
    try {
      const result = await api.ports.discover(deviceId, community.trim(), snmpPort.trim() ? Number(snmpPort) : undefined);
      setDiscovery(result);
      notify(
        'Read ' + result.discovered.length + ' ports from ' + (result.sysName || result.host) +
        (result.keptManual > 0 ? '; ' + result.keptManual + ' manual port(s) kept as entered.' : '.'),
      );
      await load();
    } catch (cause) {
      if (!isUnauthorized(cause)) {
        setError(cause instanceof Error ? cause.message : 'The switch did not answer the SNMP query.');
      }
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
                Anything you type is kept as you wrote it. A later SNMP query only refreshes its status and VLAN.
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

        {/* ----------------------------------------------------------- SNMP */}
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-1.5"><IconWand className="size-4 text-primary" /> Read the ports from the switch (SNMP)</CardTitle>
              <CardDescription>
                Reads the interface table with SNMPv2c: name, link state and VLAN. Physical Ethernet ports only.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-2 pt-3">
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2 space-y-1">
                <Label htmlFor="community">SNMP community</Label>
                <Input id="community" value={community} onChange={(event) => setCommunity(event.target.value)} placeholder="public" autoComplete="off" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="snmp-port">Port</Label>
                <Input id="snmp-port" value={snmpPort} onChange={(event) => setSnmpPort(event.target.value)} placeholder="161" inputMode="numeric" />
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              The community string is used for this request only and is not stored. SNMP must be enabled on the switch.
            </p>
            <Button size="sm" onClick={() => void discover()} disabled={notASwitch || busy === 'discover'}>
              {busy === 'discover' ? <IconLoader2 className="size-4 animate-spin" /> : <IconPlugConnected className="size-4" />} Query the switch
            </Button>
            {discovery && (
              <div className="rounded-md border border-border/70 bg-secondary/40 p-2 text-[11px]">
                <p className="flex items-center gap-1 font-semibold text-success"><IconCheck className="size-3.5" /> {discovery.discovered.length} ports read</p>
                <p className="text-muted-foreground">Name: {discovery.sysName || '—'}</p>
                <p className="truncate text-muted-foreground">{discovery.sysDescr || '—'}</p>
                {discovery.keptManual > 0 && (
                  <p className="text-warning">{discovery.keptManual} port(s) you entered by hand were kept unchanged.</p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* ------------------------------------------------------ IP per port */}
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-1.5"><IconPlugConnected className="size-4 text-primary" /> IP address per port</CardTitle>
              <CardDescription>
                A switch only knows which MAC is on which port, never the address. Pick how the address should be
                found: sweep the subnet from this machine, or read the switch&apos;s own ARP table over SNMP.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-2 pt-3">
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="ip-method">Method</Label>
                <Select
                  value={ipMethod}
                  onValueChange={(value) => {
                    setIpMethod(value as 'arp' | 'snmp');
                    void api.ipBindings.saveSettings(deviceId, { method: value as 'arp' | 'snmp' }).then(setIpSettings).catch(() => undefined);
                  }}
                >
                  <SelectTrigger id="ip-method" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="snmp">Read the switch&apos;s ARP table (SNMP)</SelectItem>
                    <SelectItem value="arp">Sweep the subnet from this machine (ARP)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="ip-subnet">Subnet</Label>
                <Input
                  id="ip-subnet"
                  value={ipSubnet}
                  onChange={(event) => setIpSubnet(event.target.value)}
                  placeholder="192.168.10.0/24"
                  disabled={ipMethod === 'snmp'}
                />
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {ipMethod === 'snmp'
                ? 'Uses the SNMP community saved for this switch. It sees every VLAN the switch routes, and needs no broadcast.'
                : 'Pings every address in the subnet and reads this machine\u2019s ARP cache afterwards. Works without SNMP, but only for the subnet this machine is on.'}
              {ipSettings && !ipSettings.hasSnmpCommunity && ipMethod === 'snmp'
                ? ' No community is saved yet — save one under SNMP and FTP in this switch\u2019s settings.'
                : ''}
            </p>
            {ipMethod === 'arp' && ipSettings && ipSettings.localSubnets.length > 0 && (
              <p className="text-[11px] text-muted-foreground">
                Subnets this machine is on:{' '}
                {ipSettings.localSubnets.map((subnet) => (
                  <button
                    key={subnet}
                    type="button"
                    className="mr-2 underline decoration-dotted"
                    onClick={() => {
                      setIpSubnet(subnet);
                      void api.ipBindings.saveSettings(deviceId, { subnet }).then(setIpSettings).catch(() => undefined);
                    }}
                  >
                    {subnet}
                  </button>
                ))}
              </p>
            )}
            <Button size="sm" onClick={() => void resolveIps()} disabled={notASwitch || busy === 'ips'}>
              {busy === 'ips' ? <IconLoader2 className="size-4 animate-spin" /> : <IconPlugConnected className="size-4" />} Find the addresses
            </Button>
            {ipResolution && (
              <div className="rounded-md border border-border/70 bg-secondary/40 p-2 text-[11px]">
                <p className="flex items-center gap-1 font-semibold text-success">
                  <IconCheck className="size-3.5" /> {ipResolution.observed} address(es) seen · {ipResolution.matched} tied to a port
                </p>
                <p className="text-muted-foreground">{ipResolution.message}</p>
                <p className="text-muted-foreground">Method: {ipResolution.method === 'arp' ? 'ARP sweep' : 'SNMP table'} · {ipResolution.subnets.join(', ')}</p>
              </div>
            )}
            {ipSettings?.lastRunAt && !ipResolution && (
              <p className="text-[11px] text-muted-foreground">
                Last read {new Date(ipSettings.lastRunAt).toLocaleString()} with {ipSettings.lastMethod || '—'}. {ipSettings.lastMessage}
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5"><IconNetwork className="size-4 text-primary" /> Ports on this switch</CardTitle>
            <CardDescription>
              {counts.total === 0 ? 'No ports defined yet.' : counts.up + ' of ' + counts.total + ' up · ' + counts.manual + ' entered by hand · ' + counts.snmp + ' read from SNMP'}
            </CardDescription>
          </div>
          <Badge variant="secondary">{counts.total}</Badge>
        </CardHeader>
        <CardContent className="px-2 pb-2 pt-3">
          {loading ? (
            <p className="flex items-center gap-2 px-2 py-4 text-[11px] text-muted-foreground"><IconLoader2 className="size-3.5 animate-spin" /> Loading ports…</p>
          ) : ports.length === 0 ? (
            <p className="flex items-center gap-2 px-2 py-4 text-[11px] text-muted-foreground">
              <IconDeviceDesktopAnalytics className="size-3.5" /> Add a port by hand, or query the switch to read its ports.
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
                      <Badge variant={port.source === 'snmp' ? 'outline' : 'secondary'}>{port.source}</Badge>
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
