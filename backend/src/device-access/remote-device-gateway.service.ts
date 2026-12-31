import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { createHash } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { DatabaseService } from '../database/database.service';
import { isAllowedRemoteDeviceUrl, normalizeRemoteDeviceUrl, remoteDeviceAllowedPorts, remoteDeviceOrigin } from './device-access.service';
import { writeRemoteDiagnostic } from './remote-diagnostics';

const REMOTE_SOCKET_PATH = '/api/v1/device-access/remote/socket';
const MAX_REMOTE_WS_MESSAGE = 8 * 1024 * 1024;
const MAX_PENDING_BYTES = 16 * 1024 * 1024;

type RemoteSessionRow = {
  id:string;
  target_type:'ilo'|'device';
  upstream_ip:string;
  upstream_port:number;
  upstream_secure:number;
  allow_invalid_tls:number;
  cookies_json:string;
  expires_at:number;
};

function parseCookies(value:string):Record<string,string>{
  try {
    const parsed=JSON.parse(value||'{}');
    return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed as Record<string,string>:{};
  } catch {
    return {};
  }
}

function sameOriginOrOpaque(request:IncomingMessage):boolean{
  const origin=request.headers.origin;
  if(origin==='null')return true;
  if(!origin||!request.headers.host)return false;
  try {
    const supplied=new URL(origin);
    const forwarded=String(request.headers['x-forwarded-proto']??'').split(',')[0].trim();
    const protocol=forwarded==='https'?'https:':'http:';
    return supplied.origin===new URL(protocol+'//'+request.headers.host).origin;
  } catch {
    return false;
  }
}

/**
 * WebSocket bridge for embedded iLO/NVR interfaces.
 *
 * The client supplies only a resource path and a short-lived remote-session
 * token. The upstream IP and credential-bound session are loaded from SQLite;
 * the browser cannot turn this endpoint into a general-purpose socket proxy.
 */
@Injectable()
export class RemoteDeviceGatewayService implements OnModuleDestroy {
  private readonly logger=new Logger('RemoteDeviceGateway');
  private server?:WebSocketServer;

  constructor(private readonly db:DatabaseService){}

  private loadSession(token:string):RemoteSessionRow|undefined{
    if(!token||token.length<32||token.length>256)return undefined;
    const tokenHash=createHash('sha256').update(token).digest('hex');
    return this.db.connection.prepare(`
      SELECT id,target_type,upstream_ip,upstream_port,upstream_secure,allow_invalid_tls,cookies_json,expires_at
      FROM device_remote_sessions WHERE token_hash=? AND expires_at>?
    `).get(tokenHash,Math.floor(Date.now()/1000)) as RemoteSessionRow|undefined;
  }

  private diagnose(sessionId:string,event:string,severity:'info'|'warning'|'error',data:Record<string,unknown>={}):void{
    try{writeRemoteDiagnostic(this.db.connection,sessionId,{source:'websocket',event,severity,...data})}
    catch(error){this.logger.warn('Could not write remote diagnostic event: '+(error instanceof Error?error.message:'unknown error'))}
  }

  attach(app:INestApplication):void{
    if(this.server)return;
    const httpServer=app.getHttpServer() as import('node:http').Server;
    const wss=new WebSocketServer({noServer:true,maxPayload:MAX_REMOTE_WS_MESSAGE,perMessageDeflate:false});
    this.server=wss;

    httpServer.on('upgrade',(request:IncomingMessage,socket:Duplex,head:Buffer)=>{
      let requestUrl:URL;
      try {
        requestUrl=new URL(request.url??'/', 'http://'+(request.headers.host??'localhost'));
      } catch {
        socket.destroy();
        return;
      }
      if(requestUrl.pathname!==REMOTE_SOCKET_PATH)return;
      if(!sameOriginOrOpaque(request)){
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }

      const token=requestUrl.searchParams.get('session')??'';
      const rawPath=requestUrl.searchParams.get('path')??'';
      const session=this.loadSession(token);
      if(!session){
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }

      const base=remoteDeviceOrigin(Boolean(session.upstream_secure),session.upstream_ip,Number(session.upstream_port));
      let target:URL;
      try {
        target=normalizeRemoteDeviceUrl(new URL(rawPath,base+'/'),session.upstream_ip,session.target_type==='ilo');
      } catch {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
      const additionalPorts=remoteDeviceAllowedPorts(session.target_type,Number(session.upstream_port)).filter(port=>![80,443,Number(session.upstream_port)].includes(port));
      if(!isAllowedRemoteDeviceUrl(target,session.upstream_ip,Number(session.upstream_port),additionalPorts)){
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }

      target.protocol=target.protocol==='https:'||target.protocol==='wss:'?'wss:':'ws:';
      this.diagnose(session.id,'upstream.connecting','info',{method:'WEBSOCKET',url:rawPath,targetUrl:target.href,details:{configuredPort:Number(session.upstream_port),protocol:target.protocol}});
      const cookies=parseCookies(session.cookies_json);
      const cookieHeader=Object.entries(cookies).map(([key,value])=>key+'='+value).join('; ');
      const origin=target.protocol==='wss:'?'https:':'http:';
      const headers:Record<string,string>={origin:origin+'//'+target.host,referer:origin+'//'+target.host+'/',...(cookieHeader?{cookie:cookieHeader}:{})};
      const userAgent=request.headers['user-agent'];
      if(userAgent)headers['user-agent']=userAgent;
      const requestedProtocols=String(request.headers['sec-websocket-protocol']??'').split(',').map(value=>value.trim()).filter(Boolean);
      const upstream=new WebSocket(target.href,requestedProtocols.length?requestedProtocols:undefined,{
        headers,
        rejectUnauthorized:!Boolean(session.allow_invalid_tls),
        handshakeTimeout:25_000,
        perMessageDeflate:false,
        maxPayload:MAX_REMOTE_WS_MESSAGE,
      });
      let client:WebSocket|null=null;
      socket.once('close',()=>{if(upstream.readyState===WebSocket.OPEN||upstream.readyState===WebSocket.CONNECTING)upstream.terminate()});
      let cleaned=false;
      let pendingBytes=0;
      const pending:Array<{data:Buffer|string;binary:boolean}>=[];
      let expiryTimer:NodeJS.Timeout|undefined;

      const cleanup=(code=1000,reason='Remote session closed')=>{
        if(cleaned)return;
        cleaned=true;
        if(expiryTimer)clearTimeout(expiryTimer);
        if(upstream.readyState===WebSocket.OPEN||upstream.readyState===WebSocket.CONNECTING)upstream.close();
        if(client&&client.readyState===WebSocket.OPEN)client.close(code,reason);
      };

      upstream.once('open',()=>{
        this.diagnose(session.id,'upstream.open','info',{method:'WEBSOCKET',url:rawPath,targetUrl:target.href});
        if(cleaned){upstream.close();return;}
        wss.handleUpgrade(request,socket,head,(browser)=>{
          client=browser;
          browser.on('message',(data,isBinary)=>{
            const chunk=Buffer.isBuffer(data)?data:Array.isArray(data)?Buffer.concat(data):Buffer.from(data as ArrayBuffer);
            if(upstream.readyState===WebSocket.OPEN){
              if(upstream.bufferedAmount>MAX_PENDING_BYTES){cleanup(1013,'Remote device is not accepting data fast enough');return;}
              upstream.send(chunk,{binary:isBinary},error=>{if(error)cleanup(1011,'Upstream WebSocket write failed')});
              return;
            }
            pendingBytes+=chunk.length;
            if(pendingBytes>MAX_PENDING_BYTES){cleanup(1013,'Remote WebSocket connection is not ready');return;}
            pending.push({data:chunk,binary:isBinary});
          });
          browser.on('close',(code,reason)=>cleanup(code||1000,reason.toString()||'Browser disconnected'));
          browser.on('error',error=>{
            this.logger.warn('Browser remote WebSocket error: '+error.message);
            this.diagnose(session.id,'browser.socket_error','error',{method:'WEBSOCKET',url:rawPath,targetUrl:target.href,code:String((error as NodeJS.ErrnoException).code??''),message:error.message});
            cleanup(1011,'Browser WebSocket error');
          });
          browser.on('ping',data=>{if(upstream.readyState===WebSocket.OPEN)upstream.ping(data)});
          browser.on('pong',data=>{if(upstream.readyState===WebSocket.OPEN)upstream.pong(data)});
          expiryTimer=setTimeout(()=>cleanup(1008,'Remote session expired'),Math.max(1000,session.expires_at*1000-Date.now()));
          expiryTimer.unref?.();
          if(upstream.protocol&&browser.readyState===WebSocket.OPEN){
            // Browsers receive the negotiated subprotocol during the HTTP
            // upgrade; the ws server chooses from the offered list below.
          }
        });
      });

      upstream.on('message',(data,isBinary)=>{
        if(!client||client.readyState!==WebSocket.OPEN)return;
        if(client.bufferedAmount>MAX_PENDING_BYTES){cleanup(1013,'Browser is not receiving remote data fast enough');return;}
        client.send(data,{binary:isBinary},error=>{if(error)cleanup(1011,'Browser WebSocket write failed')});
      });
      upstream.on('upgrade',response=>{
        const setCookies=response.headers['set-cookie'];
        if(setCookies){
          for(const row of setCookies){
            const pair=String(row).split(';',1)[0];
            const separator=pair.indexOf('=');
            if(separator>0)cookies[pair.slice(0,separator)]=pair.slice(separator+1);
          }
          this.db.connection.prepare('UPDATE device_remote_sessions SET cookies_json=? WHERE id=?').run(JSON.stringify(cookies),session.id);
        }
      });
      upstream.once('unexpected-response',(_outgoing,response)=>{
        this.logger.warn('Remote device WebSocket returned HTTP '+response.statusCode);
        this.diagnose(session.id,'upstream.handshake_rejected','error',{method:'WEBSOCKET',url:rawPath,targetUrl:target.href,statusCode:Number(response.statusCode??0),message:'Upstream device rejected the WebSocket handshake.'});
        if(!socket.destroyed){
          const status=Number(response.statusCode??502);
          const reason=status===401?'Unauthorized':status===403?'Forbidden':'Bad Gateway';
          socket.write('HTTP/1.1 '+status+' '+reason+'\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
          socket.destroy();
        }
        cleanup(1011,'Remote device rejected the WebSocket request');
      });
      upstream.on('error',error=>{
        this.logger.warn('Remote device WebSocket failed: '+error.message);
        this.diagnose(session.id,'upstream.socket_error','error',{method:'WEBSOCKET',url:rawPath,targetUrl:target.href,code:String((error as NodeJS.ErrnoException).code??''),message:error.message});
        if(client)cleanup(1011,'Remote device WebSocket failed');
        else if(!socket.destroyed){socket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');socket.destroy();}
      });
      upstream.on('open',()=>{
        for(const item of pending){
          if(client?.readyState!==WebSocket.OPEN)break;
          upstream.send(item.data,{binary:item.binary});
        }
        pending.length=0;
        pendingBytes=0;
      });
      upstream.once('close',(code,reason)=>{
        this.diagnose(session.id,'upstream.closed',code===1000?'info':'warning',{
          method:'WEBSOCKET',url:rawPath,targetUrl:target.href,
          details:{closeCode:code,closeReason:reason.toString().slice(0,160)}
        });
        cleanup(code||1000,reason.toString()||'Remote device disconnected');
      });
    });

  }

  onModuleDestroy():void{
    for(const client of this.server?.clients??[])client.terminate();
    this.server?.close();
  }
}
