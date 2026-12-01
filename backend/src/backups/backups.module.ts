import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BackupsController } from './backups.controller';
import { BackupService } from './backups.service';

@Module({
  imports: [AuthModule],
  controllers: [BackupsController],
  providers: [BackupService],
  exports: [BackupService],
})
export class BackupsModule {}
