import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BackupsModule } from '../backups/backups.module';
import { SystemController } from './system.controller';

@Module({
  imports: [AuthModule, BackupsModule],
  controllers: [SystemController],
})
export class SystemModule {}
