import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DeviceAccessController, DeviceAccessLaunchController, DeviceAccessRemoteProxyController } from './device-access.controller';
import { DeviceAccessService } from './device-access.service';
@Module({ imports: [AuthModule], controllers: [DeviceAccessController, DeviceAccessLaunchController, DeviceAccessRemoteProxyController], providers: [DeviceAccessService] })
export class DeviceAccessModule {}
