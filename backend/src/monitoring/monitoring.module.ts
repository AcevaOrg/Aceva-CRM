import { Module } from '@nestjs/common';
import { MetricsService } from './metrics.service';

/** Timing of requests and the facts of this process (see MetricsService). The health module reports them. */
@Module({ providers: [MetricsService], exports: [MetricsService] })
export class MonitoringModule {}
