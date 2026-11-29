import { Global, Module } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { DATABASE } from './database.constants';

@Global()
@Module({
  providers: [
    DatabaseService,
    { provide: DATABASE, useFactory: (service: DatabaseService) => service.connection, inject: [DatabaseService] },
  ],
  exports: [DATABASE, DatabaseService],
})
export class DatabaseModule {}
