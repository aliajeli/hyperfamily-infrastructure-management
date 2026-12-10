import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SwitchIpBindingsController } from './switch-ip-bindings.controller';
import { SwitchIpBindingsService } from './switch-ip-bindings.service';
import { SwitchPortsController } from './switch-ports.controller';
import { SwitchPortsService } from './switch-ports.service';

@Module({
  imports: [AuthModule],
  controllers: [SwitchPortsController, SwitchIpBindingsController],
  providers: [SwitchPortsService, SwitchIpBindingsService],
  exports: [SwitchIpBindingsService],
})
export class SwitchTablesModule {}
