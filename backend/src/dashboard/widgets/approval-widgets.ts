import { Injectable } from '@nestjs/common';
import { ApprovalsInbox } from '../../approvals/approvals-inbox.service';
import type { HomeWidgetProvider } from '../home-widget';
import { approvalsData, oversightData, reviewQueueData } from '../rules/widget-data';
import { widget } from './widget-support';

/**
 * The three widgets that read the approvals inbox (every module's items in one list). They call the inbox with the VIEWER as the actor, so
 * what is "waiting for me" is decided by each owning module's own rule (tasks, performance and, read only, leave, corrections, journal
 * entries, payroll and month close).
 *
 *   review_queue  the viewer's task reviews and extension requests (CTO)
 *   approvals     everything waiting for the viewer's decision (Director, CTO); `byType` counts all of it
 *   oversight     the Owner's read-only list of everything waiting for people below him (the Director's items); never a decision
 */
@Injectable()
export class ApprovalWidgets {
  constructor(private readonly inbox: ApprovalsInbox) {}

  providers(): HomeWidgetProvider[] {
    return [
      widget('review_queue', async (actor) => reviewQueueData((await this.inbox.list(actor)).items)),
      widget('approvals', async (actor) => {
        const list = await this.inbox.list(actor);
        return approvalsData(list.items, list.routedUp);
      }),
      widget('oversight', async (actor) => oversightData(await this.inbox.oversight(actor))),
    ];
  }
}
