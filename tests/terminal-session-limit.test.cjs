'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const directory = mkdtempSync(join(tmpdir(), 'hf-terminal-capacity-'));
process.env.HYPERFAMILY_DATABASE_PATH = join(directory, 'terminal.sqlite');
process.env.HYPERFAMILY_MIGRATIONS_DIR = join(__dirname, '..', 'backend', 'db', 'migrations');

const { DatabaseService } = require('../backend-dist/database/database.service.js');
const { TerminalService } = require('../backend-dist/switch-manager/terminal.service.js');

test.describe('Terminal session capacity', () => {
  let db;
  let service;

  test.before(() => {
    db = new DatabaseService();
    db.onModuleInit();
    service = new TerminalService(db);
  });

  test.after(() => {
    db.onModuleDestroy();
    rmSync(directory, { recursive: true, force: true });
  });

  function runtime(id, status, createdAtMs = 0, calls = {}) {
    return {
      info: {
        id,
        kind: 'ssh',
        title: id,
        protocol: 'ssh',
        host: '127.0.0.1',
        port: 22,
        shell: '',
        status,
        closeReason: '',
        deviceId: null,
        deviceName: '',
        branchName: '',
        ipAddress: '127.0.0.1',
        openedAt: '',
        attached: false,
        createdAtMs,
      },
      scrollback: '',
      log: { end: () => { calls.logEnded = true; } },
      loggedBytes: 0,
      channel: { close: () => { calls.channelClosed = true; } },
      transportClose: () => { calls.transportClosed = true; },
      pty: { kill: () => { calls.ptyKilled = true; } },
      listeners: new Set(),
      lastActivityMs: Date.now(),
      close: () => { calls.closeCalled = true; },
    };
  }

  test.it('closes resources for the oldest inactive session before replacing it', () => {
    service.sessions.clear();
    const calls = {};
    for (let i = 0; i < 24; i += 1) {
      service.sessions.set('old-' + i, runtime('old-' + i, i === 0 ? 'closed' : 'open', i, i === 0 ? calls : {}));
    }

    const fresh = runtime('fresh', 'open', 100);
    service.register(fresh);

    assert.equal(service.sessions.size, 24);
    assert.equal(service.sessions.has('old-0'), false);
    assert.equal(service.sessions.has('fresh'), true);
    assert.equal(calls.channelClosed, true);
    assert.equal(calls.transportClosed, true);
    assert.equal(calls.ptyKilled, true);
    assert.equal(calls.logEnded, true);
  });

  test.it('rejects a 25th active session and closes the unregistered resources', () => {
    service.sessions.clear();
    for (let i = 0; i < 24; i += 1) {
      service.sessions.set('active-' + i, runtime('active-' + i, 'open', i));
    }

    const calls = {};
    const rejected = runtime('rejected', 'starting', 100, calls);
    assert.throws(() => service.register(rejected), /24-session limit/i);
    assert.equal(service.sessions.size, 24);
    assert.equal(service.sessions.has('rejected'), false);
    assert.equal(rejected.info.status, 'failed');
    assert.equal(calls.channelClosed, true);
    assert.equal(calls.transportClosed, true);
    assert.equal(calls.ptyKilled, true);
    assert.equal(calls.logEnded, true);
  });

  test.afterEach(() => {
    service.sessions.clear();
  });
});