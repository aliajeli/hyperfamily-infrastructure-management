import { Body, Controller, ForbiddenException, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { SessionGuard } from './session.guard';

const COOKIE = 'hf_session';
const secureCookie = process.env.HYPERFAMILY_COOKIE_SECURE === 'true' ||
  (process.env.HYPERFAMILY_COOKIE_SECURE !== 'false' && process.env.NODE_ENV === 'production');
const cookieOptions = { httpOnly: true, sameSite: 'strict' as const, secure: secureCookie, path: '/', maxAge: 12 * 60 * 60 * 1000 };

@Controller('api/v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get('bootstrap-status')
  status() { return this.auth.bootstrapStatus(); }

  @Post('bootstrap')
  @Throttle({ default: { limit: 5, ttl: 60 * 60 * 1000 } })
  async bootstrap(@Req() request: Request, @Body() body: { username?: string; password?: string }, @Res({ passthrough: true }) response: Response) {
    this.assertSameOrigin(request);
    const user = await this.auth.bootstrap(body.username ?? '', body.password ?? '');
    const session = await this.auth.login(user.username, body.password ?? '');
    response.cookie(COOKIE, session.token, cookieOptions);
    return { user: session.user, expiresAt: session.expiresAt };
  }

  @Post('login')
  @Throttle({ default: { limit: 5, ttl: 15 * 60 * 1000 } })
  async login(@Req() request: Request, @Body() body: { username?: string; password?: string }, @Res({ passthrough: true }) response: Response) {
    this.assertSameOrigin(request);
    const session = await this.auth.login(body.username ?? '', body.password ?? '');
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
