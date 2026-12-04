import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SwitchPortsController } from './switch-ports.controller';
import { SwitchPortsService } from './switch-ports.service';

@Module({
  imports: [AuthModule],
  controllers: [SwitchPortsController],
  providers: [SwitchPortsService],
})
export class SnmpModule {}
