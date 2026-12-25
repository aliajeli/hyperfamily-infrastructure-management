import { Body, Controller, Delete, Get, Header, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { DeviceAccessService } from './device-access.service';

const actor = (r: Request) => (r as Request & { user?: { id?: string } }).user?.id ?? '';

@Controller('api/v1/device-access') @UseGuards(SessionGuard)
export class DeviceAccessController {
 constructor(private readonly service: DeviceAccessService) {}
 @Get('settings') settings(){ return this.service.settings(); }
 @Get('configure/:app') configure(@Param('app') app:string){return this.service.configureApplication(app);}
 @Get('devices') devices(){return this.service.devices();}
 @Get('ilos') ilos(){return this.service.ilos();}
 @Put('branches/:branchId/ilo') saveIlo(@Param('branchId') branchId:string,@Body() body:unknown,@Req() req:Request){
  return this.service.saveIlo(branchId,parseInputObject(body,['name','managementIp','esxiVersion','serverModel','credentialId']),actor(req));
 }
 @Get('branches/:branchId/ilo/credentials')
 @Header('Cache-Control','no-store, no-cache, must-revalidate')
 iloCredentials(@Param('branchId') branchId:string,@Req() req:Request){return this.service.iloCredentials(branchId,actor(req));}
 @Get('devices/:id/remote/launch') launchRemoteDesktop(@Param('id') id:string,@Req() req:Request){return this.service.launchRemoteDesktop(id,actor(req));}

 @Get('devices/:id/teamviewer/launch') launchTeamViewer(@Param('id') id:string,@Req() req:Request){return this.service.launchTeamViewer(id,actor(req));}
 @Put('devices/:id') saveDevice(@Param('id') id:string,@Body() body:unknown,@Req() req:Request){const i=parseInputObject(body,['port','credentialId']);return this.service.saveDevice(id,Number(i.port??2121),i.credentialId===null||i.credentialId===''?null:String(i.credentialId??''),actor(req));}
 @Get('devices/:id/launch') launch(@Param('id') id:string,@Req() req:Request){return this.service.launch(id,actor(req));}
 @Get('credentials') credentials(){return this.service.credentials();}
 @Post('credentials') createCredential(@Body() body:unknown,@Req() req:Request){return this.service.createCredential(parseInputObject(body,['name','username','password','domain']),actor(req));}
 @Put('credentials/:id') updateCredential(@Param('id') id:string,@Body() body:unknown,@Req() req:Request){return this.service.updateCredential(id,parseInputObject(body,['name','username','password','domain']),actor(req));}
 @Delete('credentials/:id') deleteCredential(@Param('id') id:string,@Req() req:Request){return this.service.deleteCredential(id,actor(req));}
}

/**
 * One-time loopback redemption endpoint for the native launcher.
 * The 128-bit nonce is the bearer capability; it expires after 90 seconds
 * and is deleted atomically before credentials are returned.
 */
@Controller('api/v1/device-access')
export class DeviceAccessLaunchController {
 constructor(private readonly service: DeviceAccessService) {}
 @Get('launch-credentials/:nonce')
 @Header('Cache-Control', 'no-store, no-cache, must-revalidate')
 launchCredentials(@Param('nonce') nonce: string) {
  return this.service.redeemLaunchCredentials(nonce);
 }
}
