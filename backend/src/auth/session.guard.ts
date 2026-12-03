import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { AuthService } from './auth.service';

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ cookies?: Record<string, string>; headers: Record<string, string>; user?: unknown }>();
    const token = request.cookies?.hf_session ?? this.readBearer(request.headers.authorization);
    (request as typeof request & { user: unknown }).user = this.auth.authenticate(token);
    return true;
  }
  private readBearer(value?: string): string | undefined {
    return value?.startsWith('Bearer ') ? value.slice(7) : undefined;
  }
}
