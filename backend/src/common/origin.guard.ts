import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';

@Injectable()
export class OriginGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method.toUpperCase())) return true;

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
    return true;
  }
}
