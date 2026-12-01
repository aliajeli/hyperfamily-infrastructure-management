import { Body, Controller, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { MonitoringService } from './monitoring.service';
@Controller('api/v1/monitoring')
@UseGuards(SessionGuard)
export class MonitoringController {
  constructor(private readonly monitoring:MonitoringService){}
  private actor(req:Request){return (req as Request & {user:{id:string}}).user.id;}
  @Get('dashboard') dashboard(@Query('days') days?:string,@Query('after') after?:string){return this.monitoring.getDashboard(days,after);}
  @Get('probe-metrics') probeMetrics(){return this.monitoring.getProbeMetrics();}
  @Get('latest') latest(){return this.monitoring.listLatest();}
  @Get('history-retention') historyRetention(){return this.monitoring.getHistoryRetention();}
  @Put('history-retention') updateHistoryRetention(@Body() body:unknown,@Req() req:Request){const input=parseInputObject(body,['days']);return this.monitoring.updateHistoryRetention(input.days,this.actor(req));}
  @Get('routers/:deviceId/history') routerHistory(@Param('deviceId') deviceId:string,@Query('days') days?:string,@Query('after') after?:string){return this.monitoring.listRouterHistory(deviceId,days,after);}
  @Get('router-schedule') routerSchedule(){return this.monitoring.getRouterSchedule();}
  @Put('router-schedule') updateRouterSchedule(@Body() body:unknown,@Req() req:Request){const input=parseInputObject(body,['enabled','intervalSeconds']);return this.monitoring.updateRouterSchedule(input.enabled,input.intervalSeconds,this.actor(req));}
  @Get('schedule') schedule(){return this.monitoring.getSchedule();}
  @Put('schedule') updateSchedule(@Body() body:unknown,@Req() req:Request){const input=parseInputObject(body,['enabled','intervalSeconds']);return this.monitoring.updateSchedule(input.enabled,input.intervalSeconds,this.actor(req));}
  @Post('check') check(@Body() body:unknown,@Req() req:Request){const input=parseInputObject(body,['deviceIds']);return this.monitoring.checkRegisteredDevices(input.deviceIds,this.actor(req));}
}
