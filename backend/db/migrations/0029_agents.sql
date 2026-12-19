-- Windows endpoint agents (foundation): one-time enrollment tokens, the
-- enrolled agents themselves and the centrally requested work items an agent
-- may answer. Agent bearer tokens are stored only as SHA-256 hashes; plaintext
-- is returned exactly once at enrollment and never logged or re-displayed.
-- Agents are installed on client and POS machines only, never on this server.
CREATE TABLE agent_enroll_tokens (
 id TEXT PRIMARY KEY,
 token_hash TEXT NOT NULL UNIQUE,
 label TEXT NOT NULL DEFAULT '',
 created_by TEXT,
 created_at TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 revoked_at TEXT
);

CREATE TABLE agents (
 id TEXT PRIMARY KEY,
 token_hash TEXT NOT NULL UNIQUE,
 hostname TEXT NOT NULL,
 agent_version TEXT NOT NULL DEFAULT '',
 os_version TEXT NOT NULL DEFAULT '',
 domain TEXT NOT NULL DEFAULT '',
 environment TEXT NOT NULL DEFAULT '',
 last_seen_at TEXT,
 update_available INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL
);

CREATE TABLE agent_requests (
 id TEXT PRIMARY KEY,
 agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
 kind TEXT NOT NULL,
 requested_at TEXT NOT NULL,
 completed_at TEXT,
 result_json TEXT
);
CREATE INDEX idx_agent_requests_agent ON agent_requests(agent_id, completed_at);
