import { Injectable } from '@nestjs/common';
import { ScopeService } from '../../access/scope.service';
import { AttendanceService } from '../../attendance/attendance.service';
import { PrismaService } from '../../prisma/prisma.service';
import { TasksService } from '../../tasks/tasks.service';
import type { HomeWidgetProvider } from '../home-widget';
import { teamKpiScopeFor, variantFor } from '../rules/dashboard-layouts';
import { teamKpisData, teamOverdueData, teamTodayData, teamWorkloadData } from '../rules/widget-data';
import { widget } from './widget-support';

/**
 * The widgets about the people BELOW the viewer (levels 1 to 3 only: the gate says so). The owning services decide who is below the
 * viewer (`ScopeService`, the reporting line), exactly as on their own screens; a person with nobody below gets empty tables.
 */
@Injectable()
export class TeamWidgets {
  constructor(
    private readonly attendance: AttendanceService,
    private readonly tasks: TasksService,
    private readonly scope: ScopeService,
    private readonly prisma: PrismaService,
  ) {}

  providers(): HomeWidgetProvider[] {
    return [
      // Headcount, who is in, and the team's open and overdue tasks. The label says whose team (CTO: team, Director: reporting line, Owner: company).
      widget('team_kpis', async (actor, ctx) => {
        const scope = teamKpiScopeFor(variantFor(ctx.viewer.roleKey));
        if (!scope) throw new Error('This viewer has no team');
        const [people, today, tasks] = await Promise.all([
          this.prisma.employee.count({ where: { ...this.scope.employeeWhere(actor.id, 'below'), status: { not: 'left' } } }),
          this.attendance.teamToday(actor),
          this.tasks.list(actor, { scope: 'team', open: true, closed: 'all' }),
        ]);
        return teamKpisData(scope, people, today, tasks);
      }),

      widget('team_today', async (actor) => teamTodayData(await this.attendance.teamToday(actor))),

      widget('team_workload', async (actor) => teamWorkloadData(await this.tasks.workload(actor))),

      widget('team_overdue', async (actor) => teamOverdueData(await this.tasks.list(actor, { scope: 'team', open: true, closed: 'all' }))),
    ];
  }
}
