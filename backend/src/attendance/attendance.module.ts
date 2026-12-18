import { Module } from '@nestjs/common';
import { OrgModule } from '../org/org.module';
import { AttendanceDaysService } from './attendance-days.service';
import { AttendanceIdleService } from './attendance-idle.service';
import { AttendanceIdleSweeper } from './attendance-idle.sweeper';
import { AttendancePayrollAdapter } from './attendance-payroll.adapter';
import { AttendancePayrollPort } from './attendance-payroll.port';
import { AttendanceSessionsService } from './attendance-sessions.service';
import { AttendanceSettingsService } from './attendance-settings.service';
import { AttendanceController, AttendanceSettingsController, HolidaysController } from './attendance.controller';
import { AttendanceService } from './attendance.service';
import { CorrectionsService } from './corrections.service';
import { LeaveController } from './leave.controller';
import { LeaveService } from './leave.service';
import { RoutingHelper } from './routing.helper';
import { WorkCalendarService } from './work-calendar.service';

/**
 * Module 7: attendance and leave (plan section 11). Owner: Track A.
 * Exports AttendancePayrollPort for Module 8 and WorkCalendarService (THE source of "working day" for tasks and payroll).
 * Imports nothing from Module 8. The idle service registers itself as the session code's attendance hook (SessionHooks).
 */
@Module({
  imports: [OrgModule],
  controllers: [AttendanceController, HolidaysController, AttendanceSettingsController, LeaveController],
  providers: [
    WorkCalendarService,
    AttendanceDaysService,
    AttendanceSessionsService,
    AttendanceIdleService,
    AttendanceIdleSweeper,
    RoutingHelper,
    AttendanceService,
    CorrectionsService,
    LeaveService,
    AttendanceSettingsService,
    { provide: AttendancePayrollPort, useClass: AttendancePayrollAdapter },
  ],
  exports: [AttendancePayrollPort, WorkCalendarService, AttendanceService, LeaveService, CorrectionsService, AttendanceSessionsService, AttendanceIdleService],
})
export class AttendanceModule {}
