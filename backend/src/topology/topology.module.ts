import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TopologyController } from './topology.controller';
import { TopologyService } from './topology.service';

@Module({
  imports: [AuthModule],
  controllers: [TopologyController],
  providers: [TopologyService],
})
export class TopologyModule {}
