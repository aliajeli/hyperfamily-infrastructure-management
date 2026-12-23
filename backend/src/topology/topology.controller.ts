import { Body, Controller, Delete, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { TopologyService } from './topology.service';

const LINK_FIELDS = [
  'sourceDeviceId', 'targetDeviceId', 'sourceInterface', 'targetInterface',
  'linkKind', 'medium', 'notes',
] as const;

@Controller('api/v1/topology')
@UseGuards(SessionGuard)
export class TopologyController {
  constructor(private readonly topology: TopologyService) {}

  private actor(request: Request): string {
    return (request as Request & { user?: { id?: string } }).user?.id ?? '';
  }

  /** Read the latest persisted topology observations; never runs a network probe. */
  @Get()
  getTopology() {
    return this.topology.getTopology();
  }

  /** Record an operator-confirmed connection. This changes inventory metadata only. */
  @Post('links')
  createLink(@Body() body: unknown, @Req() request: Request) {
    const input = parseInputObject(body, LINK_FIELDS, ['sourceDeviceId', 'targetDeviceId']);
    return this.topology.createLink(input, this.actor(request));
  }

  @Delete('links/:id')
  deleteLink(@Param('id') id: string, @Req() request: Request) {
    return this.topology.deleteLink(id, this.actor(request));
  }
}
