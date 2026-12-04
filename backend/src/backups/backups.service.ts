import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import Database from 'better-sqlite3';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseService } from '../database/database.service';

export type BackupTrigger = 'automatic' | 'manual';

export interface BackupRecord {
  id: string;
  createdAt: string;
  sizeBytes: number;
  sha256: string;
  schemaVersion: string;
  trigger: BackupTrigger;
  recordCounts: {
    branches: number;
    devices: number;
    switchPorts: number;
  };
}

export interface BackupPreview {
  id: string;
  createdAt: string;
  schemaVersion: string;
  integrity: 'ok';
  recordCounts: BackupRecord['recordCounts'];
  branches: Array<{
    id: string; name: string; warehouseId: string; manager: string; managerPhone: string;
    deputy: string; deputyPhone: string; links: [string, string, string];
  }>;
  devices: Array<{
    id: string; branchName: string; parentDeviceName: string | null; type: string; name: string;
    hostname: string; vendor: string; model: string; managementIp: string; macAddress: string;
    managementVlan: number | null; location: string; status: string; notes: string;
  }>;
  switchPorts: Array<{
    id: string; deviceName: string; branchName: string; portNumber: number; name: string;
    status: string; vlanId: number | null; ipAddress: string; details: string; source: string;
  }>;
  truncated: { branches: boolean; devices: boolean; switchPorts: boolean };
}

interface BackupManifest extends BackupRecord {
  format: 'sqlite';
  fileName: string;
}

@Injectable()
export class BackupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupService.name);
  private readonly retentionCount = 30;
  private scheduler?: NodeJS.Timeout;
  private startupCheck?: NodeJS.Timeout;
  private backupInProgress = false;

  constructor(private readonly database: DatabaseService) {}

  onModuleInit(): void {
    // Defer the first snapshot briefly so the service can become ready and an
    // operator can use the manual action without racing startup initialization.
    this.startupCheck = setTimeout(() => {
      void this.ensureScheduledBackup().catch((error: unknown) => {
        this.logger.error('Initial automatic database backup failed.', error instanceof Error ? error.stack : undefined);
      });
    }, 15_000);
    this.startupCheck.unref?.();

    this.scheduler = setInterval(() => {
      void this.ensureScheduledBackup().catch((error: unknown) => {
        this.logger.error('Scheduled database backup failed.', error instanceof Error ? error.stack : undefined);
      });
    }, 15 * 60 * 1000);
    this.scheduler.unref?.();
  }

  onModuleDestroy(): void {
    if (this.startupCheck) clearTimeout(this.startupCheck);
    if (this.scheduler) clearInterval(this.scheduler);
    this.startupCheck = undefined;
    this.scheduler = undefined;
  }

  getSchedule(): { enabled: true; frequency: 'daily'; localTime: '02:00'; retentionCount: number; timeZone: string } {
    return {
      enabled: true,
      frequency: 'daily',
      localTime: '02:00',
      retentionCount: this.retentionCount,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'local',
    };
  }

  listBackups(): BackupRecord[] {
    const directory = this.backupDirectory;
    if (!existsSync(directory)) return [];

    const records: BackupRecord[] = [];
    for (const entry of readdirSync(directory)) {
      if (!entry.endsWith('.json')) continue;
      const manifest = this.readManifest(join(directory, entry));
      if (!manifest || entry !== `${manifest.id}.json`) continue;

      const backupPath = join(directory, manifest.fileName);
      try {
        if (statSync(backupPath).size !== manifest.sizeBytes) continue;
      } catch {
        continue;
      }
      records.push(this.toRecord(manifest));
    }

    return records.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async createBackup(createdByUserId?: string, trigger: BackupTrigger = 'manual'): Promise<BackupRecord> {
    if (this.backupInProgress) {
      throw new ConflictException('A database backup is already in progress.');
    }

    this.backupInProgress = true;
    const directory = this.backupDirectory;
    let tempPath = '';
    let tempManifestPath = '';
    let finalPath = '';
    let finalManifestPath = '';

    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });

      const createdAt = new Date();
      const stamp = createdAt.toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const id = `${stamp.slice(0, 8)}-${stamp.slice(8)}-${randomBytes(4).toString('hex')}`;
      const fileName = `${id}.sqlite`;
      finalPath = join(directory, fileName);
      tempPath = join(directory, `.${id}.${randomUUID()}.tmp`);
      finalManifestPath = join(directory, `${id}.json`);
      tempManifestPath = join(directory, `.${id}.${randomUUID()}.json.tmp`);

      await this.database.connection.backup(tempPath);
      const backupDb = new Database(tempPath, { readonly: true, fileMustExist: true });
      let integrity: string;
      let foreignKeyViolations: unknown[];
      let schemaVersion: string;
      let recordCounts: BackupRecord['recordCounts'];
      try {
        integrity = backupDb.pragma('integrity_check', { simple: true }) as string;
        foreignKeyViolations = backupDb.pragma('foreign_key_check') as unknown[];
        const migration = backupDb.prepare(
          'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1',
        ).get() as { version: string } | undefined;
        if (!migration) throw new Error('The backup does not contain a recognized schema migration.');
        schemaVersion = migration.version;
        recordCounts = {
          branches: (backupDb.prepare('SELECT COUNT(*) AS count FROM branches').get() as { count: number }).count,
          devices: (backupDb.prepare('SELECT COUNT(*) AS count FROM devices').get() as { count: number }).count,
          switchPorts: (backupDb.prepare('SELECT COUNT(*) AS count FROM device_ports').get() as { count: number }).count,
        };
      } finally {
        backupDb.close();
      }

      if (integrity !== 'ok') throw new Error(`SQLite integrity check failed: ${integrity}`);
      if (foreignKeyViolations.length > 0) {
        throw new Error(`SQLite backup contains ${foreignKeyViolations.length} foreign-key violation(s).`);
      }

      const manifest: BackupManifest = {
        id,
        createdAt: createdAt.toISOString(),
        sizeBytes: statSync(tempPath).size,
        sha256: await this.sha256File(tempPath),
        schemaVersion,
        trigger,
        recordCounts,
        format: 'sqlite',
        fileName,
      };

      renameSync(tempPath, finalPath);
      writeFileSync(tempManifestPath, JSON.stringify(manifest, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      renameSync(tempManifestPath, finalManifestPath);

      // Audit is appended after the snapshot, so the snapshot remains a consistent
      // point-in-time copy of the database before the backup operation is recorded.
      try {
        this.database.connection.prepare(
          'INSERT INTO audit_events (id, actor_user_id, action, entity_type, entity_id, details_json) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(
          randomUUID(),
          createdByUserId ?? null,
          'backup.created',
          'backup',
          id,
          JSON.stringify({ trigger, sizeBytes: manifest.sizeBytes, sha256: manifest.sha256 }),
        );
      } catch {
        this.logger.warn(`Backup ${id} was created, but its audit event could not be recorded.`);
      }

      this.pruneOldBackups();
      return this.toRecord(manifest);
    } catch (error) {
      for (const path of [tempPath, tempManifestPath, finalPath, finalManifestPath]) {
        if (!path) continue;
        try {
          if (existsSync(path)) unlinkSync(path);
        } catch {
          // Best-effort cleanup; the failed candidate is never returned as a valid backup.
        }
      }
      throw error;
    } finally {
      this.backupInProgress = false;
    }
  }

  async getVerifiedBackupFile(id: string): Promise<{ path: string; fileName: string }> {
    if (!/^\d{8}-\d{6}-[a-f0-9]{8}$/.test(id)) throw new NotFoundException('Backup was not found.');
    const manifestPath = join(this.backupDirectory, `${id}.json`);
    const manifest = this.readManifest(manifestPath);
    if (!manifest || manifest.id !== id || manifest.fileName !== `${id}.sqlite`) {
      throw new NotFoundException('Backup was not found.');
    }

    const filePath = resolve(this.backupDirectory, manifest.fileName);
    if (dirname(filePath) !== resolve(this.backupDirectory)) {
      throw new NotFoundException('Backup was not found.');
    }

    let actualSize: number;
    try {
      actualSize = statSync(filePath).size;
    } catch {
      throw new NotFoundException('Backup file is missing.');
    }
    if (actualSize !== manifest.sizeBytes) {
      throw new ServiceUnavailableException('Backup size verification failed. The file was not downloaded.');
    }

    const actualHash = await this.sha256File(filePath);
    if (actualHash !== manifest.sha256) {
      throw new ServiceUnavailableException('Backup SHA-256 verification failed. The file was not downloaded.');
    }
    return { path: filePath, fileName: manifest.fileName };
  }

  async getBackupPreview(id: string): Promise<BackupPreview> {
    const file = await this.getVerifiedBackupFile(id);
    const manifest = this.readManifest(join(this.backupDirectory, `${id}.json`));
    if (!manifest || manifest.id !== id) throw new NotFoundException('Backup was not found.');

    const previewLimit = 100;
    let snapshot: Database.Database | undefined;
    try {
      snapshot = new Database(file.path, { readonly: true, fileMustExist: true });
      snapshot.pragma('query_only = ON');

      const integrity = snapshot.pragma('integrity_check', { simple: true }) as string;
      const foreignKeyViolations = snapshot.pragma('foreign_key_check') as unknown[];
      if (integrity !== 'ok' || foreignKeyViolations.length > 0) {
        throw new ServiceUnavailableException('The selected backup failed SQLite integrity validation.');
      }

      const migration = snapshot.prepare(
        'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1',
      ).get() as { version: string } | undefined;
      if (!migration || migration.version !== manifest.schemaVersion) {
        throw new ServiceUnavailableException('The backup schema does not match its verified manifest.');
      }

      const recordCounts = {
        branches: (snapshot.prepare('SELECT COUNT(*) AS count FROM branches').get() as { count: number }).count,
        devices: (snapshot.prepare('SELECT COUNT(*) AS count FROM devices').get() as { count: number }).count,
        switchPorts: (snapshot.prepare('SELECT COUNT(*) AS count FROM device_ports').get() as { count: number }).count,
      };
      if (
        recordCounts.branches !== manifest.recordCounts.branches ||
        recordCounts.devices !== manifest.recordCounts.devices ||
        recordCounts.switchPorts !== manifest.recordCounts.switchPorts
      ) {
        throw new ServiceUnavailableException('The backup inventory counts do not match its verified manifest.');
      }

      const branchRows = snapshot.prepare(`
        SELECT id, name, warehouse_id AS warehouseId, manager_name AS manager,
               manager_phone AS managerPhone, deputy_name AS deputy, deputy_phone AS deputyPhone,
               link_1 AS link1, link_2 AS link2, link_3 AS link3
        FROM branches ORDER BY name, id LIMIT ?
      `).all(previewLimit + 1) as Array<{
        id: string; name: string; warehouseId: string; manager: string; managerPhone: string;
        deputy: string; deputyPhone: string; link1: string; link2: string; link3: string;
      }>;

      const deviceRows = snapshot.prepare(`
        SELECT d.id, d.device_type AS type, d.name, d.hostname, d.vendor, d.model,
               d.management_ip AS managementIp, d.mac_address AS macAddress,
               d.management_vlan AS managementVlan, d.location, d.status, d.notes,
               b.name AS branchName, parent.name AS parentDeviceName
        FROM devices d
        INNER JOIN branches b ON b.id = d.branch_id
        LEFT JOIN devices parent ON parent.id = d.parent_device_id
        ORDER BY b.name, d.device_type, d.name, d.id LIMIT ?
      `).all(previewLimit + 1) as BackupPreview['devices'];

      const portRows = snapshot.prepare(`
        SELECT p.id, d.name AS deviceName, b.name AS branchName,
               p.port_number AS portNumber, p.name, p.status, p.vlan_id AS vlanId,
               p.ip_address AS ipAddress, p.details, p.source
        FROM device_ports p
        INNER JOIN devices d ON d.id = p.device_id
        INNER JOIN branches b ON b.id = d.branch_id
        ORDER BY b.name, d.name, p.port_number, p.id LIMIT ?
      `).all(previewLimit + 1) as BackupPreview['switchPorts'];

      return {
        id: manifest.id,
        createdAt: manifest.createdAt,
        schemaVersion: manifest.schemaVersion,
        integrity: 'ok',
        recordCounts,
        branches: branchRows.slice(0, previewLimit).map((row) => ({
          id: row.id, name: row.name, warehouseId: row.warehouseId, manager: row.manager,
          managerPhone: row.managerPhone, deputy: row.deputy, deputyPhone: row.deputyPhone,
          links: [row.link1, row.link2, row.link3],
        })),
        devices: deviceRows.slice(0, previewLimit),
        switchPorts: portRows.slice(0, previewLimit),
        truncated: {
          branches: branchRows.length > previewLimit,
          devices: deviceRows.length > previewLimit,
          switchPorts: portRows.length > previewLimit,
        },
      };
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ServiceUnavailableException) throw error;
      this.logger.warn(`Could not preview backup ${id}: ${error instanceof Error ? error.message : 'unknown error'}`);
      throw new ServiceUnavailableException('The selected backup could not be opened safely.');
    } finally {
      snapshot?.close();
    }
  }

  private get backupDirectory(): string {
    return resolve(
      process.env.HYPERFAMILY_BACKUP_DIR ?? join(dirname(this.database.filePath), 'backups'),
    );
  }

  private async ensureScheduledBackup(): Promise<void> {
    if (this.backupInProgress) return;
    const backups = this.listBackups();
    const now = new Date();
    const dueAt = new Date(now);
    dueAt.setHours(2, 0, 0, 0);

    const latest = backups[0];
    const due = !latest || (now.getTime() >= dueAt.getTime() && new Date(latest.createdAt).getTime() < dueAt.getTime());
    if (due) await this.createBackup(undefined, 'automatic');
  }

  private readManifest(path: string): BackupManifest | undefined {
    try {
      const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<BackupManifest>;
      if (
        value.format !== 'sqlite' ||
        typeof value.id !== 'string' ||
        !/^\d{8}-\d{6}-[a-f0-9]{8}$/.test(value.id) ||
        value.fileName !== `${value.id}.sqlite` ||
        typeof value.createdAt !== 'string' ||
        !Number.isFinite(Date.parse(value.createdAt)) ||
        !Number.isSafeInteger(value.sizeBytes) ||
        (value.sizeBytes ?? 0) < 1 ||
        typeof value.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(value.sha256) ||
        typeof value.schemaVersion !== 'string' ||
        (value.trigger !== 'manual' && value.trigger !== 'automatic') ||
        !value.recordCounts ||
        !Number.isSafeInteger(value.recordCounts.branches) ||
        !Number.isSafeInteger(value.recordCounts.devices) ||
        !Number.isSafeInteger(value.recordCounts.switchPorts)
      ) return undefined;
      return value as BackupManifest;
    } catch {
      return undefined;
    }
  }

  private toRecord(manifest: BackupManifest): BackupRecord {
    return {
      id: manifest.id,
      createdAt: manifest.createdAt,
      sizeBytes: manifest.sizeBytes,
      sha256: manifest.sha256,
      schemaVersion: manifest.schemaVersion,
      trigger: manifest.trigger,
      recordCounts: manifest.recordCounts,
    };
  }

  private async sha256File(path: string): Promise<string> {
    const hash = createHash('sha256');
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const stream = createReadStream(path);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('error', rejectPromise);
      stream.on('end', resolvePromise);
    });
    return hash.digest('hex');
  }

  private pruneOldBackups(): void {
    const stale = this.listBackups().slice(this.retentionCount);
    for (const backup of stale) {
      const filePath = join(this.backupDirectory, `${backup.id}.sqlite`);
      const manifestPath = join(this.backupDirectory, `${backup.id}.json`);
      try {
        if (existsSync(filePath)) unlinkSync(filePath);
        if (existsSync(manifestPath)) unlinkSync(manifestPath);
      } catch {
        this.logger.warn(`Could not prune expired backup ${backup.id}.`);
      }
    }
  }
}
