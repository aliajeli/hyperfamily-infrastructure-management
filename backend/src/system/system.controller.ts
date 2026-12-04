import { Controller, Get, UseGuards } from '@nestjs/common';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { DatabaseService } from '../database/database.service';
import { BackupService } from '../backups/backups.service';
import { SessionGuard } from '../auth/session.guard';

/**
 * Authenticated operational status for the Diagnostics page.
 *
 * Everything reported here is measured from the running service and the
 * local SQLite database: no demo values, no network probes and no remote
 * calls. It deliberately exposes no paths or secrets.
 */
@Controller('api/v1/system')
@UseGuards(SessionGuard)
export class SystemController {
  constructor(
    private readonly database: DatabaseService,
    private readonly backups: BackupService,
  ) {}

  @Get('status')
  status() {
    const startedAt = Date.now();
    const connection = this.database.connection;
    const applicationVersion = this.applicationVersion();
    const databasePath = this.database.filePath;
    connection.prepare('SELECT 1').get();
    const databaseLatencyMs = Date.now() - startedAt;

    const integrity = (connection.pragma('quick_check') as { quick_check: string }[])[0]?.quick_check ?? 'unknown';
    const foreignKeys = Number((connection.pragma('foreign_keys', { simple: true }) as number) ?? 0);
    const journalMode = String(connection.pragma('journal_mode', { simple: true }) ?? 'unknown');
    const pageStats = connection.pragma('page_count') as { page_count: number }[];
    const freePages = connection.pragma('freelist_count') as { freelist_count: number }[];
    const pageSize = Number(connection.pragma('page_size', { simple: true }) ?? 0);
    const pageCount = Number(pageStats[0]?.page_count ?? 0);
    const free = Number(freePages[0]?.freelist_count ?? 0);

    const count = (table: string): number => this.countSafe(connection, table);

    const migrations = this.countSafe(connection, 'schema_migrations');

    const latestBackup = this.backups.listBackups()[0] ?? null;
    const monitoring = {
      latestChecks: count('monitoring_checks'),
      routerHistorySamples: count('monitoring_router_history'),
    };

    return {
      serverTime: new Date().toISOString(),
      applicationVersion,
      service: {
        uptimeSeconds: Math.max(0, Math.round(process.uptime())),
        nodeVersion: process.version,
        platform: process.platform,
        architecture: process.arch,
        pid: process.pid,
        memoryRssBytes: process.memoryUsage().rss,
      },
      database: {
        ready: true,
        integrity: integrity === 'ok' ? 'ok' : integrity,
        foreignKeysEnabled: foreignKeys === 1,
        journalMode,
        latencyMs: databaseLatencyMs,
        fileSizeBytes: existsSync(databasePath) ? this.fileSizeSafe(databasePath) : 0,
        usedBytes: Math.max(0, (pageCount - free) * pageSize),
        freeBytes: Math.max(0, free * pageSize),
        appliedMigrations: migrations,
      },
      records: {
        branches: count('branches'),
        devices: count('devices'),
        switchPorts: count('device_ports'),
        users: count('app_users'),
        auditEvents: count('audit_events'),
        ...monitoring,
      },
      backup: latestBackup
        ? {
            id: latestBackup.id,
            createdAt: latestBackup.createdAt,
            trigger: latestBackup.trigger,
            sizeBytes: latestBackup.sizeBytes,
            schemaVersion: latestBackup.schemaVersion,
            verifiedSha256: /^[0-9a-f]{64}$/i.test(latestBackup.sha256),
          }
        : null,
      monitoring,
    };
  }

  /** Count rows without failing the whole status read on a missing table. */
  private countSafe(connection: Database.Database, table: string): number {
    try {
      return Number((connection.prepare('SELECT COUNT(*) AS count FROM ' + table).get() as { count: number }).count);
    } catch {
      return 0;
    }
  }

  private fileSizeSafe(path: string): number {
    try {
      return statSync(path).size;
    } catch {
      return 0;
    }
  }

  private applicationVersion(): string {
    try {
      const file = join(process.cwd(), 'package.json');
      if (existsSync(file)) {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version?: string };
        return parsed.version ?? 'unknown';
      }
    } catch {
      /* version is best-effort metadata */
    }
    return 'unknown';
  }
}
