import { Module } from '@nestjs/common';
import { MonitoringModule } from '../monitoring/monitoring.module';
import { HealthDetailsController } from './health-details.controller';
import { HealthDetailsService } from './health-details.service';
import { HealthController } from './health.controller';

@Module({
  imports: [MonitoringModule],
  controllers: [HealthController, HealthDetailsController],
  providers: [HealthDetailsService],
})
export class HealthModule {}
