import { Body, Controller, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { SessionGuard } from './session.guard';

const COOKIE = 'hf_session';
const cookieOptions = { httpOnly: true, sameSite: 'strict' as const, secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 12 * 60 * 60 * 1000 };

@Controller('api/v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get('bootstrap-status')
  status() { return this.auth.bootstrapStatus(); }

  @Post('bootstrap')
  async bootstrap(@Req() request: Request, @Body() body: { username?: string; password?: string }, @Res({ passthrough: true }) response: Response) {
    this.assertSameOrigin(request);
    const user = await this.auth.bootstrap(body.username ?? '', body.password ?? '');
    const session = await this.auth.login(user.username, body.password ?? '');
    response.cookie(COOKIE, session.token, cookieOptions);
    return { user: session.user, expiresAt: session.expiresAt };
  }

  @Post('login')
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
    response.clearCookie(COOKIE, { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/' });
    return { success: true };
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me(@Req() request: Request) {
    return (request as Request & { user: { id: string; username: string } }).user;
  }

  private assertSameOrigin(request: Request): void {
    const origin = request.get('origin');
    if (!origin) return; // Non-browser local clients may omit Origin.
    const expected = `${request.protocol}://${request.get('host')}`;
    if (origin !== expected) {
      const error = new Error('Cross-origin request rejected.');
      Object.assign(error, { status: 403 });
      throw error;
    }
  }
}
