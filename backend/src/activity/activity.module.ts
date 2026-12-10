import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { ModuleSettingsService } from '../settings/module-settings.service';
import { ActionRecorderInterceptor } from './action-recorder.interceptor';
import { ActivityAlertsService, ALERT_SETTINGS_MODULE } from './activity-alerts.service';
import { ActivityClockGate } from './activity-clock-gate.service';
import { ActivityConsumers } from './activity-consumers.service';
import { ActivityControlsService } from './activity-controls.service';
import { ActivityControlsController, ActivityController } from './activity.controller';
import { ActivityRecorder } from './activity-recorder.service';
import { ActivityService } from './activity.service';
import { ActivitySummaryHooks, ActivitySummaryService } from './activity-summary.service';
import { BlockedAttemptFilter } from './blocked-attempt.filter';
import { ALERT_RULE_DEFAULTS, alertRuleSettingsSchema } from './rules/alert-rules';

/**
 * Module 4: employee activity tracking (plan section 8). See docs/M4-ACCEPTANCE.md.
 *
 * Not global on purpose: Nest shuts modules down in reverse order and global modules (the database connection) last,
 * so the recorder writes its last buffered records while the database is still open. Later modules that want to record
 * something themselves, or to feed the daily summary (Module 5 tasks touched, Module 7 check-ins), import ActivityModule
 * and inject ActivityRecorder or ActivitySummaryHooks.
 */
@Module({
  controllers: [ActivityController, ActivityControlsController],
  providers: [
    ActivityClockGate,
    ActivityRecorder,
    ActivityService,
    ActivityAlertsService,
    ActivityControlsService,
    ActivitySummaryService,
    ActivitySummaryHooks,
    ActivityConsumers,
    // The action recorder sees every request of every module, and every refused attempt.
    { provide: APP_INTERCEPTOR, useClass: ActionRecorderInterceptor },
    { provide: APP_FILTER, useClass: BlockedAttemptFilter },
  ],
  exports: [ActivityRecorder, ActivitySummaryHooks],
})
export class ActivityModule {
  constructor(settings: ModuleSettingsService) {
    // Settings > Alert rules: the Owner, the Director and the CTO see them; only the Director changes them, confirming
    // the password again (switching an alert off is a security change).
    settings.register({ module: ALERT_SETTINGS_MODULE, schema: alertRuleSettingsSchema.strict(), defaults: { ...ALERT_RULE_DEFAULTS }, managePermission: 'settings.manage', stepUp: true });
  }
}
