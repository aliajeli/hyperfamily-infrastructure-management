import { Injectable, UnauthorizedException, ConflictException, BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import * as argon2 from 'argon2';
import { DatabaseService } from '../database/database.service';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

@Injectable()
export class AuthService {
  constructor(private readonly db: DatabaseService) {}

  consumeAuthAttempt(scope: 'login' | 'bootstrap', remoteAddress: string): void {
    const limits = {
      login: { limit: 5, windowMs: 15 * 60 * 1000 },
      bootstrap: { limit: 5, windowMs: 60 * 60 * 1000 },
    } as const;
    const policy = limits[scope];
    const normalizedAddress = (remoteAddress || 'unknown')
      .trim()
      .toLowerCase()
      .replace(/^::ffff:/, '') || 'unknown';
    const bucketKey = createHash('sha256')
      .update(`${scope}\u0000${normalizedAddress}`)
      .digest('hex');
    const now = Date.now();

    const consume = this.db.connection.transaction(() => {
      // Keep the table bounded without ever storing the source IP itself.
      this.db.connection.prepare(
        'DELETE FROM auth_rate_limits WHERE window_started_at < ?'
      ).run(now - 24 * 60 * 60 * 1000);

      const current = this.db.connection.prepare(
        'SELECT window_started_at, attempt_count FROM auth_rate_limits WHERE bucket_key = ?'
      ).get(bucketKey) as { window_started_at: number; attempt_count: number } | undefined;

      if (!current || now - current.window_started_at >= policy.windowMs) {
        this.db.connection.prepare(
          `INSERT INTO auth_rate_limits (bucket_key, window_started_at, attempt_count)
           VALUES (?, ?, 1)
           ON CONFLICT(bucket_key) DO UPDATE SET
             window_started_at = excluded.window_started_at,
             attempt_count = 1`
        ).run(bucketKey, now);
        return;
      }

      if (current.attempt_count >= policy.limit) {
        throw new HttpException('Too many authentication attempts. Try again later.', HttpStatus.TOO_MANY_REQUESTS);
      }

      this.db.connection.prepare(
        'UPDATE auth_rate_limits SET attempt_count = attempt_count + 1 WHERE bucket_key = ?'
      ).run(bucketKey);
    });
    // Acquire the SQLite write lock before reading so concurrent requests cannot exceed the limit.
    consume.immediate();
  }

  bootstrapStatus(): { initialized: boolean } {
    const row = this.db.connection.prepare('SELECT COUNT(*) AS count FROM app_users').get() as { count: number };
    return { initialized: row.count > 0 };
  }

  async bootstrap(username: string, password: string): Promise<{ id: string; username: string }> {
    const normalized = username.trim();
    this.validateCredentials(normalized, password);
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    const id = randomUUID();
    try {
      this.db.connection.transaction(() => {
        if (this.bootstrapStatus().initialized) {
          throw new ConflictException('Administrator is already initialized.');
        }
        this.db.connection.prepare(
          "INSERT INTO app_users (id, username, password_hash, password_algorithm) VALUES (?, ?, ?, 'argon2id')"
        ).run(id, normalized, passwordHash);
      })();
    } catch (error) {
      if (this.bootstrapStatus().initialized) throw new ConflictException('Administrator is already initialized.');
      throw error;
    }
    return { id, username: normalized };
  }

  async login(username: string, password: string): Promise<{ token: string; user: { id: string; username: string }; expiresAt: string }> {
    const user = this.db.connection.prepare(
      'SELECT id, username, password_hash, is_active FROM app_users WHERE username = ? COLLATE NOCASE'
    ).get(username.trim()) as { id: string; username: string; password_hash: string; is_active: number } | undefined;
    if (!user || user.is_active !== 1 || !(await argon2.verify(user.password_hash, password))) {
      throw new UnauthorizedException('Invalid username or password.');
    }
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

    // Session creation and last-login tracking must either both commit or both roll back.
    this.db.connection.transaction(() => {
      this.db.connection.prepare(
        'INSERT INTO auth_sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)'
      ).run(randomUUID(), user.id, hashToken(token), expiresAt);
      this.db.connection.prepare("UPDATE app_users SET last_login_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(user.id);
    })();

    return { token, user: { id: user.id, username: user.username }, expiresAt };
  }

  authenticate(token?: string): { id: string; username: string } {
    if (!token) throw new UnauthorizedException();
    const user = this.db.connection.prepare(
      `SELECT u.id, u.username FROM auth_sessions s
       JOIN app_users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.revoked_at IS NULL
         AND s.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         AND u.is_active = 1`
    ).get(hashToken(token)) as { id: string; username: string } | undefined;
    if (!user) throw new UnauthorizedException();
    this.db.connection.prepare("UPDATE auth_sessions SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE token_hash = ?").run(hashToken(token));
    return user;
  }

  logout(token?: string): void {
    if (!token) return;
    this.db.connection.prepare(
      "UPDATE auth_sessions SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE token_hash = ? AND revoked_at IS NULL"
    ).run(hashToken(token));
  }

  private validateCredentials(username: string, password: string): void {
    if (!/^[a-zA-Z0-9._-]{3,64}$/.test(username)) throw new BadRequestException('Username must be 3–64 characters and contain only letters, numbers, dot, underscore or hyphen.');
    if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 128) throw new BadRequestException('Password must be at least 12 characters and no more than 128 bytes.');
  }
}
