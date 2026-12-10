import { Controller, Get, Header } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Actor } from '../access/access.types';
import { Authenticated, ClientInfo, CountsAsActivityWhen, CurrentActor, type RequestInfo } from '../access/decorators';
import { NotRecorded } from '../activity/activity.decorators';
import { DashboardService } from './dashboard.service';

/**
 * Module 12, part D: the Home dashboards. One call returns the widgets of the viewer's role, each built by the owning module's own
 * service with the viewer as the actor. NOT a finance screen (it carries no finance figure: RECONCILIATION A.10) and a normal 401 for
 * nobody logged in.
 *
 * The screen polls this route once a minute, so a poll is not activity: it never keeps a session alive (RECONCILIATION A.9, B12: a
 * forgotten open tab must still be logged out) and it is not written to the activity record.
 */
@ApiTags('dashboard')
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('home')
  @Authenticated()
  @CountsAsActivityWhen(() => false)
  @NotRecorded()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'The home widgets of my role (a failing widget is "error", a module not built is "unavailable"; never a finance figure)' })
  home(@CurrentActor() actor: Actor, @ClientInfo() client: RequestInfo) {
    return this.dashboard.home(actor, client);
  }
}
