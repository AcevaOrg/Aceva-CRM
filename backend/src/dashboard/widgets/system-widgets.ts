import { Injectable, Optional } from '@nestjs/common';
import { ActivityAlertsService } from '../../activity/activity-alerts.service';
import { ActivityService } from '../../activity/activity.service';
import { BackupService } from '../../backup/backup.service';
import { PayrollMonthsService } from '../../payroll/payroll-months.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { HomeWidgetProvider } from '../home-widget';
import { backupSummaryData, chainData, onlineNowData, payrollStageData, securityAlertsData } from '../rules/widget-data';
import { widget } from './widget-support';

/**
 * Security, system and payroll-stage widgets (levels 1 to 3, and Finance for the payroll stage).
 *
 *   security_alerts  open alerts (`ActivityAlertsService`) and the audit chain's last check (`audit_integrity_checks`, read directly)
 *   online_now       who is signed in below the viewer (`ActivityService.online`: its own scope rule)
 *   payroll_stage    where the newest payroll run stands. STATUS ONLY: no salary, no total, no person (see `WIDGET_DATA_SCHEMAS`)
 *   backup           the compact backup status (`BackupService`, taken as OPTIONAL: without it the widget is "unavailable")
 */
@Injectable()
export class SystemWidgets {
  constructor(
    private readonly alerts: ActivityAlertsService,
    private readonly activity: ActivityService,
    private readonly payroll: PayrollMonthsService,
    private readonly prisma: PrismaService,
    @Optional() private readonly backups?: BackupService,
  ) {}

  providers(): HomeWidgetProvider[] {
    const providers: HomeWidgetProvider[] = [
      widget('security_alerts', async () => {
        const [open, last] = await Promise.all([
          this.alerts.list('open'),
          this.prisma.auditIntegrityCheck.findFirst({ orderBy: { checkedAt: 'desc' }, select: { ok: true, checkedAt: true } }),
        ]);
        return securityAlertsData(open, chainData(last));
      }),

      widget('online_now', async (actor) => onlineNowData(await this.activity.online(actor))),

      // Only where the newest month stands is read (no totals, no person): open, locked, or every salary paid.
      widget('payroll_stage', async () => payrollStageData(await this.payroll.newestForWidget())),
    ];
    const backups = this.backups;
    if (backups) {
      providers.push(
        widget('backup', async () => {
          const s = await backups.status();
          return backupSummaryData({ ...s, lastRestoreTest: s.lastRestoreTest ? { at: s.lastRestoreTest.at, ok: s.lastRestoreTest.ok } : null });
        }),
      );
    }
    return providers;
  }
}
