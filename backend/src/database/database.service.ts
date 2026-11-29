import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private database?: Database.Database;

  get connection(): Database.Database {
    if (!this.database) throw new Error('Database has not been initialized.');
    return this.database;
  }

  onModuleInit(): void {
    const defaultDirectory = process.env.PROGRAMDATA
      ? join(process.env.PROGRAMDATA, 'HyperFamily', 'Infrastructure')
      : join(homedir(), '.hyperfamily', 'infrastructure');
    const databasePath = resolve(process.env.HYPERFAMILY_DATABASE_PATH ?? join(defaultDirectory, 'hyperfamily-web.sqlite'));
    mkdirSync(dirname(databasePath), { recursive: true });

    const db = new Database(databasePath);
    db.pragma('foreign_keys = ON');
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 5000');

    const migrationPath = resolve(process.env.HYPERFAMILY_MIGRATIONS_DIR ?? join(process.cwd(), 'backend', 'db', 'migrations'), '0001_core.sql');
    const migrationSql = readFileSync(migrationPath, 'utf8');
    db.transaction(() => db.exec(migrationSql))();

    const foreignKeys = db.pragma('foreign_keys', { simple: true }) as number;
    if (foreignKeys !== 1) {
      db.close();
      throw new Error('SQLite foreign-key enforcement could not be enabled.');
    }
    this.database = db;
  }

  onModuleDestroy(): void {
    this.database?.close();
    this.database = undefined;
  }
}
