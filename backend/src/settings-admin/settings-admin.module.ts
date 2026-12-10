import { Module } from '@nestjs/common';
import { SettingsAdminController } from './settings-admin.controller';
import { SettingsAdminService } from './settings-admin.service';

/**
 * Module 12: the generic settings screen API (GET /settings, GET and PATCH /settings/:section, GET /settings/:section/history).
 * Distinct from SettingsModule in ../settings, which only reads settings for other modules (Module 4 reads the same
 * `system_settings` rows through it, so a saved change is in force at once).
 *
 * MUST stay the LAST module in `AppModule.imports` and must not be imported by any other module: its `GET /settings/:section` would
 * otherwise be registered before, and swallow, the static `/settings/...` routes of the other modules (finance, work-schedule,
 * office-networks, leave-entitlements, tax-slabs, score-weights, task-sizes). Routes are matched in the order the modules are
 * registered; `test/m12-settings-routes.test.ts` fails if that order is ever broken.
 *
 * PrismaService, AuditService, PermissionService, StepUpService and Clock come from the global modules.
 */
@Module({
  controllers: [SettingsAdminController],
  providers: [SettingsAdminService],
})
export class SettingsAdminModule {}
