'use strict';
/**
 * Windows endpoint agents: enrollment, authentication, heartbeats, version
 * comparison and centrally requested work.
 *
 * The suite exercises the central side of the agent protocol against a fresh
 * database: a token is issued, exchanged, replayed against a revoked token,
 * and every agent route is proven to require the agent's own bearer. The
 * domain selection for the GIG and OKCS administrative accounts and the
 * online/offline and update-availability decisions are pure functions and are
 * asserted directly. No Windows domain or physical client exists here; the
 * .NET agent itself is compiled by the Windows CI workflow.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

function freshDatabase() {
  const directory = mkdtempSync(join(tmpdir(), 'hyperfamily-agents-'));
  const previousPath = process.env.HYPERFAMILY_DATABASE_PATH;
  process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'hyperfamily-web.sqlite');
  process.env.HYPERFAMILY_MIGRATIONS_DIR = join(__dirname, '..', 'backend', 'db', 'migrations');
  const { DatabaseService } = require('../backend-dist/database/database.service');
  const db = new DatabaseService();
  db.onModuleInit();
  db.connection.prepare('INSERT INTO app_users (id, username, password_hash) VALUES (?, ?, ?)')
    .run('actor-1', 'admin', 'hash');
  return {
    db,
    cleanup: () => {
      try { db.onModuleDestroy(); } catch { /* already closed */ }
      if (previousPath === undefined) delete process.env.HYPERFAMILY_DATABASE_PATH;
      else process.env.HYPERFAMILY_DATABASE_PATH = previousPath;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try { rmSync(directory, { recursive: true, force: true }); return; } catch { /* retry */ }
      }
    },
  };
}

function serviceOf(db) {
  const { AgentsService } = require('../backend-dist/agents/agents.service');
  return new AgentsService(db);
}

test('domain selection maps each directory to its own configured account', () => {
  const { environmentFromDomain } = require('../backend-dist/agents/agents.service');
  assert.equal(environmentFromDomain('GIG'), 'gig');
  assert.equal(environmentFromDomain('gig'), 'gig');
  assert.equal(environmentFromDomain('GIG.LOCAL'), 'gig');
  assert.equal(environmentFromDomain('OKCS'), 'okcs');
  assert.equal(environmentFromDomain('okcs.local'), 'okcs');
  // Unknown directories are never guessed: the agent falls back to local context.
  assert.equal(environmentFromDomain('WORKGROUP'), '');
  assert.equal(environmentFromDomain(''), '');
  assert.equal(environmentFromDomain(null), '');
  // The two domains are distinct even case-insensitively: no trust is assumed.
  assert.notEqual(environmentFromDomain('GIG'), environmentFromDomain('OKCS'));
});

test('liveness and update-availability decisions are exact', () => {
  const { agentOnline, shouldOfferUpdate, ONLINE_WINDOW_MS } = require('../backend-dist/agents/agents.service');
  const now = Date.parse('2026-12-19T12:00:00.000Z');
  assert.equal(agentOnline(null, now), false);
  assert.equal(agentOnline(undefined, now), false);
  assert.equal(agentOnline('not-a-date', now), false);
  assert.equal(agentOnline(new Date(now - 30_000).toISOString(), now), true);
  assert.equal(agentOnline(new Date(now - ONLINE_WINDOW_MS).toISOString(), now), true);
  assert.equal(agentOnline(new Date(now - ONLINE_WINDOW_MS - 1).toISOString(), now), false);

  assert.equal(shouldOfferUpdate('1.1.14', '1.1.14'), false);
  assert.equal(shouldOfferUpdate('1.1.13', '1.1.14'), true);
  assert.equal(shouldOfferUpdate('1.1.14', '1.1.14-develop.1'), true);
  // No version on either side is "no information", never "update available".
  assert.equal(shouldOfferUpdate('', '1.1.14'), false);
  assert.equal(shouldOfferUpdate('1.1.14', ''), false);
});

test('enrollment exchanges a valid token exactly as designed and audits it', () => {
  const fixture = freshDatabase();
  try {
    const service = serviceOf(fixture.db);
    const issued = service.createEnrollmentToken('actor-1', 'till counter 1');
    assert.ok(issued.token.startsWith('hf-enroll-'), 'plaintext token is returned once');
    assert.ok(Date.parse(issued.expiresAt) > Date.now());

    // The stored row is a hash, never the plaintext.
    const stored = fixture.db.connection.prepare('SELECT token_hash FROM agent_enroll_tokens').get();
    assert.notEqual(stored.token_hash, issued.token);
    assert.equal(stored.token_hash.length, 64);

    const enrolled = service.enroll({
      token: issued.token,
      hostname: 'POS-01',
      agentVersion: '1.1.14',
      osVersion: 'Windows 11 IoT',
      domain: 'GIG',
    });
    assert.ok(enrolled.agentId);
    assert.ok(enrolled.agentToken.startsWith('hf_agent_'));
    assert.ok(enrolled.centralVersion);

    const agents = service.listAgents();
    assert.equal(agents.length, 1);
    assert.equal(agents[0].hostname, 'POS-01');
    assert.equal(agents[0].environment, 'gig');
    assert.equal(agents[0].online, false);

    // The enrollment is audited without carrying either token.
    const audit = fixture.db.connection.prepare("SELECT details_json FROM audit_events WHERE action='agent.enrolled'").get();
    assert.ok(audit);
    assert.ok(!audit.details_json.includes(issued.token));
    assert.ok(!audit.details_json.includes(enrolled.agentToken));
  } finally {
    fixture.cleanup();
  }
});

test('expired, revoked and unknown enrollment tokens are refused', () => {
  const fixture = freshDatabase();
  try {
    const service = serviceOf(fixture.db);
    assert.throws(() => service.enroll({ token: 'hf-enroll-madeup', hostname: 'X' }), /unknown, expired or revoked/);
    assert.throws(() => service.enroll({ token: 'nope', hostname: 'X' }), /not valid/);
    assert.throws(() => service.enroll({ token: 'hf-enroll-' + 'a'.repeat(32), hostname: '' }), /hostname/);

    const revoked = service.createEnrollmentToken('actor-1', 'doomed');
    service.revokeEnrollmentToken(
      fixture.db.connection.prepare('SELECT id FROM agent_enroll_tokens WHERE label = ?').get('doomed').id,
    );
    assert.throws(() => service.enroll({ token: revoked.token, hostname: 'X' }), /unknown, expired or revoked/);

    const expired = service.createEnrollmentToken('actor-1', 'stale');
    fixture.db.connection
      .prepare('UPDATE agent_enroll_tokens SET expires_at = ? WHERE label = ?')
      .run(new Date(Date.now() - 1000).toISOString(), 'stale');
    assert.throws(() => service.enroll({ token: expired.token, hostname: 'X' }), /unknown, expired or revoked/);
    assert.throws(() => service.revokeEnrollmentToken('missing-id'), /not found/);
  } finally {
    fixture.cleanup();
  }
});

test('agent routes authenticate with the agent bearer and nothing else', () => {
  const fixture = freshDatabase();
  try {
    const service = serviceOf(fixture.db);
    const token = service.createEnrollmentToken('actor-1', '').token;
    const enrolled = service.enroll({ token, hostname: 'POS-02', agentVersion: '1.0.0', osVersion: 'Windows 10', domain: 'OKCS' });

    assert.ok(service.authenticate(enrolled.agentId, enrolled.agentToken));
    assert.equal(service.authenticate(enrolled.agentId, 'hf_agent_' + '0'.repeat(64)), null, 'wrong token');
    assert.equal(service.authenticate('missing-agent', enrolled.agentToken), null, 'wrong id');
    assert.equal(service.authenticate(enrolled.agentId, undefined), null, 'no token');
    // A session cookie value or an enrollment token is not an agent credential.
    assert.equal(service.authenticate(enrolled.agentId, token), null);
  } finally {
    fixture.cleanup();
  }
});

test('heartbeats record liveness and report the version comparison', () => {
  const fixture = freshDatabase();
  try {
    const service = serviceOf(fixture.db);
    const token = service.createEnrollmentToken('actor-1', '').token;
    const enrolled = service.enroll({ token, hostname: 'POS-03', agentVersion: '9.9.9', osVersion: 'Windows 11', domain: 'GIG' });

    const answer = service.heartbeat(enrolled.agentId, { agentVersion: '9.9.9', osVersion: 'Windows 11', domain: 'GIG' });
    assert.equal(answer.ok, true);
    assert.equal(typeof answer.centralVersion, 'string');
    assert.equal(answer.updateAvailable, answer.centralVersion !== '9.9.9');

    const listed = service.listAgents()[0];
    assert.equal(listed.online, true, 'a fresh heartbeat is online');
    assert.equal(listed.agentVersion, '9.9.9');
    assert.equal(listed.updateAvailable, answer.updateAvailable);
    // An empty heartbeat field never erases what is already known.
    service.heartbeat(enrolled.agentId, {});
    const after = service.listAgents()[0];
    assert.equal(after.agentVersion, '9.9.9');
    assert.equal(after.osVersion, 'Windows 11');
  } finally {
    fixture.cleanup();
  }
});

test('centrally requested work is queued, delivered once and answered once', () => {
  const fixture = freshDatabase();
  try {
    const service = serviceOf(fixture.db);
    const token = service.createEnrollmentToken('actor-1', '').token;
    const enrolled = service.enroll({ token, hostname: 'POS-04', agentVersion: '1.0.0', osVersion: '', domain: '' });

    assert.throws(() => service.enqueue(enrolled.agentId, 'run-shell'), /kind must be one of/);
    assert.throws(() => service.enqueue('missing', 'check-update'), /not found/);

    const queued = service.enqueue(enrolled.agentId, 'collect-diagnostics');
    assert.equal(queued.kind, 'collect-diagnostics');
    service.enqueue(enrolled.agentId, 'check-update');
    assert.equal(service.pollRequests(enrolled.agentId).length, 2);
    assert.equal(service.pollRequests('missing-agent').length, 0);

    const [first] = service.pollRequests(enrolled.agentId);
    service.completeRequest(enrolled.agentId, first.id, { diskFreeGb: 42 });
    // Answered work disappears from the queue and can never be answered twice.
    const remaining = service.pollRequests(enrolled.agentId);
    assert.equal(remaining.length, 1);
    assert.notEqual(remaining[0].id, first.id);
    assert.throws(() => service.completeRequest(enrolled.agentId, first.id, {}), /not found or is already completed/);
    assert.throws(() => service.completeRequest(enrolled.agentId, 'missing-request', {}), /not found or is already completed/);

    const listed = service.listAgents()[0];
    assert.equal(listed.pendingRequests, 1);
    assert.equal(listed.lastResult.kind, 'collect-diagnostics');
    assert.deepEqual(listed.lastResult.result, { diskFreeGb: 42 });

    // Revoking the agent removes its identity; the bearer stops working.
    service.revokeAgent(enrolled.agentId);
    assert.equal(service.authenticate(enrolled.agentId, enrolled.agentToken), null);
    assert.throws(() => service.revokeAgent('missing'), /not found/);
  } finally {
    fixture.cleanup();
  }
});
