import { Module } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ZodValidationPipe } from './common/zod-validation.pipe';
import { ConfigModule } from './config/config.module';
import { AccessModule } from './access/access.module';
import { ActivityModule } from './activity/activity.module';
import { AuthModule } from './auth/auth.module';
import { CommonModule } from './common/common.module';
import { RedisModule } from './redis/redis.module';
import { HealthModule } from './health/health.module';
import { MonitoringModule } from './monitoring/monitoring.module';
import { AttendanceModule } from './attendance/attendance.module';
import { FinanceModule } from './finance/finance.module';
import { PayrollModule } from './payroll/payroll.module';
import { OrgModule } from './org/org.module';
import { PeopleModule } from './people/people.module';
import { PerformanceModule } from './performance/performance.module';
import { BillingModule } from './billing/billing.module';
import { CommsModule } from './comms/comms.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ModuleSettingsModule } from './settings/module-settings.module';
import { PrismaModule } from './prisma/prisma.module';
import { SettingsModule } from './settings/settings.module';
import { SalesModule } from './sales/sales.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { TasksModule } from './tasks/tasks.module';

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    RedisModule,
    CommonModule,
    SettingsModule,
    ScheduleModule.forRoot(),
    AccessModule,
    AuthModule,
    HealthModule,
    MonitoringModule,
    OrgModule,
    PeopleModule,
    ActivityModule,
    TasksModule,
    PerformanceModule,
    AttendanceModule,
    FinanceModule,
    PayrollModule,
    // Cycle 3: shared notifications and module settings, Module 13 (billing) and Module 14 (communication).
    ModuleSettingsModule,
    NotificationsModule,
    BillingModule,
    CommsModule,
    // Module 15 (sales and CRM).
    SalesModule,
    // Module 16 (sales tool integrations).
    IntegrationsModule,
  ],
  providers: [{ provide: APP_PIPE, useClass: ZodValidationPipe }],
})
export class AppModule {}
