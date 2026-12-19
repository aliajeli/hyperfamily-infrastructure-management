import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseService } from '../database/database.service';

type Input = Record<string, unknown>;

/** Agent bearer tokens are hashed at rest; plaintext exists only in the enroll response. */
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Enrollment tokens stay valid for a day: long enough to roll out, short enough to forget. */
export const ENROLL_TTL_MS = 24 * 60 * 60 * 1000;
/** An agent that has not checked in for three heartbeat intervals is offline. */
export const ONLINE_WINDOW_MS = 90_000;
/** The kinds of work an agent may be asked to do. Nothing else is dispatchable. */
export const REQUEST_KINDS = ['collect-diagnostics', 'check-update'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

/**
 * Which configured administrative account a client belongs to.
 *
 * The GIG and OKCS domains are separate directories with no assumed trust
 * relationship: a machine reports its own domain, and the agent selects the
 * matching configured account — never the other domain's, never a guess.
 * An unrecognised domain returns empty so the caller falls back to the
 * machine's local context instead of authenticating somewhere unexpected.
 */
export function environmentFromDomain(domain: string): 'gig' | 'okcs' | '' {
  // The NetBIOS label decides: a machine may report `GIG` or `GIG.LOCAL`, and
  // both mean the GIG directory. Anything else stays unclassified.
  const label = String(domain ?? '').trim().toUpperCase().split('.')[0].replace(/\\+$/, '');
  if (label === 'GIG') return 'gig';
  if (label === 'OKCS') return 'okcs';
  return '';
}

/** Whether a heartbeat timestamp still counts as online. */
export function agentOnline(lastSeenAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastSeenAt) return false;
  const seen = Date.parse(lastSeenAt);
  return Number.isFinite(seen) && now - seen <= ONLINE_WINDOW_MS;
}

/**
 * Version comparison for update reporting.
 *
 * The agent ships versioned with the platform, so any difference from the
 * central application version means the client runs another build and is
 * flagged for attention. Comparison is exact and case-safe: there is no
 * ordering to guess between two independently tagged builds.
 */
export function shouldOfferUpdate(agentVersion: string, centralVersion: string): boolean {
  const left = String(agentVersion ?? '').trim().toLowerCase();
  const right = String(centralVersion ?? '').trim().toLowerCase();
  if (!left || !right) return false;
  return left !== right;
}

/** The platform version this central application runs (package.json beside the process). */
export function centralVersion(): string {
  try {
    const file = join(process.cwd(), 'package.json');
    if (!existsSync(file)) return 'unknown';
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version?: string };
    return parsed.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

@Injectable()
export class AgentsService {
  constructor(private readonly db: DatabaseService) {}

  /** Issue an enrollment token. The plaintext is returned once and never stored. */
  createEnrollmentToken(actorId: string, label: unknown): { token: string; expiresAt: string; label: string } {
    const tokenLabel = String(label ?? '').trim().slice(0, 80);
    const token = 'hf-enroll-' + randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + ENROLL_TTL_MS).toISOString();
    this.db.connection
      .prepare('INSERT INTO agent_enroll_tokens (id, token_hash, label, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?)')
      .run(randomUUID(), hashToken(token), tokenLabel, actorId, new Date().toISOString(), expiresAt);
    return { token, expiresAt, label: tokenLabel };
  }

  listEnrollmentTokens(): { id: string; label: string; createdAt: string; expiresAt: string; revokedAt: string | null; active: boolean }[] {
    const now = Date.now();
    const rows = this.db.connection
      .prepare('SELECT id, label, created_at, expires_at, revoked_at FROM agent_enroll_tokens ORDER BY created_at DESC')
      .all() as { id: string; label: string; created_at: string; expires_at: string; revoked_at: string | null }[];
    return rows.map((row) => ({
      id: row.id,
      label: row.label,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      active: !row.revoked_at && Date.parse(row.expires_at) > now,
    }));
  }

  revokeEnrollmentToken(id: string): void {
    const result = this.db.connection
      .prepare('UPDATE agent_enroll_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), id);
    if (!result.changes) throw new NotFoundException('Enrollment token not found or already revoked.');
  }

  /**
   * Exchange a valid enrollment token for an agent identity. The token stays
   * usable until it expires (one rollout covers a whole till counter), and
   * every exchange is audited with the hostname it produced.
   */
  enroll(input: Input): { agentId: string; agentToken: string; centralVersion: string } {
    const token = String(input.token ?? '');
    const hostname = String(input.hostname ?? '').trim().slice(0, 120);
    const agentVersion = String(input.agentVersion ?? '').trim().slice(0, 40);
    const osVersion = String(input.osVersion ?? '').trim().slice(0, 200);
    const domain = String(input.domain ?? '').trim().slice(0, 120);
    if (!token.startsWith('hf-enroll-') || token.length > 120) throw new BadRequestException('Enrollment token is not valid.');
    if (!hostname) throw new BadRequestException('hostname is required.');

    const row = this.db.connection
      .prepare('SELECT id, expires_at, revoked_at FROM agent_enroll_tokens WHERE token_hash = ?')
      .get(hashToken(token)) as { id: string; expires_at: string; revoked_at: string | null } | undefined;
    if (!row || row.revoked_at || Date.parse(row.expires_at) <= Date.now()) {
      throw new BadRequestException('Enrollment token is unknown, expired or revoked.');
    }

    const agentId = randomUUID();
    const agentToken = 'hf_agent_' + randomBytes(32).toString('hex');
    const now = new Date().toISOString();
    this.db.connection.transaction(() => {
      this.db.connection
        .prepare(`INSERT INTO agents (id, token_hash, hostname, agent_version, os_version, domain, environment, created_at)
                  VALUES (?,?,?,?,?,?,?,?)`)
        .run(agentId, hashToken(agentToken), hostname, agentVersion, osVersion, domain, environmentFromDomain(domain), now);
      // Enrollment happens on the agent's own request: there is no signed-in
      // operator to attribute it to, so the actor column stays NULL.
      this.db.connection
        .prepare('INSERT INTO audit_events(id,actor_user_id,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)')
        .run(randomUUID(), null, 'agent.enrolled', 'agent', agentId, JSON.stringify({ hostname, environment: environmentFromDomain(domain) }));
    })();
    return { agentId, agentToken, centralVersion: centralVersion() };
  }

  /** Verify an agent bearer token and return its identity, or null. */
  authenticate(agentId: string, bearer: string | undefined): { id: string; hostname: string } | null {
    if (!bearer || !agentId) return null;
    const row = this.db.connection
      .prepare('SELECT id, hostname FROM agents WHERE id = ? AND token_hash = ?')
      .get(agentId, hashToken(bearer)) as { id: string; hostname: string } | undefined;
    return row ?? null;
  }

  /**
   * One heartbeat: record liveness and answer with the version comparison the
   * agent reports onward. The response carries no secrets and no commands —
   * an agent acts only when it is explicitly asked, never on a timer of its own.
   */
  heartbeat(agentId: string, input: Input): { ok: true; centralVersion: string; updateAvailable: boolean; serverTime: string } {
    const agentVersion = String(input.agentVersion ?? '').trim().slice(0, 40);
    const osVersion = String(input.osVersion ?? '').trim().slice(0, 200);
    const domain = String(input.domain ?? '').trim().slice(0, 120);
    const central = centralVersion();
    const updateAvailable = shouldOfferUpdate(agentVersion, central) ? 1 : 0;
    this.db.connection
      .prepare(`UPDATE agents SET last_seen_at = ?, agent_version = CASE WHEN ? <> '' THEN ? ELSE agent_version END,
                os_version = CASE WHEN ? <> '' THEN ? ELSE os_version END,
                domain = CASE WHEN ? <> '' THEN ? ELSE domain END,
                environment = CASE WHEN ? <> '' THEN ? ELSE environment END,
                update_available = ? WHERE id = ?`)
      .run(
        new Date().toISOString(),
        agentVersion, agentVersion, osVersion, osVersion, domain, domain,
        domain, environmentFromDomain(domain) || '', updateAvailable, agentId,
      );
    return { ok: true, centralVersion: central, updateAvailable: updateAvailable === 1, serverTime: new Date().toISOString() };
  }

  /** Pending centrally requested work for this agent (never more than a page). */
  pollRequests(agentId: string): { id: string; kind: RequestKind; requestedAt: string }[] {
    const rows = this.db.connection
      .prepare('SELECT id, kind, requested_at FROM agent_requests WHERE agent_id = ? AND completed_at IS NULL ORDER BY requested_at ASC LIMIT 10')
      .all(agentId) as { id: string; kind: string; requested_at: string }[];
    return rows.map((row) => ({ id: row.id, kind: row.kind as RequestKind, requestedAt: row.requested_at }));
  }

  /** An agent answers one requested item; the result is stored for the operator. */
  completeRequest(agentId: string, requestId: string, result: unknown): void {
    const payload = JSON.stringify(result ?? null).slice(0, 16_000);
    const changed = this.db.connection
      .prepare('UPDATE agent_requests SET completed_at = ?, result_json = ? WHERE id = ? AND agent_id = ? AND completed_at IS NULL')
      .run(new Date().toISOString(), payload, requestId, agentId);
    if (!changed.changes) throw new NotFoundException('Request was not found or is already completed.');
  }

  /** Enqueue one allowed kind of work for an agent. */
  enqueue(agentId: string, kind: unknown): { id: string; kind: RequestKind; requestedAt: string } {
    if (!REQUEST_KINDS.includes(kind as RequestKind)) {
      throw new BadRequestException('kind must be one of: ' + REQUEST_KINDS.join(', ') + '.');
    }
    const agent = this.db.connection.prepare('SELECT id FROM agents WHERE id = ?').get(agentId);
    if (!agent) throw new NotFoundException('Agent not found.');
    const id = randomUUID();
    const requestedAt = new Date().toISOString();
    this.db.connection
      .prepare('INSERT INTO agent_requests (id, agent_id, kind, requested_at) VALUES (?,?,?,?)')
      .run(id, agentId, kind, requestedAt);
    return { id, kind: kind as RequestKind, requestedAt };
  }

  /** Every enrolled agent with its liveness and last answers, for Settings. */
  listAgents(): {
    id: string; hostname: string; agentVersion: string; osVersion: string; domain: string;
    environment: string; lastSeenAt: string | null; online: boolean; updateAvailable: boolean;
    createdAt: string; pendingRequests: number; lastResult: unknown;
  }[] {
    const now = Date.now();
    const rows = this.db.connection
      .prepare('SELECT * FROM agents ORDER BY hostname COLLATE NOCASE')
      .all() as Record<string, string | number | null>[];
    return rows.map((row) => {
      const lastSeenAt = (row.last_seen_at as string | null) ?? null;
      const pending = this.db.connection
        .prepare('SELECT COUNT(*) AS count FROM agent_requests WHERE agent_id = ? AND completed_at IS NULL')
        .get(row.id) as { count: number };
      const last = this.db.connection
        .prepare('SELECT kind, completed_at, result_json FROM agent_requests WHERE agent_id = ? AND completed_at IS NOT NULL ORDER BY completed_at DESC LIMIT 1')
        .get(row.id) as { kind: string; completed_at: string; result_json: string | null } | undefined;
      let lastResult: unknown = null;
      if (last) {
        try {
          lastResult = { kind: last.kind, completedAt: last.completed_at, result: JSON.parse(last.result_json ?? 'null') };
        } catch {
          lastResult = { kind: last.kind, completedAt: last.completed_at, result: null };
        }
      }
      return {
        id: String(row.id),
        hostname: String(row.hostname),
        agentVersion: String(row.agent_version ?? ''),
        osVersion: String(row.os_version ?? ''),
        domain: String(row.domain ?? ''),
        environment: String(row.environment ?? ''),
        lastSeenAt,
        online: agentOnline(lastSeenAt, now),
        updateAvailable: Number(row.update_available ?? 0) === 1,
        createdAt: String(row.created_at ?? ''),
        pendingRequests: pending.count,
        lastResult,
      };
    });
  }

  /** Remove an agent; its bearer token stops working on the next request. */
  revokeAgent(id: string): void {
    const changed = this.db.connection.prepare('DELETE FROM agents WHERE id = ?').run(id);
    if (!changed.changes) throw new NotFoundException('Agent not found.');
  }
}
