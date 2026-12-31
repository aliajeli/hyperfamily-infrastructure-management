import { All, BadRequestException, Body, Controller, Delete, Get, Header, Param, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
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
 @Post('rdp/session')
 @Header('Cache-Control','no-store, no-cache, must-revalidate')
 @Header('Pragma','no-cache')
 startRdpSession(@Body() body:unknown,@Req() req:Request){
  const i=parseInputObject(body,['deviceId']);
  return this.service.startRdpSession(String(i.deviceId??''),actor(req));
 }
 @Get('devices/:id/remote/launch') launchRemoteDesktop(@Param('id') id:string,@Req() req:Request){return this.service.launchRemoteDesktop(id,actor(req));}

 @Get('devices/:id/teamviewer/launch') launchTeamViewer(@Param('id') id:string,@Req() req:Request){return this.service.launchTeamViewer(id,actor(req));}
 @Put('devices/:id') saveDevice(@Param('id') id:string,@Body() body:unknown,@Req() req:Request){const i=parseInputObject(body,['port','credentialId','secure']);return this.service.saveDevice(id,Number(i.port??80),i.credentialId===null||i.credentialId===''?null:String(i.credentialId??''),i.secure===true,actor(req));}
 @Get('credential-types') credentialTypes(){return this.service.credentialTypes();}
 @Put('credential-types/:type') saveCredentialType(@Param('type') type:string,@Body() body:unknown,@Req() req:Request){const i=parseInputObject(body,['credentialId']);return this.service.saveCredentialType(type,i.credentialId===null||i.credentialId===''?null:String(i.credentialId??''),actor(req));}
 @Get('remote/diagnostics/:id')
 @Header('Cache-Control','no-store, no-cache, must-revalidate')
 remoteDiagnosticReport(@Param('id') id:string,@Req() req:Request){return this.service.remoteDiagnosticReport(id,actor(req));}
 @Post('remote/diagnostics/:id')
 @Header('Cache-Control','no-store, no-cache, must-revalidate')
 recordRemoteDiagnostic(@Param('id') id:string,@Body() body:unknown,@Req() req:Request){
  const input=parseInputObject(body,['source','event','severity','method','url','targetUrl','statusCode','code','message','details']);
  return this.service.recordRemoteDiagnostic(id,actor(req),input);
 }
 @Post('remote/session') startRemoteSession(@Body() body:unknown,@Req() req:Request,@Res({passthrough:true}) res:Response){
  const i=parseInputObject(body,['targetType','targetId']);
  const result=this.service.startRemoteSession(String(i.targetType??'') as 'ilo'|'device',String(i.targetId??''),actor(req));
  const isHttps=req.secure||req.get('x-forwarded-proto')==='https';
  res.cookie('hf_remote_session',result.token,{httpOnly:true,sameSite:'strict',secure:isHttps,path:'/api/v1/device-access/remote/content',maxAge:20*60*1000});
  return {url:result.url,deviceName:result.deviceName,expiresAt:result.expiresAt,diagnosticId:result.diagnosticId};
 }
 @Get('devices/:id/launch') launch(@Param('id') id:string,@Req() req:Request){return this.service.launch(id,actor(req));}
 @Get('credentials') credentials(){return this.service.credentials();}
 @Post('credentials') createCredential(@Body() body:unknown,@Req() req:Request){return this.service.createCredential(parseInputObject(body,['name','username','password','domain']),actor(req));}
 @Put('credentials/:id') updateCredential(@Param('id') id:string,@Body() body:unknown,@Req() req:Request){return this.service.updateCredential(id,parseInputObject(body,['name','username','password','domain']),actor(req));}
 @Delete('credentials/:id') deleteCredential(@Param('id') id:string,@Req() req:Request){return this.service.deleteCredential(id,actor(req));}
}


/** Sandboxed, same-origin reverse proxy for browser-based device management. */
@Controller('api/v1/device-access')
export class DeviceAccessRemoteProxyController {
  constructor(private readonly service:DeviceAccessService) {}

  @All('remote/content')
  async content(@Req() req:Request,@Res() res:Response) {
    const origin=req.get('origin')??'';
    const allowedOrigin=origin==='null'||!origin||origin===`${req.protocol}://${req.get('host')}`;
    if(!allowedOrigin){res.status(403).send('Remote content origin rejected.');return;}
    res.setHeader('Vary','Origin');
    res.setHeader('Access-Control-Allow-Origin',origin==='null'?'null':origin||`${req.protocol}://${req.get('host')}`);
    res.setHeader('Access-Control-Allow-Credentials','true');
    res.setHeader('Access-Control-Allow-Methods','GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers',req.get('access-control-request-headers')||'Content-Type, X-Requested-With, Authorization');
    res.setHeader('Access-Control-Max-Age','600');
    if(req.method==='OPTIONS'){res.status(204).end();return;}
    try {
      const token=(typeof req.query.session==='string'?req.query.session:req.cookies?.hf_remote_session)??'';
      const requestedPath=typeof req.query.path==='string'?req.query.path:'/';
      let body:Buffer|undefined;
      if(req.method!=='GET'&&req.method!=='HEAD'){
        const contentType=req.get('content-type')??'';
        if(Buffer.isBuffer(req.body))body=req.body;
        else if(req.body&&typeof req.body==='object'){
          if(contentType.includes('application/json'))body=Buffer.from(JSON.stringify(req.body));
          else {
            const form=new URLSearchParams();
            for(const [key,value] of Object.entries(req.body as Record<string,unknown>)){
              const values=Array.isArray(value)?value:[value];
              for(const item of values)if(item!==undefined&&item!==null)form.append(key,String(item));
            }
            body=Buffer.from(form.toString());
          }
        } else if(typeof req.body==='string')body=Buffer.from(req.body);
      }
      const result=await this.service.proxyRemoteRequest(token,requestedPath,req.method,req.headers as Record<string,string|undefined>,body);
      for(const [key,value] of Object.entries(result.headers))if(value!==undefined)res.setHeader(key,value);
      const appHost=req.get('host')||'localhost';
      const appOrigin=`${req.protocol}://${appHost}`;
      const secure=req.secure||req.get('x-forwarded-proto')==='https';
      const alternateAppOrigin=`${req.protocol==='https'?'http':'https'}://${appHost}`;
      const appOrigins=`${appOrigin} ${alternateAppOrigin}`;
      const wsOrigins=`${secure?'wss':'ws'}://${appHost} ${secure?'ws':'wss'}://${appHost}`;
      res.setHeader('X-Frame-Options','SAMEORIGIN');
      // Sandboxed iframe content has an opaque origin. Explicitly allow only
      // resources and form actions routed back through this HyperFamily host.
      res.setHeader('Content-Security-Policy',`default-src 'none'; base-uri 'none'; object-src 'none'; script-src ${appOrigins} 'unsafe-inline' 'unsafe-eval' data: blob:; style-src ${appOrigins} 'unsafe-inline' data: blob:; img-src ${appOrigins} data: blob:; font-src ${appOrigins} data: blob:; connect-src ${appOrigins} ${wsOrigins} data: blob:; frame-src ${appOrigins} data: blob:; media-src ${appOrigins} data: blob:; worker-src ${appOrigin} blob: data:; form-action ${appOrigins}; frame-ancestors ${appOrigins}`);
      res.status(result.status);
      res.send(result.body);
    } catch(error) {
      const status=Number((error as {status?:number})?.status??500);
      res.status(status>=400&&status<600?status:500).type('text/plain').send(error instanceof Error?error.message:'Remote proxy request failed.');
    }
  }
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
