import { Injectable } from '@nestjs/common';
import { AttendanceService } from '../../attendance/attendance.service';
import { LeaveService } from '../../attendance/leave.service';
import { PerformanceService } from '../../performance/performance.service';
import { ScorecardsService } from '../../performance/scorecards.service';
import { TasksService } from '../../tasks/tasks.service';
import type { HomeWidgetProvider } from '../home-widget';
import { checkInData, leaveBalanceData, myTasksData, scorecardData } from '../rules/widget-data';
import { widget } from './widget-support';

/**
 * The widgets that show the viewer's OWN day: check-in, my tasks, my leave, my scorecard. Each calls the owning module's own method with
 * the viewer as the actor (never with another person's id), so nothing here can reach somebody else's data.
 */
@Injectable()
export class OwnWidgets {
  constructor(
    private readonly attendance: AttendanceService,
    private readonly tasks: TasksService,
    private readonly leave: LeaveService,
    private readonly performance: PerformanceService,
    private readonly scorecards: ScorecardsService,
  ) {}

  providers(): HomeWidgetProvider[] {
    return [
      // `AttendanceService.todayFor`: the check-in button itself still calls Module 7.
      widget('check_in', async (actor, ctx) => checkInData(await this.attendance.todayFor(actor, ctx.client))),

      // `TasksService.list(actor, mine)`: the person's own open work tasks, the next five by deadline.
      widget('my_tasks', async (actor) => myTasksData(await this.tasks.list(actor, { scope: 'mine', open: true, closed: 'all' }))),

      // `LeaveService.balances` for the viewer only.
      widget('leave_balance', async (actor) => leaveBalanceData(await this.leave.balances({ id: actor.id, empId: actor.empId }))),

      // This month so far, and the newest scorecard the person may see (an employee never sees a draft).
      widget('my_scorecard', async (actor) => {
        const [live, latest] = await Promise.all([this.performance.live(actor, {}), this.scorecards.list(actor, { latest: true })]);
        return scorecardData(live, latest[0] ?? null);
      }),
    ];
  }
}
