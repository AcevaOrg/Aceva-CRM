import { Module, OnModuleInit } from '@nestjs/common';
import { ActivityModule } from '../activity/activity.module';
import { ApprovalsInbox } from '../approvals/approvals-inbox.service';
import { AttendanceModule } from '../attendance/attendance.module';
import { BackupModule } from '../backup/backup.module';
import { FinanceModule } from '../finance/finance.module';
import { OrgModule } from '../org/org.module';
import { PayrollModule } from '../payroll/payroll.module';
import { PerformanceModule } from '../performance/performance.module';
import { TasksModule } from '../tasks/tasks.module';
import { ApprovalSourceSupport } from './approvals/approval-source-support';
import { CorrectionApprovalSource } from './approvals/correction-approval.source';
import { JournalApprovalSource } from './approvals/journal-approval.source';
import { LeaveApprovalSource } from './approvals/leave-approval.source';
import { MonthCloseApprovalSource } from './approvals/month-close-approval.source';
import { PayrollApprovalSource } from './approvals/payroll-approval.source';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { HomeWidgetRegistry } from './home-widget';
import { ApprovalWidgets } from './widgets/approval-widgets';
import { OwnWidgets } from './widgets/own-widgets';
import { placeholderWidgets } from './widgets/placeholder-widgets';
import { SystemWidgets } from './widgets/system-widgets';
import { TeamWidgets } from './widgets/team-widgets';

/**
 * Module 12, part D: the Home dashboards (non-finance widgets; the two finance widgets stay on Module 11's own endpoints).
 *
 *   dashboard.controller   GET /dashboard/home (logged in; polled, so it never keeps a session alive; `Cache-Control: no-store`)
 *   dashboard.service      plans the viewer's widgets (layout + gates), builds them in parallel with a 2 second limit each
 *   home-widget            the widget providers' registry; `widgets/*` hold the providers of the modules that are built, plus the
 *                          placeholders (`unavailable`) for billing, announcements, meetings, my sales day and the pipeline
 *   approvals/*            five READ-ONLY approval sources for the inbox (leave, attendance corrections, journal entries, payroll, month
 *                          close), so the "approvals" and "oversight" widgets (and `GET /approvals`) are complete; each is decided in its
 *                          own module (`decide` answers 409 `decide_in_module`)
 *
 * Everything is registered in `onModuleInit`. The owning modules are imported (and export the one service the widgets need); no service
 * is copied. `BackupService` is optional: without it the backup widget is "unavailable".
 */
@Module({
  imports: [OrgModule, AttendanceModule, TasksModule, PerformanceModule, ActivityModule, PayrollModule, FinanceModule, BackupModule],
  controllers: [DashboardController],
  providers: [
    HomeWidgetRegistry,
    DashboardService,
    OwnWidgets,
    TeamWidgets,
    ApprovalWidgets,
    SystemWidgets,
    ApprovalSourceSupport,
    LeaveApprovalSource,
    CorrectionApprovalSource,
    JournalApprovalSource,
    PayrollApprovalSource,
    MonthCloseApprovalSource,
  ],
  exports: [HomeWidgetRegistry],
})
export class DashboardModule implements OnModuleInit {
  constructor(
    private readonly registry: HomeWidgetRegistry,
    private readonly inbox: ApprovalsInbox,
    private readonly own: OwnWidgets,
    private readonly team: TeamWidgets,
    private readonly approvalWidgets: ApprovalWidgets,
    private readonly system: SystemWidgets,
    private readonly leave: LeaveApprovalSource,
    private readonly corrections: CorrectionApprovalSource,
    private readonly journal: JournalApprovalSource,
    private readonly payroll: PayrollApprovalSource,
    private readonly monthClose: MonthCloseApprovalSource,
  ) {}

  onModuleInit(): void {
    // The placeholders go first: a real provider of the same key (a later module) replaces one.
    for (const provider of [...placeholderWidgets(), ...this.own.providers(), ...this.team.providers(), ...this.approvalWidgets.providers(), ...this.system.providers()]) {
      this.registry.register(provider);
    }
    // The approvals inbox knew tasks and performance only. These five are read only (decided in their own module).
    for (const source of [this.leave, this.corrections, this.journal, this.payroll, this.monthClose]) this.inbox.register(source);
  }
}
