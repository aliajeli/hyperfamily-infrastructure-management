import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';

@Injectable()
export class OriginGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method.toUpperCase())) return true;

    /**
     * Endpoint agents are not browsers.
     *
     * Two agent-facing routes carry no Origin by design: enrollment (a service
     * process presenting an operator-issued enrollment token in the body) and
     * anything authenticated with an agent bearer token (`Authorization:
     * Bearer hf_agent_…`). Neither credential is a cookie, so neither can be
     * replayed by a cross-site request that rides the operator's session — the
     * CSRF risk this guard exists for does not apply to them. Every other
     * mutation, including all operator routes under /agents, still requires a
     * same-origin browser.
     */
    const authorization = request.get('authorization') ?? '';
    const path = request.path ?? request.url;
    const isAgentRoute = path.startsWith('/api/v1/agents/enroll') || authorization.startsWith('Bearer hf_agent_');
    if (isAgentRoute) return true;

    const origin = request.get('origin');
    // Sandboxed management UI iframes intentionally have an opaque Origin.
    // Only the authenticated, session-scoped remote proxy endpoint may use it.
    if (origin === 'null' && path === '/api/v1/device-access/remote/content') return true;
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
