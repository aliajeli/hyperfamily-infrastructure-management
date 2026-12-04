import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MonitoringModule } from '../monitoring/monitoring.module';
import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';
import { InventoryMutationService } from './inventory.mutations';

@Module({
  imports: [AuthModule, MonitoringModule],
  controllers: [InventoryController],
  providers: [InventoryService, InventoryMutationService],
})
export class InventoryModule {}
