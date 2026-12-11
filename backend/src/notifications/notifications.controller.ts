import { Body, Controller, Get, HttpCode, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { markNotificationsReadSchema, notificationListQuerySchema, notificationPrefsSchema, type NotificationUnreadCountView } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { Authenticated, ClientInfo, CountsAsActivityWhen, CurrentActor, RequestInfo } from '../access/decorators';
import { NotRecorded } from '../activity/activity.decorators';
import { createZodDto } from '../common/zod-validation.pipe';
import { NotificationService } from './notification.service';

class ListQueryDto extends createZodDto(notificationListQuerySchema) {}
class MarkReadDto extends createZodDto(markNotificationsReadSchema) {}
class PrefsDto extends createZodDto(notificationPrefsSchema) {}

/** The bell polls on a timer: a poll must never keep a session alive, so a forgotten open tab still times out (RECONCILIATION A.9). */
const never = () => false;

/** Notifications (minimal Module 12 core). Everyone logged in; each person reaches only their own. */
@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationService) {}

  @Get()
  @Authenticated()
  @NotRecorded()
  @CountsAsActivityWhen(never)
  @ApiOperation({ summary: 'My notifications, newest first (the latest 100). ?unread=true for unread only. A poll: it does not keep the session alive' })
  list(@CurrentActor() actor: Actor, @Query() q: ListQueryDto) {
    return this.notifications.list(actor, q.unread === 'true');
  }

  @Get('unread-count')
  @Authenticated()
  @NotRecorded()
  @CountsAsActivityWhen(never)
  @ApiOperation({ summary: 'How many unread notices I have (the bell asks every minute; it does not keep the session alive)' })
  async unreadCount(@CurrentActor() actor: Actor): Promise<NotificationUnreadCountView> {
    return { count: await this.notifications.unreadCount(actor) };
  }

  @Post('read')
  @Authenticated()
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark some of my notifications read ({ ids }), or all of them (no ids)' })
  markRead(@CurrentActor() actor: Actor, @Body() body: MarkReadDto) {
    return this.notifications.markRead(actor, body);
  }

  @Get('prefs')
  @Authenticated()
  @ApiOperation({ summary: 'My email choices. Approvals and security alerts are always emailed' })
  prefs(@CurrentActor() actor: Actor) {
    return this.notifications.prefs(actor);
  }

  @Patch('prefs')
  @Authenticated()
  @ApiOperation({ summary: 'Turn emails of non-essential types on or off (essential types: 400 essential_notification)' })
  savePrefs(@CurrentActor() actor: Actor, @Body() body: PrefsDto, @ClientInfo() client: RequestInfo) {
    return this.notifications.savePrefs(actor, body, client);
  }
}
