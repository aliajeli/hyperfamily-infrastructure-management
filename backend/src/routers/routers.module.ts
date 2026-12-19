import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RoutersController } from './routers.controller';
import { RoutersService } from './routers.service';

@Module({ imports: [AuthModule], controllers: [RoutersController], providers: [RoutersService] })
export class RoutersModule {}
