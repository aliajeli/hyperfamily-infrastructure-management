import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import {
  CREDENTIAL_FIELDS,
  PREVIEW_FIELDS,
  SWITCH_VENDOR_ID,
  SWITCH_VENDOR_LABEL,
  SwitchManagerService,
} from './switch-manager.service';
import { TerminalService } from './terminal.service';
import { SwitchSnmpService } from './snmp.service';

const PROBE_FIELDS = ['refreshStats', 'terminalSessionId'] as const;
const COMMAND_FIELDS = ['command', 'confirmed'] as const;
/**
 * Per-switch SNMP monitoring settings.
 *
 * SNMPv3 authPriv is preferred; SHA authentication and AES privacy secrets are encrypted
 * before persistence. SNMPv2c remains an explicit legacy read-only option and is never
 * represented as an encrypted transport. FTP credential fields are intentionally not accepted.
 */
const SERVICE_FIELDS = [
  'snmpVersion', 'snmpPort', 'snmpCommunity', 'snmpUsername', 'snmpSecurityLevel',
  'snmpAuthProtocol', 'snmpAuthPassword', 'snmpPrivacyProtocol', 'snmpPrivacyPassword',
  'snmpContext', 'snmpTimeoutMs', 'snmpPollEnabled', 'snmpPollIntervalSeconds',
] as const;

const SNIPPET_FIELDS = ['name', 'vendor', 'commands', 'description', 'applyToAll', 'deviceIds'] as const;
const VLAN_FIELDS = ['kind', 'vlanId', 'name'] as const;

const actorOf = (request: Request): { id: string; username: string } =>
  ((request as Request & { user?: { id?: string; username?: string } }).user as { id: string; username: string }) ?? {
    id: '',
    username: '',
  };

@Controller('api/v1/switch-manager')
@UseGuards(SessionGuard)
export class SwitchManagerController {
  constructor(
    private readonly switches: SwitchManagerService,
    /** Used only to borrow a terminal the operator already has open (see `preview`). */
    private readonly terminals: TerminalService,
    private readonly snmp: SwitchSnmpService,
  ) {}

  /**
   * The vendor this product speaks.
   *
   * Reported requirement: the vendor is Cisco IOS-XE in every place. The form that used to offer a
   * list no longer does, so the value it shows — and the one it saves — comes from the server
   * rather than from a string typed into the theme. The label lives beside the id in the service,
   * so the two cannot disagree.
   */
  @Get('vendor')
  vendor() {
    return { id: SWITCH_VENDOR_ID, label: SWITCH_VENDOR_LABEL };
  }

  @Get('switches')
  list() {
    return this.switches.listSwitches();
  }

  @Get('switches/:deviceId')
  detail(@Param('deviceId') deviceId: string) {
    return this.switches.detail(deviceId);
  }

  @Get('switches/:deviceId/interfaces')
  interfaces(@Param('deviceId') deviceId: string) {
    return this.switches.listInterfaces(deviceId);
  }

  @Get('switches/:deviceId/port-comparison')
  portComparison(@Param('deviceId') deviceId: string) {
    return this.switches.compareManualWithSnmp(deviceId);
  }

  /** The forwarding table: which MAC address is learned on which port. */
  @Get('switches/:deviceId/mac-table')
  macTable(
    @Param('deviceId') deviceId: string,
    @Query('interface') interfaceName?: string,
    @Query('mac') mac?: string,
    @Query('vlan') vlan?: string,
    @Query('limit') limit?: string,
  ) {
    return this.switches.listMacEntries(deviceId, {
      interfaceName,
      mac,
      vlanId: vlan ? Number(vlan) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  /** Counts per port, for the port map. */
  @Get('switches/:deviceId/mac-summary')
  macSummary(@Param('deviceId') deviceId: string) {
    return this.switches.macSummary(deviceId);
  }

  @Get('switches/:deviceId/vlans')
  vlans(@Param('deviceId') deviceId: string) {
    return this.switches.listVlans(deviceId);
  }

  /**
   * Create, rename or remove a VLAN on the device.
   *
   * `kind` is create, rename or delete; the response carries the commands that
   * ran, the device's own answer and the refreshed VLAN list.
   */
  @Post('switches/:deviceId/vlans')
  createVlan(@Param('deviceId') deviceId: string, @Body() body: unknown, @Req() request: Request) {
    const input = parseInputObject(body ?? {}, VLAN_FIELDS);
    return this.switches.applyVlanChange(
      deviceId,
      { ...input, kind: input.kind ?? 'create' },
      actorOf(request).id,
      request.ip ?? '',
    );
  }

  @Patch('switches/:deviceId/vlans/:vlanId')
  updateVlan(
    @Param('deviceId') deviceId: string,
    @Param('vlanId') vlanId: string,
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const input = parseInputObject(body ?? {}, VLAN_FIELDS);
    return this.switches.applyVlanChange(
      deviceId,
      { ...input, vlanId: Number(vlanId), kind: 'rename' },
      actorOf(request).id,
      request.ip ?? '',
    );
  }

  @Delete('switches/:deviceId/vlans/:vlanId')
  deleteVlan(@Param('deviceId') deviceId: string, @Param('vlanId') vlanId: string, @Req() request: Request) {
    return this.switches.applyVlanChange(
      deviceId,
      { vlanId: Number(vlanId), kind: 'delete' },
      actorOf(request).id,
      request.ip ?? '',
    );
  }

  @Get('switches/:deviceId/statistics')
  statistics(
    @Param('deviceId') deviceId: string,
    @Query('interfaceName') interfaceName?: string,
    @Query('limit') limit?: string,
  ) {
    return this.switches.statistics(deviceId, interfaceName, limit ? Number(limit) : undefined);
  }

  /** Read one interface's counters directly from the device. */
  @Get('switches/:deviceId/interfaces/:interfaceName/statistics')
  liveStatistics(@Param('deviceId') deviceId: string, @Param('interfaceName') interfaceName: string) {
    return this.switches.statFor(deviceId, interfaceName);
  }

  @Get('switches/:deviceId/credentials')
  credentials(@Param('deviceId') deviceId: string) {
    return this.switches.getCredentials(deviceId);
  }

  @Get('switches/:deviceId/services')
  services(@Param('deviceId') deviceId: string) {
    return this.switches.getServices(deviceId);
  }

  @Patch('switches/:deviceId/services')
  saveServices(@Param('deviceId') deviceId: string, @Body() body: unknown, @Req() request: Request) {
    return this.switches.saveServices(deviceId, parseInputObject(body, SERVICE_FIELDS), actorOf(request).id);
  }

  @Post('switches/:deviceId/snmp/read')
  readSnmp(@Param('deviceId') deviceId: string, @Req() request: Request) {
    return this.snmp.readDevice(deviceId, actorOf(request).id);
  }

  @Patch('switches/:deviceId/credentials')
  saveCredentials(@Param('deviceId') deviceId: string, @Body() body: unknown, @Req() request: Request) {
    return this.switches.saveCredentials(deviceId, parseInputObject(body, CREDENTIAL_FIELDS), actorOf(request).id);
  }

  /**
   * Read the device: capabilities, interfaces, VLANs and optionally counters.
   *
   * `terminalSessionId` makes the read run over that terminal instead of a new connection — the
   * session the switch sidebar already opened, which is where every command to this switch is
   * supposed to go. Over a session each command is announced onto its screen first (the same
   * `note` the change path uses), so the sidebar shows the read as it happens. The answer keeps
   * the terminal read's shape; both shapes carry `problem`, which is what a caller checks.
   *
   * Unlike the `sessions/:id/read` route this does **not** honour `closeAfterRead`: a counters
   * collection must not close the session the operator is working in.
   */
  @Post('switches/:deviceId/probe')
  async probe(@Param('deviceId') deviceId: string, @Body() body: unknown, @Req() request: Request) {
    const input = parseInputObject(body ?? {}, PROBE_FIELDS);
    const actor = actorOf(request);
    const sessionId = input.terminalSessionId === undefined ? '' : String(input.terminalSessionId);
    if (!sessionId) {
      return this.switches.probe(deviceId, actor.id, { refreshStats: input.refreshStats === true });
    }
    const target = this.terminals.readTarget(sessionId, actor.id);
    if (target.deviceId !== deviceId) {
      throw new BadRequestException('That terminal session is connected to a different switch.');
    }
    return this.switches.readFromTerminal(
      deviceId,
      actor.id,
      {
        ...target,
        note: (line: string) => this.terminals.echo(sessionId, actor.id, line),
      },
      { refreshStats: input.refreshStats === true },
    );
  }

  /**
   * Test the connection step by step: log in, privileged mode, one command, the port table.
   * Read-only: nothing is written to the device.
   */
  @Post('switches/:deviceId/test')
  test(@Param('deviceId') deviceId: string) {
    return this.switches.testConnection(deviceId);
  }

  /**
   * Step one: build the commands, change nothing.
   *
   * `terminalSessionId` makes the change run over that terminal instead of a new connection — the
   * session the operator is looking at, already logged in and privileged (reported requirement: a
   * change on a port is made in the mini terminal, after `en`).
   */
  @Post('switches/:deviceId/operations/preview')
  preview(@Param('deviceId') deviceId: string, @Body() body: unknown, @Req() request: Request) {
    const input = parseInputObject(body, PREVIEW_FIELDS);
    const sessionId = input.terminalSessionId === undefined ? '' : String(input.terminalSessionId);
    const actor = actorOf(request);
    return this.switches.previewOperation(
      deviceId,
      input,
      sessionId
        ? {
            channel: this.terminals.readTarget(sessionId, actor.id).channel,
            /**
             * Everything the change sends is put on that screen first.
             *
             * A configuration change is the case where *seeing* the commands matters most: the
             * operator approves a preview, and then watches the same lines go out.
             */
            note: (line: string) => this.terminals.echo(sessionId, actor.id, line),
            lockInput: () => this.terminals.lockInput(sessionId, actor.id),
          }
        : undefined,
    );
  }

  /** Step two: run exactly the previewed commands, then verify. */
  @Post('operations/:previewId/execute')
  execute(@Param('previewId') previewId: string, @Req() request: Request) {
    const ip = request.ip ?? request.socket.remoteAddress ?? '';
    return this.switches.executePreview(previewId, actorOf(request).id, ip);
  }

  @Get('activity')
  activity(@Query('deviceId') deviceId?: string, @Query('limit') limit?: string) {
    return this.switches.listOperations(deviceId, limit ? Number(limit) : undefined);
  }

  @Post('switches/:deviceId/commands')
  runCommand(@Param('deviceId') deviceId: string, @Body() body: unknown, @Req() request: Request) {
    const input = parseInputObject(body, COMMAND_FIELDS);
    return this.switches.runCommand(
      deviceId,
      String(input.command ?? ''),
      actorOf(request).id,
      input.confirmed === true,
    );
  }

  @Get('switches/:deviceId/backups')
  backups(@Param('deviceId') deviceId: string) {
    return this.switches.listBackups(deviceId);
  }

  @Get('switches/:deviceId/backups/:backupId')
  backup(@Param('deviceId') deviceId: string, @Param('backupId') backupId: string, @Res() response: Response) {
    const content = this.switches.readBackup(deviceId, backupId);
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="${backupId}.txt"`);
    response.send(content);
  }

  @Get('command-library')
  library(@Query('vendor') vendor?: string) {
    return this.switches.commandLibrary(vendor);
  }

  @Get('command-library/complete')
  complete(@Query('vendor') vendor?: string, @Query('prefix') prefix?: string) {
    return this.switches.complete(vendor ?? SWITCH_VENDOR_ID, prefix ?? '');
  }

  @Get('snippets')
  snippets() {
    return this.switches.snippets();
  }

  @Post('snippets')
  createSnippet(@Body() body: unknown, @Req() request: Request) {
    return this.switches.createSnippet(parseInputObject(body, SNIPPET_FIELDS), actorOf(request).id);
  }

  /** Change a saved snippet. Reported requirement: the list offers edit as well as delete. */
  @Patch('snippets/:id')
  updateSnippet(@Param('id') id: string, @Body() body: unknown, @Req() request: Request) {
    return this.switches.updateSnippet(id, parseInputObject(body, SNIPPET_FIELDS), actorOf(request).id);
  }

  @Delete('snippets/:id')
  deleteSnippet(@Param('id') id: string, @Req() request: Request) {
    return this.switches.deleteSnippet(id, actorOf(request).id);
  }

  @Get('activity/:operationId')
  operation(@Param('operationId') operationId: string) {
    // The activity list already carries per-interface detail; this route exists so
    // a deep link can fetch one operation without pulling the whole feed.
    const [match] = this.switches.listOperations(undefined, 500).filter((entry) => entry.id === operationId);
    return match ?? null;
  }
}

@Controller('api/v1/terminal')
@UseGuards(SessionGuard)
export class TerminalController {
  constructor(
    private readonly terminals: TerminalService,
    private readonly switches: SwitchManagerService,
  ) {}

  /**
   * Read the switch over a terminal session that is already open.
   *
   * Reported requirement: open the terminal, log in, `enable`, then press one button and have
   * the console collect the switch's data from *that* session. The read is the same one the
   * console would run itself — same commands, same parsers, same storage — so every page shows
   * it identically; the difference is that the session is the operator's, already logged in
   * and already privileged, which is the only way past a login the client cannot perform.
   */
  @Post('sessions/:id/read')
  async read(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    /** Whether this session asked to be closed once the read finished cleanly. */
    const closeAfterRead = this.terminals.closesAfterRead(id);
    const target = this.terminals.readTarget(id, actor.id);
    /**
     * Every command the read sends is put on the screen first.
     *
     * Reported requirement: the mini terminal shows all the entered commands. A vty normally
     * echoes them, but not always, so the read announces each line and the terminal prints it.
     */
    const result = await this.switches.readFromTerminal(
      target.deviceId,
      actor.id,
      { ...target, note: (line: string) => this.terminals.echo(id, actor.id, line) },
      { refreshStats: false },
    );
    /**
     * A clean read closes the connection; a failed one keeps it.
     *
     * Reported requirement: after the read, if there was no error, close the connection. The
     * session that stays open on a failure is the point — it shows what the device actually
     * answered, which is the only place that answer exists.
     */
    if (closeAfterRead && !result.problem) this.terminals.closeQuietly(id);
    return result;
  }

  /**
   * Send one line to the device on the operator's behalf.
   *
   * Reported requirement: in the mini terminal the operator runs `en` and then presses Send; the
   * button has to be able to put that one line on the wire even though the session is one the
   * console drives and refuses ordinary keystrokes. See `TerminalService.typeLine`.
   */
  @Post('sessions/:id/type')
  typeLine(@Param('id') id: string, @Body() body: unknown, @Req() request: Request) {
    const input = parseInputObject(body, ['line']);
    return this.terminals.typeLine(id, actorOf(request).id, String(input.line ?? ''));
  }

  @Get('sessions')
  sessions(@Req() request: Request) {
    return this.terminals.list(actorOf(request).id);
  }

  @Post('sessions')
  create(@Body() body: unknown, @Req() request: Request) {
    const input = parseInputObject(body, [
      'kind',
      'deviceId',
      'shell',
      'columns',
      'rows',
      'manual',
      'closeAfterRead',
      'watch',
      'protocol',
      'username',
      'password',
      'enableSecret',
    ]);
    const kind = input.kind === 'local' ? 'local' : 'ssh';
    return this.terminals.create(actorOf(request), request.ip ?? request.socket.remoteAddress ?? '', {
      kind,
      deviceId: input.deviceId === undefined ? undefined : String(input.deviceId),
      shell: input.shell === undefined ? undefined : (String(input.shell) as 'powershell'),
      columns: input.columns === undefined ? undefined : Number(input.columns),
      rows: input.rows === undefined ? undefined : Number(input.rows),
      /** Telnet only: the operator types the username, password and `enable` on the screen. */
      manual: input.manual === true,
      /**
       * A login typed in the switch's settings pop-up, used for this session and nothing else.
       *
       * Reported requirement: the pop-up offers the connection type, the username, the password
       * and the enable password, and the read then runs with them. Writing them into the stored
       * rows to open one session would change what every later read does, so they travel with the
       * request instead.
       */
      credentials: {
        ...(input.protocol === undefined ? {} : { protocol: String(input.protocol) }),
        ...(input.username === undefined ? {} : { username: String(input.username) }),
        ...(input.password === undefined ? {} : { password: String(input.password) }),
        ...(input.enableSecret === undefined ? {} : { enableSecret: String(input.enableSecret) }),
      },
      /** Closed as soon as a read over it reports no problem. */
      closeAfterRead: input.closeAfterRead === true,
      /** The console drives and the mini terminal only watches (see `TerminalService.create`). */
      watch: input.watch === true,
    });
  }

  /**
   * Store the account a telnet terminal logged in with.
   *
   * Reported: a vty that asks for a username could not be configured from the form (the form no
   * longer demands one for telnet, correctly) and the console could not use it either — so the
   * account existed only in the operator's head. After logging in by hand in the terminal, this
   * saves what the device accepted, and from then on the ordinary read works.
   */
  @Post('sessions/:id/login-account')
  saveLoginAccount(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    /**
     * The service decides whether there is an account to save: it is the only place that knows
     * whether the login finished and whether the device ever asked for a username, so its own
     * refusals are what the operator reads.
     */
    const account = this.terminals.loginAccount(id, actor.id);
    return this.switches.saveCredentials(account.deviceId, { username: account.username }, actor.id);
  }

  @Delete('sessions/:id')
  close(@Param('id') id: string, @Req() request: Request) {
    this.terminals.close(id, actorOf(request).id);
    return { success: true };
  }

  @Get('sessions/:id/log')
  log(@Param('id') id: string, @Req() request: Request) {
    return this.terminals.auditLog(id, actorOf(request).id);
  }
}
