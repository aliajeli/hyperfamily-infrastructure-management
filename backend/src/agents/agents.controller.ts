import { Body, Controller, Delete, Get, Headers, Param, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { SessionGuard } from '../auth/session.guard';
import { parseInputObject } from '../common/input-validation';
import { AgentsService } from './agents.service';

const ENROLL_FIELDS = ['token', 'hostname', 'agentVersion', 'osVersion', 'domain'] as const;
const HEARTBEAT_FIELDS = ['agentVersion', 'osVersion', 'domain'] as const;

const actorOf = (request: Request): string =>
  (request as Request & { user?: { id?: string } }).user?.id ?? '';

/** Read the agent bearer token; agent routes never use cookies or sessions. */
const bearerOf = (headers: Record<string, string | string[] | undefined>): string | undefined => {
  const value = headers.authorization;
  const raw = Array.isArray(value) ? value[0] : value;
  return raw?.startsWith('Bearer ') ? raw.slice(7) : undefined;
};

/**
 * Endpoint agent foundation.
 *
 * Two audiences share this controller and never overlap:
 *   - browser routes carry the session cookie and are guarded by SessionGuard;
 *   - agent routes authenticate with a per-agent bearer token (hashed at rest)
 *     and are reachable only with that header, so a browser session cannot
 *     enroll or heartbeat, and an agent token cannot touch operator routes.
 *
 * The agent only ever *answers*: enroll, heartbeat, poll for centrally
 * requested work, submit a result. It cannot push state, cannot enroll itself
 * without an operator-issued token, and no route here executes anything on the
 * server beyond recording what the agent reported.
 */
@Controller('api/v1/agents')
export class AgentsController {
  constructor(private readonly agents: AgentsService) {}

  /* ------------------------------------------------------ operator (session) */

  @Post('tokens')
  @UseGuards(SessionGuard)
  createToken(@Body() body: unknown, @Req() request: Request) {
    const input = parseInputObject(body ?? {}, ['label']);
    return this.agents.createEnrollmentToken(actorOf(request), input.label);
  }

  @Get('tokens')
  @UseGuards(SessionGuard)
  listTokens() {
    return this.agents.listEnrollmentTokens();
  }

  @Delete('tokens/:id')
  @UseGuards(SessionGuard)
  revokeToken(@Param('id') id: string) {
    this.agents.revokeEnrollmentToken(id);
    return { success: true };
  }

  @Get('list')
  @UseGuards(SessionGuard)
  list() {
    return this.agents.listAgents();
  }

  @Post(':id/requests')
  @UseGuards(SessionGuard)
  enqueue(@Param('id') id: string, @Body() body: unknown) {
    const input = parseInputObject(body ?? {}, ['kind']);
    return this.agents.enqueue(id, input.kind);
  }

  @Delete(':id')
  @UseGuards(SessionGuard)
  revoke(@Param('id') id: string) {
    this.agents.revokeAgent(id);
    return { success: true };
  }

  /* ------------------------------------------------------------ agent (token) */

  /** Long-lived service clients heartbeat and poll continuously; their bearer
   *  tokens are 64 hex characters, so brute force is not the threat model this
   *  throttle covers. Operator routes stay throttled as before. */
  @SkipThrottle()
  @Post('enroll')
  enroll(@Body() body: unknown) {
    const input = parseInputObject(body ?? {}, ENROLL_FIELDS, ['token', 'hostname']);
    return this.agents.enroll(input as Record<string, unknown>);
  }

  @SkipThrottle()
  @Post(':id/heartbeat')
  heartbeat(@Param('id') id: string, @Body() body: unknown, @Headers() headers: Record<string, string | string[] | undefined>) {
    this.requireAgent(id, headers);
    const input = parseInputObject(body ?? {}, HEARTBEAT_FIELDS);
    return this.agents.heartbeat(id, input as Record<string, unknown>);
  }

  @SkipThrottle()
  @Get(':id/requests')
  requests(@Param('id') id: string, @Headers() headers: Record<string, string | string[] | undefined>) {
    this.requireAgent(id, headers);
    return this.agents.pollRequests(id);
  }

  @SkipThrottle()
  @Post(':id/requests/:requestId/result')
  complete(
    @Param('id') id: string,
    @Param('requestId') requestId: string,
    @Body() body: unknown,
    @Headers() headers: Record<string, string | string[] | undefined>,
  ) {
    this.requireAgent(id, headers);
    const input = parseInputObject(body ?? {}, ['result']);
    this.agents.completeRequest(id, requestId, input.result);
    return { success: true };
  }

  /** Bearer check that throws Unauthorized before any agent data is touched. */
  private requireAgent(id: string, headers: Record<string, string | string[] | undefined>): void {
    if (!this.agents.authenticate(id, bearerOf(headers))) {
      throw new UnauthorizedException('Agent authentication failed.');
    }
  }
}
