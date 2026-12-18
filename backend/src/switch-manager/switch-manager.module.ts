import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SwitchTablesModule } from '../switch-tables/switch-tables.module';
import { CommandLibrarySeeder } from './command-library.seed';
import { SwitchManagerController, TerminalController } from './switch-manager.controller';
import { SwitchManagerService } from './switch-manager.service';
import { TerminalGateway } from './terminal.gateway';
import { TerminalService } from './terminal.service';
import { SwitchSnmpService } from './snmp.service';

@Module({
  imports: [AuthModule, SwitchTablesModule],
  controllers: [SwitchManagerController, TerminalController],
  providers: [SwitchManagerService, SwitchSnmpService, TerminalService, CommandLibrarySeeder, TerminalGateway],
  exports: [TerminalGateway, SwitchManagerService],
})
export class SwitchManagerModule {
  constructor(private readonly gateway: TerminalGateway) {}

  /**
   * Called by main.ts after `listen` has created the HTTP server: the gateway
   * needs its upgrade event, which does not exist until then. Loading this module
   * in a test therefore needs no server.
   */
  attach(app: import('@nestjs/common').INestApplication): void {
    this.gateway.attach(app);
  }
}
