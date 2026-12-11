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
import { AnalysisModule } from './analysis/analysis.module';
import { AuditModule } from './audit/audit.module';
import { BackupModule } from './backup/backup.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { ExportsModule } from './exports/exports.module';
import { SettingsAdminModule } from './settings-admin/settings-admin.module';
import { StatementsModule } from './statements/statements.module';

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
    // Cycle 3: shared module settings and notifications, Module 13 (billing) and Module 14 (communication).
    ModuleSettingsModule,
    NotificationsModule,
    BillingModule,
    CommsModule,
    // Module 15 (sales and CRM).
    SalesModule,
    // Module 16 (sales tool integrations).
    IntegrationsModule,
    // Modules 10 to 12: exports, statements, spreadsheet and graphs, audit, backups, home and settings.
    ExportsModule,
    StatementsModule,
    AnalysisModule,
    AuditModule,
    BackupModule,
    DashboardModule,
    // MUST stay LAST: its generic `GET /settings/:section` would swallow the static `/settings/*` routes of the other
    // modules (finance, work-schedule, office-networks, leave-entitlements, tax-slabs, score-weights, task-sizes) if Nest
    // registered it before them. Routes are matched in the order the modules are registered.
    SettingsAdminModule,
  ],
  providers: [{ provide: APP_PIPE, useClass: ZodValidationPipe }],
})
export class AppModule {}
