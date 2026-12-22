import { Body, Controller, Delete, Get, Param, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { DeviceAccessService } from './device-access.service';

const actor = (r: Request) => (r as Request & { user?: { id?: string } }).user?.id ?? '';

@Controller('api/v1/device-access') @UseGuards(SessionGuard)
export class DeviceAccessController {
 constructor(private readonly service: DeviceAccessService) {}
 @Get('settings') settings(){ return this.service.settings(); }
 @Get('configure/:app') configure(@Param('app') app:string,@Res() response:Response){const result=this.service.configureApplication(app);return response.redirect(302,result.uri);}
 @Get('devices') devices(){return this.service.devices();}
 @Put('devices/:id/teamviewer') saveTeamViewerId(@Param('id') id:string,@Body() body:unknown,@Req() req:Request){const i=parseInputObject(body,['teamviewerId']);return this.service.saveTeamViewerId(id,String(i.teamviewerId??''),actor(req));}
 @Get('devices/:id/teamviewer/launch') launchTeamViewer(@Param('id') id:string,@Req() req:Request,@Res() response:Response){const result=this.service.launchTeamViewer(id,actor(req));return response.redirect(302,result.uri);}
 @Put('devices/:id') saveDevice(@Param('id') id:string,@Body() body:unknown,@Req() req:Request){const i=parseInputObject(body,['port','credentialId']);return this.service.saveDevice(id,Number(i.port??2121),i.credentialId===null||i.credentialId===''?null:String(i.credentialId??''),actor(req));}
 @Get('devices/:id/launch') launch(@Param('id') id:string,@Req() req:Request,@Res() response:Response){const result=this.service.launch(id,actor(req));return response.redirect(302,result.uri);}
 @Get('credentials') credentials(){return this.service.credentials();}
 @Post('credentials') createCredential(@Body() body:unknown,@Req() req:Request){return this.service.createCredential(parseInputObject(body,['name','username','password','domain']),actor(req));}
 @Put('credentials/:id') updateCredential(@Param('id') id:string,@Body() body:unknown,@Req() req:Request){return this.service.updateCredential(id,parseInputObject(body,['name','username','password','domain']),actor(req));}
 @Delete('credentials/:id') deleteCredential(@Param('id') id:string,@Req() req:Request){return this.service.deleteCredential(id,actor(req));}
}
