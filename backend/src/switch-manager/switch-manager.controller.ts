import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { CREDENTIAL_FIELDS, PREVIEW_FIELDS, SwitchManagerService } from './switch-manager.service';
import { TerminalService } from './terminal.service';

const PROBE_FIELDS = ['refreshStats'] as const;
const COMMAND_FIELDS = ['command', 'confirmed'] as const;
/**
 * Only the FTP account.
 *
 * Reported: *if SNMP is not needed at all, remove it.* The community string and its port were
 * accepted here long after nothing read them, which kept a credential in the settings form that
 * no feature used. They are refused now, like any other unknown field, so a client cannot store
 * one and believe it matters.
 */
const SERVICE_FIELDS = ['ftpUsername', 'ftpPassword', 'ftpPort', 'clearFtpPassword'] as const;

const SNIPPET_FIELDS = ['name', 'vendor', 'commands', 'description'] as const;
const VLAN_FIELDS = ['kind', 'vlanId', 'name'] as const;

const actorOf = (request: Request): { id: string; username: string } =>
  ((request as Request & { user?: { id?: string; username?: string } }).user as { id: string; username: string }) ?? {
    id: '',
    username: '',
  };

@Controller('api/v1/switch-manager')
@UseGuards(SessionGuard)
export class SwitchManagerController {
  constructor(private readonly switches: SwitchManagerService) {}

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

  @Patch('switches/:deviceId/credentials')
  saveCredentials(@Param('deviceId') deviceId: string, @Body() body: unknown, @Req() request: Request) {
    return this.switches.saveCredentials(deviceId, parseInputObject(body, CREDENTIAL_FIELDS), actorOf(request).id);
  }

  /** Read the device: capabilities, interfaces, VLANs and optionally counters. */
  @Post('switches/:deviceId/probe')
  probe(@Param('deviceId') deviceId: string, @Body() body: unknown, @Req() request: Request) {
    const input = parseInputObject(body ?? {}, PROBE_FIELDS);
    return this.switches.probe(deviceId, actorOf(request).id, { refreshStats: input.refreshStats === true });
  }

  /**
   * Test the connection step by step: log in, privileged mode, one command, the port table.
   * Read-only: nothing is written to the device.
   */
  @Post('switches/:deviceId/test')
  test(@Param('deviceId') deviceId: string) {
    return this.switches.testConnection(deviceId);
  }

  /** Step one: build the commands, change nothing. */
  @Post('switches/:deviceId/operations/preview')
  preview(@Param('deviceId') deviceId: string, @Body() body: unknown) {
    return this.switches.previewOperation(deviceId, parseInputObject(body, PREVIEW_FIELDS));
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
    return this.switches.complete(vendor ?? 'generic', prefix ?? '');
  }

  @Get('snippets')
  snippets() {
    return this.switches.snippets();
  }

  @Post('snippets')
  createSnippet(@Body() body: unknown, @Req() request: Request) {
    return this.switches.createSnippet(parseInputObject(body, SNIPPET_FIELDS), actorOf(request).id);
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
  read(@Param('id') id: string, @Req() request: Request) {
    const actor = actorOf(request);
    const target = this.terminals.readTarget(id, actor.id);
    return this.switches.readFromTerminal(target.deviceId, actor.id, target, { refreshStats: false });
  }

  @Get('sessions')
  sessions(@Req() request: Request) {
    return this.terminals.list(actorOf(request).id);
  }

  @Post('sessions')
  create(@Body() body: unknown, @Req() request: Request) {
    const input = parseInputObject(body, ['kind', 'deviceId', 'shell', 'columns', 'rows', 'manual']);
    const kind = input.kind === 'local' ? 'local' : 'ssh';
    return this.terminals.create(actorOf(request), request.ip ?? request.socket.remoteAddress ?? '', {
      kind,
      deviceId: input.deviceId === undefined ? undefined : String(input.deviceId),
      shell: input.shell === undefined ? undefined : (String(input.shell) as 'powershell'),
      columns: input.columns === undefined ? undefined : Number(input.columns),
      rows: input.rows === undefined ? undefined : Number(input.rows),
      /** Telnet only: the operator types the username, password and `enable` on the screen. */
      manual: input.manual === true,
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
