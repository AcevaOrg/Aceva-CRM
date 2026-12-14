import { Module } from '@nestjs/common';
import { SALES_SETTINGS, SALES_SETTINGS_DEFAULTS, salesSettingsSchema } from '@aceva/contracts';
import { AttendanceModule } from '../attendance/attendance.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrgModule } from '../org/org.module';
import { ModuleSettingsService } from '../settings/module-settings.service';
import { ActivitiesService } from './activities.service';
import { CompaniesService } from './companies.service';
import { DealsService } from './deals.service';
import { DncService } from './dnc.service';
import { DuplicateCheckThrottle } from './duplicate-check-throttle';
import { FollowUpRemindersService } from './follow-up-reminders.service';
import { LeadArchiveService } from './lead-archive.service';
import { LeadImportService } from './lead-import.service';
import { LeadsService } from './leads.service';
import { SalesAccessService, SALES_OWN } from './sales-access.service';
import { SalesApprovalsProvider } from './sales-approvals.provider';
import { SalesDailyLogService } from './sales-daily-log.service';
import { SalesDailyReportService } from './sales-daily-report.service';
import { SalesDashboardService } from './sales-dashboard.service';
import { SalesMetricsService } from './sales-metrics.service';
import { SalesOffboardingService } from './sales-offboarding.service';
import { SalesDailyLogsController, SalesDailyReportsController, SalesDashboardController, SalesProofRequestsController, SalesTargetsController } from './sales-performance.controller';
import { SalesTargetsService } from './sales-targets.service';
import { SalesCommissionController } from './sales-commission.controller';
import { SalesCommissionService } from './sales-commission.service';
import { WonExceptionService } from './won-exception.service';
import {
  SalesCompaniesController,
  SalesDealsController,
  SalesDncController,
  SalesFollowUpsController,
  SalesLeadsController,
  SalesReassignmentIssuesController,
} from './sales.controller';

/**
 * Module 15: sales and CRM (plan section 20). Owner: Developer B. M15.1: leads and companies. M15.2: deals and the pipeline
 * (Won requests in the approvals inbox; a confirmed Won deal goes to Module 13 through sales.deal.won_confirmed). M15.3:
 * activities, follow-ups (daily reminder at 09:00 Pakistan time) and proposal links. M15.4: the do-not-contact list and the
 * lead import (CSV, preview first). M15.5: a leaver's leads and deals move to the sales manager (employee.offboarded,
 * with a nightly check), and inactive leads are archived (nightly job at 02:00 Pakistan time); a Won request stranded by a
 * leaver may get the Owner's exceptional decision (WonExceptionService). M15.6: targets, the manual daily log, proof requests,
 * the nightly daily report (02:30 Pakistan time, after the 2 AM company day ends) and the sales dashboard. M15.7: commission (SalesCommissionService), with
 * no ledger writes; payroll takes approved lines through a separate Module 8 change.
 * It works on its own with manual entries (plan section 23); Module 16 (../integrations) adds the automatic counts.
 */
@Module({
  imports: [OrgModule, NotificationsModule, AttendanceModule],
  controllers: [SalesLeadsController, SalesCompaniesController, SalesDealsController, SalesFollowUpsController, SalesDncController, SalesReassignmentIssuesController, SalesTargetsController, SalesDailyLogsController, SalesProofRequestsController, SalesDailyReportsController, SalesDashboardController, SalesCommissionController],
  providers: [SalesAccessService, CompaniesService, LeadsService, DealsService, ActivitiesService, DuplicateCheckThrottle, SalesApprovalsProvider, FollowUpRemindersService, DncService, LeadImportService, SalesOffboardingService, LeadArchiveService, WonExceptionService, SalesMetricsService, SalesTargetsService, SalesDailyLogService, SalesDailyReportService, SalesDashboardService, SalesCommissionService],
  exports: [SalesAccessService, ActivitiesService, DncService, LeadsService, SalesMetricsService],
})
export class SalesModule {
  constructor(settings: ModuleSettingsService) {
    // Changed by the Director (settings.manage) and logged; the sales team reads them. The shared-domain list starts empty.
    settings.register({ module: SALES_SETTINGS, schema: salesSettingsSchema, defaults: SALES_SETTINGS_DEFAULTS, viewPermission: SALES_OWN, managePermission: 'settings.manage' });
  }
}
