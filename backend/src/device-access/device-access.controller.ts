import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Put, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { DeviceAccessService } from './device-access.service';

const actor = (r: Request) => (r as Request & { user?: { id?: string } }).user?.id ?? '';
type UploadedWinboxFile = { originalname: string; buffer: Buffer };

@Controller('api/v1/device-access') @UseGuards(SessionGuard)
export class DeviceAccessController {
 constructor(private readonly service: DeviceAccessService) {}
 @Get('settings') settings(){ return this.service.settings(); }
 @Put('settings') saveSettings(@Body() body:unknown,@Req() req:Request){const i=parseInputObject(body,['winboxPath']);return this.service.saveSettings(String(i.winboxPath??''),actor(req));}
 @Post('winbox')
 @UseInterceptors(FileInterceptor('file',{limits:{fileSize:50*1024*1024}}))
 uploadWinbox(@UploadedFile() file:UploadedWinboxFile|undefined,@Req() req:Request){
  if(!file)throw new BadRequestException('Choose a Winbox executable file.');
  return this.service.uploadWinbox(file,actor(req));
 }
 @Get('devices') devices(){return this.service.devices();}
 @Put('devices/:id') saveDevice(@Param('id') id:string,@Body() body:unknown,@Req() req:Request){const i=parseInputObject(body,['port','credentialId']);return this.service.saveDevice(id,Number(i.port??2121),i.credentialId===null||i.credentialId===''?null:String(i.credentialId??''),actor(req));}
 @Get('devices/:id/launch') launch(@Param('id') id:string,@Res() response:Response){const result=this.service.launch(id);return response.redirect(302,result.uri);}
 @Get('credentials') credentials(){return this.service.credentials();}
 @Post('credentials') createCredential(@Body() body:unknown,@Req() req:Request){return this.service.createCredential(parseInputObject(body,['name','username','password','domain']),actor(req));}
 @Put('credentials/:id') updateCredential(@Param('id') id:string,@Body() body:unknown,@Req() req:Request){return this.service.updateCredential(id,parseInputObject(body,['name','username','password','domain']),actor(req));}
 @Delete('credentials/:id') deleteCredential(@Param('id') id:string,@Req() req:Request){return this.service.deleteCredential(id,actor(req));}
}
