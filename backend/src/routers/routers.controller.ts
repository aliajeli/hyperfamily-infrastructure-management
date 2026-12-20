import { Body, Controller, Delete, Get, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { RoutersService } from './routers.service';

const CREDENTIAL_FIELDS = ['username', 'password', 'port', 'secure'] as const;

const actorOf = (request: Request): string =>
  (request as Request & { user?: { id?: string } }).user?.id ?? '';

/**
 * Read-only MikroTik RouterOS management.
 *
 * Every route is session-authenticated and same-origin guarded like the rest
 * of the API. Nothing here writes to the router: the only mutations in this
 * controller touch the central database (stored credentials), and clearing or
 * saving them is recorded in the audit log.
 */
@Controller('api/v1/routers')
@UseGuards(SessionGuard)
export class RoutersController {
  constructor(private readonly routers: RoutersService) {}

  @Get('sources')
  sources() {
    return this.routers.listSources();
  }

  /** Identity, resources (CPU, memory, uptime, version) and addresses. */
  @Get(':deviceId/info')
  info(@Param('deviceId') deviceId: string) {
    return this.routers.info(deviceId);
  }

  @Get(':deviceId/interfaces')
  interfaces(@Param('deviceId') deviceId: string) {
    return this.routers.interfaces(deviceId);
  }

  /** Test an account before saving it, or re-test the stored one. */
  @Post(':deviceId/test')
  test(@Param('deviceId') deviceId: string, @Body() body: unknown) {
    const input = parseInputObject(body ?? {}, ['username', 'password']);
    return this.routers.testCredentials(
      deviceId,
      input.username === undefined ? undefined : String(input.username),
      input.password === undefined ? undefined : String(input.password),
    );
  }

  @Put(':deviceId/credentials')
  saveCredentials(@Param('deviceId') deviceId: string, @Body() body: unknown, @Req() request: Request) {
    const input = parseInputObject(body, CREDENTIAL_FIELDS);
    return this.routers.saveCredentials(deviceId, String(input.username ?? ''), String(input.password ?? ''), actorOf(request), Number(input.port ?? 8728), input.secure === true);
  }

  @Put(':deviceId/connection')
  updateConnection(@Param('deviceId') deviceId: string, @Body() body: unknown, @Req() request: Request) {
    const input = parseInputObject(body, ['port', 'secure']);
    return this.routers.updateConnection(deviceId, Number(input.port), input.secure === true, actorOf(request));
  }

  @Delete(':deviceId/credentials')
  clearCredentials(@Param('deviceId') deviceId: string, @Req() request: Request) {
    return this.routers.clearCredentials(deviceId, actorOf(request));
  }
}
