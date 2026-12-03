import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Database from 'better-sqlite3';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private database?: Database.Database;
  private databaseFilePath?: string;

  get connection(): Database.Database {
    if (!this.database) throw new Error('Database has not been initialized.');
    return this.database;
  }

  get filePath(): string {
    if (!this.databaseFilePath) throw new Error('Database has not been initialized.');
    return this.databaseFilePath;
  }

  onModuleInit(): void {
    const defaultDirectory = process.env.PROGRAMDATA
      ? join(process.env.PROGRAMDATA, 'HyperFamily', 'Infrastructure')
      : join(homedir(), '.hyperfamily', 'infrastructure');
    const databasePath = resolve(process.env.HYPERFAMILY_DATABASE_PATH ?? join(defaultDirectory, 'hyperfamily-web.sqlite'));
    mkdirSync(dirname(databasePath), { recursive: true });

    const db = new Database(databasePath);
    try {
      db.pragma('foreign_keys = ON');
      db.pragma('journal_mode = WAL');
      db.pragma('busy_timeout = 5000');

      const migrationDirectory = resolve(
        process.env.HYPERFAMILY_MIGRATIONS_DIR ?? join(process.cwd(), 'backend', 'db', 'migrations'),
      );
      const migrationFiles = readdirSync(migrationDirectory)
        .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name))
        .sort((left, right) => left.localeCompare(right));

      if (!migrationFiles.includes('0001_core.sql')) {
        throw new Error(`Required database migration 0001_core.sql was not found in ${migrationDirectory}.`);
      }

      for (const fileName of migrationFiles) {
        const version = fileName.slice(0, -'.sql'.length);
        const hasMigrationTable = Boolean(
          db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get(),
        );
        const alreadyApplied = hasMigrationTable
          ? db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(version)
          : undefined;
        if (alreadyApplied) continue;

        const migrationSql = readFileSync(join(migrationDirectory, fileName), 'utf8');
        db.transaction(() => {
          db.exec(migrationSql);
          const migrationTableExists = Boolean(
            db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get(),
          );
          if (!migrationTableExists) {
            throw new Error(`Migration ${version} did not create schema_migrations.`);
          }
          db.prepare('INSERT OR IGNORE INTO schema_migrations(version) VALUES (?)').run(version);
        })();
      }

      const foreignKeys = db.pragma('foreign_keys', { simple: true }) as number;
      if (foreignKeys !== 1) {
        throw new Error('SQLite foreign-key enforcement could not be enabled.');
      }
      this.database = db;
      this.databaseFilePath = databasePath;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  onModuleDestroy(): void {
    this.database?.close();
    this.database = undefined;
    this.databaseFilePath = undefined;
  }
}
