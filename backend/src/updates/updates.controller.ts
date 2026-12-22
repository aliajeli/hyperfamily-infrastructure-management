import { Controller, Get, Post, Query, Sse, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { UpdatesService } from './updates.service';

@Controller('api/v1/updates')
@UseGuards(SessionGuard)
export class UpdatesController {
  constructor(private readonly updates: UpdatesService) {}

  @Get('check')
  check(@Query('channel') channel: string) {
    return this.updates.check(channel);
  }

  @Get('status')
  status() {
    return this.updates.publicStatus();
  }

  @Sse('events')
  events() {
    return this.updates.events();
  }

  @Get('installed')
  installed() {
    return this.updates.installedReleases();
  }

  @Post('download')
  download(@Query('channel') channel: string, @Query('full') full?: string) {
    return this.updates.startDownload(channel, full === '1' || full === 'true');
  }

  @Post('cancel')
  cancel() {
    return this.updates.cancelDownload();
  }

  @Post('install')
  install() {
    return this.updates.startInstall();
  }

  @Post('acknowledge')
  acknowledge() {
    return this.updates.acknowledge();
  }
}
