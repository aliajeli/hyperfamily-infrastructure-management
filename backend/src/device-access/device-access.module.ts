import { Module } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DeviceAccessController, DeviceAccessLaunchController, DeviceAccessRemoteProxyController } from './device-access.controller';
import { DeviceAccessService } from './device-access.service';
import { RdpGatewayService } from './rdp-gateway.service';
import { RemoteDeviceGatewayService } from './remote-device-gateway.service';

@Module({
  imports: [AuthModule],
  controllers: [DeviceAccessController, DeviceAccessLaunchController, DeviceAccessRemoteProxyController],
  providers: [DeviceAccessService, RdpGatewayService, RemoteDeviceGatewayService],
})
export class DeviceAccessModule {
  constructor(private readonly rdpGateway: RdpGatewayService, private readonly remoteGateway: RemoteDeviceGatewayService) {}

  /** Attach the authenticated RDP websocket bridge to the already-listening HTTP server. */
  attach(app: INestApplication): void {
    this.rdpGateway.attach(app);
    this.remoteGateway.attach(app);
  }
}
