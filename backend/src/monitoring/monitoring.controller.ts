import { Body, Controller, Get, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { MonitoringService } from './monitoring.service';
@Controller('api/v1/monitoring')
@UseGuards(SessionGuard)
export class MonitoringController {
  constructor(private readonly monitoring:MonitoringService){}
  private actor(req:Request){return (req as Request & {user:{id:string}}).user.id;}
  @Get('latest') latest(){return this.monitoring.listLatest();}
  @Get('schedule') schedule(){return this.monitoring.getSchedule();}
  @Put('schedule') updateSchedule(@Body() body:unknown,@Req() req:Request){const input=parseInputObject(body,['enabled','intervalMinutes'],['enabled']);return this.monitoring.updateSchedule(input.enabled,input.intervalMinutes,this.actor(req));}
  @Post('check') check(@Body() body:unknown,@Req() req:Request){const input=parseInputObject(body,['deviceIds']);return this.monitoring.checkRegisteredDevices(input.deviceIds,this.actor(req));}
}
