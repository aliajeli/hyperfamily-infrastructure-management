import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';
import { AuthModule } from './auth/auth.module';
import { InventoryModule } from './inventory/inventory.module';
import { OriginGuard } from './common/origin.guard';
import { SecurityHeadersMiddleware } from './common/security-headers.middleware';
import { UpdatesModule } from './updates/updates.module';
import { BackupsModule } from './backups/backups.module';
import { MonitoringModule } from './monitoring/monitoring.module';
import { SystemModule } from './system/system.module';
import { CamerasModule } from './cameras/cameras.module';
import { SwitchTablesModule } from './switch-tables/switch-tables.module';
import { SwitchManagerModule } from './switch-manager/switch-manager.module';
import { AgentsModule } from './agents/agents.module';
import { DeviceAccessModule } from './device-access/device-access.module';
import { CalendarModule } from './calendar/calendar.module';
import { TopologyModule } from './topology/topology.module';

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    InventoryModule,
    UpdatesModule,
    BackupsModule,
    MonitoringModule,
    SystemModule,
    CamerasModule,
    SwitchTablesModule,
    SwitchManagerModule,
    AgentsModule,
    DeviceAccessModule,
    CalendarModule,
    TopologyModule,
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }]),
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: OriginGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(SecurityHeadersMiddleware).forRoutes('*');
  }
}
