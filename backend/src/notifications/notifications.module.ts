import { Global, Module } from '@nestjs/common';
import { notificationSettingsSchema, type NotificationSettings } from '@aceva/contracts';
import { AttendanceModule } from '../attendance/attendance.module';
import { AuditModule } from '../audit/audit.module';
import { OrgModule } from '../org/org.module';
import { ModuleSettingsService } from '../settings/module-settings.service';
import { TasksModule } from '../tasks/tasks.module';
import { DailySummaryService } from './daily-summary.service';
import { NotificationConsumers } from './notification-consumers.service';
import { NotificationDeliveryService } from './notification-delivery.service';
import { NotificationEventsConsumer } from './notification-events.consumer';
import { NotificationPrefsService } from './notification-prefs.service';
import { NotificationRecipients } from './notification-recipients.service';
import { NotificationRouter } from './notification-router.service';
import { NotificationService } from './notification.service';
import { NotificationsController } from './notifications.controller';

export const NOTIFICATION_SETTINGS_DEFAULTS: NotificationSettings = { emailEnabled: true };

/**
 * Minimal Module 12 notification core (Cycle 3 shared foundation): in-app notifications, each person's email choices,
 * email delivery with retries, and the outbox reader that turns existing events into notifications.
 * Exports NotificationService so Modules 13 to 15 can notify people from their own transactions.
 *
 * Module 12 adds to it: a second reader, `m12-notifications` (the notices of tasks, scorecards, journal entries, attendance
 * corrections, security, the audit log and the backups), and the daily summary job `notifications.daily_summary` (08:30 Pakistan
 * time, Monday to Friday). Both write through the same core. The audit chain's head for the Owner's summary comes from AuditModule.
 *
 * GLOBAL, so the older task and performance mailers can ask `NotificationPrefsService` and the backups can write a notice through
 * `NotificationService` without importing this module (the tasks module cannot import it: this module imports the tasks module for
 * its reviewer lookup).
 */
@Global()
@Module({
  imports: [OrgModule, TasksModule, AttendanceModule, AuditModule],
  controllers: [NotificationsController],
  providers: [
    NotificationService,
    NotificationDeliveryService,
    NotificationEventsConsumer,
    NotificationPrefsService,
    NotificationRecipients,
    NotificationRouter,
    NotificationConsumers,
    DailySummaryService,
  ],
  exports: [NotificationService, NotificationPrefsService],
})
export class NotificationsModule {
  constructor(settings: ModuleSettingsService) {
    settings.register({ module: 'notifications', schema: notificationSettingsSchema, defaults: NOTIFICATION_SETTINGS_DEFAULTS, managePermission: 'settings.manage' });
  }
}
