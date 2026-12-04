import { Body, Controller, ForbiddenException, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { SessionGuard } from './session.guard';
import { parseInputObject } from '../common/input-validation';

const COOKIE = 'hf_session';
const secureCookie = process.env.HYPERFAMILY_COOKIE_SECURE === 'true' ||
  (process.env.HYPERFAMILY_COOKIE_SECURE !== 'false' && process.env.NODE_ENV === 'production');
const cookieOptions = { httpOnly: true, sameSite: 'strict' as const, secure: secureCookie, path: '/', maxAge: 12 * 60 * 60 * 1000 };
const AUTH_FIELDS = ['username', 'password'] as const;

@Controller('api/v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get('bootstrap-status')
  status() { return this.auth.bootstrapStatus(); }

  @Post('bootstrap')
  async bootstrap(@Req() request: Request, @Body() rawBody: unknown, @Res({ passthrough: true }) response: Response) {
    this.assertSameOrigin(request);
    const body = parseInputObject(rawBody, AUTH_FIELDS, AUTH_FIELDS);
    this.auth.consumeAuthAttempt('bootstrap', request.socket.remoteAddress ?? request.ip ?? 'unknown');
    const user = await this.auth.bootstrap(body.username as string, body.password as string);
    const session = await this.auth.login(user.username, body.password as string);
    response.cookie(COOKIE, session.token, cookieOptions);
    return { user: session.user, expiresAt: session.expiresAt };
  }

  @Post('login')
  async login(@Req() request: Request, @Body() rawBody: unknown, @Res({ passthrough: true }) response: Response) {
    this.assertSameOrigin(request);
    const body = parseInputObject(rawBody, AUTH_FIELDS, AUTH_FIELDS);
    this.auth.consumeAuthAttempt('login', request.socket.remoteAddress ?? request.ip ?? 'unknown');
    const session = await this.auth.login(body.username as string, body.password as string);
    response.cookie(COOKIE, session.token, cookieOptions);
    return { user: session.user, expiresAt: session.expiresAt };
  }

  @Post('logout')
  @UseGuards(SessionGuard)
  logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    this.assertSameOrigin(request);
    this.auth.logout(request.cookies?.[COOKIE]);
    response.clearCookie(COOKIE, { httpOnly: true, sameSite: 'strict', secure: secureCookie, path: '/' });
    return { success: true };
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me(@Req() request: Request) {
    return (request as Request & { user: { id: string; username: string } }).user;
  }

  private assertSameOrigin(request: Request): void {
    const origin = request.get('origin');
    if (!origin) throw new ForbiddenException('Origin header is required for browser mutations.');
    let suppliedOrigin: string;
    let expectedOrigin: string;
    try {
      suppliedOrigin = new URL(origin).origin;
      expectedOrigin = new URL(`${request.protocol}://${request.get('host')}`).origin;
    } catch {
      throw new ForbiddenException('Invalid request origin.');
    }
    if (suppliedOrigin === 'null' || suppliedOrigin !== expectedOrigin) {
      throw new ForbiddenException('Cross-origin request rejected.');
    }
  }
}
