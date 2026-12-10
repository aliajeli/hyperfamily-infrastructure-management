import { Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { SWITCH_PORT_FIELDS, SwitchPortsService } from './switch-ports.service';

@Controller('api/v1/devices/:deviceId/ports')
@UseGuards(SessionGuard)
export class SwitchPortsController {
  constructor(private readonly ports: SwitchPortsService) {}

  private actor(req: Request): string {
    return (req as Request & { user?: { id?: string } }).user?.id ?? '';
  }

  @Get()
  list(@Param('deviceId') deviceId: string) {
    return this.ports.list(deviceId);
  }

  @Post()
  create(@Param('deviceId') deviceId: string, @Body() body: unknown, @Req() req: Request) {
    return this.ports.create(deviceId, parseInputObject(body, SWITCH_PORT_FIELDS), this.actor(req));
  }

  @Patch(':portId')
  update(@Param('deviceId') deviceId: string, @Param('portId') portId: string, @Body() body: unknown, @Req() req: Request) {
    return this.ports.update(deviceId, portId, parseInputObject(body, SWITCH_PORT_FIELDS), this.actor(req));
  }

  @Delete(':portId')
  remove(@Param('deviceId') deviceId: string, @Param('portId') portId: string, @Req() req: Request) {
    return this.ports.remove(deviceId, portId, this.actor(req));
  }

  /**
   * Kept so an older client gets an explanation instead of a 404.
   *
   * Reported: *if SNMP is not needed at all, remove it.* It was removed — the ports come from the
   * switch's own CLI in the terminal session, so this answers with where they come from now.
   */
  @Post('discover')
  discover(@Param('deviceId') deviceId: string) {
    return this.ports.discover(deviceId);
  }
}
