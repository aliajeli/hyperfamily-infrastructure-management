import { Controller, Get, Inject } from '@nestjs/common';
import type Database from 'better-sqlite3';
import { DATABASE } from '../database/database.constants';

@Controller('health')
export class HealthController {
  constructor(@Inject(DATABASE) private readonly database: Database.Database) {}

  @Get()
  getHealth(): { status: 'ok'; database: 'ready' } {
    this.database.prepare('SELECT 1').get();
    return { status: 'ok', database: 'ready' };
  }
}
