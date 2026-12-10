import { Body, Controller, Get, Param, Post, Put, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { SwitchIpBindingsService } from './switch-ip-bindings.service';

/**
 * IP per port: the setting (arp or snmp) and a run of the chosen method.
 *
 * Both live under the device, because the choice belongs to that switch: one switch
 * may route between VLANs and answer SNMP, another may be a dumb switch whose only
 * option is sweeping the subnet from this machine.
 */
const SETTINGS_FIELDS = ['method', 'subnet'] as const;
const RESOLVE_FIELDS = ['method', 'subnet'] as const;

@Controller('api/v1/devices/:deviceId/ip-bindings')
@UseGuards(SessionGuard)
export class SwitchIpBindingsController {
  constructor(private readonly bindings: SwitchIpBindingsService) {}

  /** The stored addresses, so the map can show them without reading the network. */
  @Get()
  list(@Param('deviceId') deviceId: string) {
    return this.bindings.list(deviceId);
  }

  @Get('settings')
  settings(@Param('deviceId') deviceId: string) {
    return this.bindings.settings(deviceId);
  }

  @Put('settings')
  save(@Param('deviceId') deviceId: string, @Body() body: unknown) {
    return this.bindings.saveSettings(deviceId, parseInputObject(body, SETTINGS_FIELDS));
  }

  /** Resolve now, with the operator's chosen method. */
  @Post('resolve')
  resolve(@Param('deviceId') deviceId: string, @Body() body: unknown) {
    return this.bindings.resolve(deviceId, parseInputObject(body, RESOLVE_FIELDS));
  }
}
