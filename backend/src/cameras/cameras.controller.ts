import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { CamerasService } from './cameras.service';

@Controller('api/v1/cameras')
@UseGuards(SessionGuard)
export class CamerasController {
  constructor(private readonly cameras: CamerasService) {}

  @Get('sources')
  sources() {
    return this.cameras.listSources();
  }

  /** Cameras remembered from the last successful probe (survives restarts). */
  @Get('stored')
  stored(@Query('deviceId') deviceId?: string) {
    return this.cameras.listStored(deviceId);
  }

  @Get('sources/:deviceId/probe')
  probe(@Param('deviceId') deviceId: string) {
    return this.cameras.probe(deviceId);
  }

  @Post('probe')
  probeAll() {
    return this.cameras.probeAll();
  }

  /** Test a password before saving it, or re-test the stored one. */
  @Post('sources/:deviceId/test')
  testCredentials(@Param('deviceId') deviceId: string, @Body() body: unknown) {
    const input = parseInputObject(body, ['username', 'password']);
    return this.cameras.testCredentials(deviceId, input.username ? String(input.username) : undefined,
      input.password === undefined ? undefined : String(input.password));
  }

  /** Read-only ISAPI document probe, for when channels do not appear. */
  @Get('sources/:deviceId/diagnose')
  diagnose(@Param('deviceId') deviceId: string) {
    return this.cameras.diagnose(deviceId);
  }

  @Put('sources/:deviceId/credentials')
  saveCredentials(@Param('deviceId') deviceId: string, @Body() body: unknown, @Req() _req: Request) {
    const input = parseInputObject(body, ['username', 'password']);
    return this.cameras.saveCredentials(deviceId, String(input.username ?? ''), String(input.password ?? ''));
  }

  @Delete('sources/:deviceId/credentials')
  clearCredentials(@Param('deviceId') deviceId: string) {
    return this.cameras.clearCredentials(deviceId);
  }
}
