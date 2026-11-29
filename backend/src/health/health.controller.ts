import { Controller, Get } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

@Controller('health')
export class HealthController {
  constructor(private readonly database: DatabaseService) {}

  @Get()
  getHealth(): { status: 'ok'; database: 'ready' } {
    this.database.connection.prepare('SELECT 1').get();
    return { status: 'ok', database: 'ready' };
  }
}
