import { Controller, Get, Post, Param, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { BackupService } from './backups.service';
import { SessionGuard } from '../auth/session.guard';

@Controller('api/v1/backups')
@UseGuards(SessionGuard)
export class BackupsController {
  constructor(private readonly backups: BackupService) {}

  @Get()
  list() {
    return {
      items: this.backups.listBackups(),
      schedule: this.backups.getSchedule(),
    };
  }

  @Post()
  async create(@Req() request: Request) {
    const user = (request as Request & { user: { id: string } }).user;
    const backup = await this.backups.createBackup(user.id, 'manual');
    return { backup };
  }

  @Get(':id/preview')
  preview(@Param('id') id: string) {
    return this.backups.getBackupPreview(id);
  }

  @Get(':id/download')
  async download(@Param('id') id: string, @Res() response: Response): Promise<void> {
    const file = await this.backups.getVerifiedBackupFile(id);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.download(file.path, file.fileName);
  }
}
