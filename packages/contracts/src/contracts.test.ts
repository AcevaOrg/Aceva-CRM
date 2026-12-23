import { describe, expect, it } from 'vitest';
import {
  BILLING_SETTINGS_DEFAULTS,
  billingSettingsSchema,
  commsMessageCreatedV1,
  createConversationSchema,
  createEntrySchema,
  updateEntrySchema,
  CARD_NUMBER_IN_NOTE_MESSAGE,
  createAccountSchema,
  createBankAccountSchema,
  createBillSchema,
  createPartySchema,
  createPaymentSchema,
  createProjectSchema,
  entityNotesSchema,
  financeNoteSchema,
  looksLikeCardNumber,
  updatePartySchema,
  updateProjectSchema,
  editMessageSchema,
  markSeqSchema,
  mentionedEmpIds,
  mentionsAll,
  MESSAGE_MAX_LENGTH,
  messageHistoryQuerySchema,
  messageSearchQuerySchema,
  reactionEmojiSchema,
  sendMessageSchema,
  containsCardNumber,
  createBillingInvoiceSchema,
  ESSENTIAL_NOTIFICATION_TYPES,
  recordInvoicePaymentSchema,
  resolveDealHandoverSchema,
  subscriptionCostSchema,
  subscriptionSchema,
  healthResponseSchema,
  isEssentialNotificationType,
  markNotificationsReadSchema,
  notificationPrefsSchema,
  notificationSettingsSchema,
  notificationTypeSchema,
  outboxEventSchema,
  outboxEventSchemas,
  settingsModuleKeySchema,
  updateModuleSettingsSchema,
  LOGIN_ACCOUNT_STATUSES,
  ACTIVITY_ACTIONS,
  ACTIVITY_MODULES,
  acknowledgeScorecardRequestSchema,
  activityEventsQuerySchema,
  addCommentRequestSchema,
  approveTaskRequestSchema,
  browserSignalRequestSchema,
  cleanWindowTitle,
  usableWindowTitle,
  WINDOW_TITLE_MAX,
  checkAlertRequestSchema,
  createTaskRequestSchema,
  decideApprovalRequestSchema,
  decideDisputeRequestSchema,
  disputeListQuerySchema,
  exportLogRequestSchema,
  heartbeatRequestSchema,
  liveQuerySchema,
  logoutRequestSchema,
  raiseDisputeRequestSchema,
  reasonActionRequestSchema,
  releaseScorecardRequestSchema,
  repeatRuleSchema,
  requestExtensionRequestSchema,
  saveScoreWeightsRequestSchema,
  scorecardListQuerySchema,
  scorecardRemarkRequestSchema,
  scoreWeightsQuerySchema,
  screenViewRequestSchema,
  summariesQuerySchema,
  taskListQuerySchema,
  updateSizeRuleRequestSchema,
  updateTaskRequestSchema,
} from './index';

const base = {
  id: '3f2b8c1e-5a4d-4e6b-9c7a-1d2e3f4a5b6c',
  version: 1,
  occurredAt: '2026-11-10T10:00:00.000Z',
  actor: 'ACV-0003',
};

describe('health contract', () => {
  it('accepts a valid response and rejects an invalid one', () => {
    const ok = { status: 'ok', database: 'up', time: '2026-11-10T10:00:00.000Z', version: '0.1.0' };
    expect(healthResponseSchema.safeParse(ok).success).toBe(true);
    expect(healthResponseSchema.safeParse({ ...ok, database: 'maybe' }).success).toBe(false);
  });
});

describe('outbox event contracts', () => {
  it('defines exactly the agreed events, all at version 1', () => {
    expect(Object.keys(outboxEventSchemas).sort()).toEqual([
      'activity.alert.raised',
      'activity.flagged',
      'attendance.correction.decided',
      'auth.login',
      'auth.login_failed',
      'auth.logout',
      'auth.security',
      'billing.invoice.issued',
      'billing.invoice.overdue',
      'billing.invoice.paid',
      'billing.subscription.renewal_due',
      'comms.announcement.published',
      'comms.meeting.cancelled',
      'comms.meeting.invited',
      'comms.member.removed',
      'comms.mention',
      'comms.message.changed',
      'comms.message.created',
      'employee.offboarded',
      'finance.period.reopened',
      'leave.decided',
      'leave.requested',
      'ledger.entry.posted',
      'payroll.final_settlement.requested',
      'task.approved',
      'task.comment_added',
      'task.created',
      'task.deadline_changed',
      'task.extension_decided',
      'task.extension_requested',
      'task.reminder.due',
      'task.reworked',
      'task.status_changed',
      'task.transferred',
      'payroll.run.approved',
      'payroll.run.ready',
      'payslip.issued',
      'sales.commission.approved',
      'sales.deal.won_confirmed',
      'task.transfer.requested',
      'scorecard.acknowledged',
      'scorecard.dispute_decided',
      'scorecard.dispute_raised',
      'scorecard.drafted',
      'scorecard.released',
      'score_weights.created',
      'attendance.correction.requested',
      'attendance.auto_checked_out',
      'audit.integrity.checked',
      'backup.completed',
      'backup.restore_tested',
      'finance.period.close_requested',
      'finance.period.closed',
      'ledger.entry.submitted',
    ].sort());
    for (const versions of Object.values(outboxEventSchemas)) {
      expect(Object.keys(versions)).toEqual(['1']);
    }
  });

  it('accepts a valid employee.offboarded event', () => {
    const event = {
      ...base,
      type: 'employee.offboarded',
      payload: { empId: 'ACV-0007', lastWorkingDay: '2026-12-31', managerEmpId: 'ACV-0004' },
    };
    expect(outboxEventSchema.safeParse(event).success).toBe(true);
  });

  it('rejects a payload that does not match its event type', () => {
    const event = { ...base, type: 'auth.logout', payload: { empId: 'ACV-0007' } };
    expect(outboxEventSchema.safeParse(event).success).toBe(false);
  });

  it('rejects an internal UUID where an Emp-ID is required', () => {
    const event = {
      ...base,
      type: 'task.transfer.requested',
      payload: { fromEmpId: base.id, toEmpId: 'ACV-0004', reason: 'employee_left' },
    };
    expect(outboxEventSchema.safeParse(event).success).toBe(false);
  });

  it('rejects an unknown version', () => {
    const event = {
      ...base,
      version: 2,
      type: 'auth.logout',
      payload: { empId: 'ACV-0007', sessionId: base.id, reason: 'user' },
    };
    expect(outboxEventSchema.safeParse(event).success).toBe(false);
  });
});

describe('Cycle 3 foundation contracts', () => {
  it('accepts a sales.deal.won_confirmed event with Emp-IDs and refuses a missing deal number', () => {
    const event = {
      ...base,
      type: 'sales.deal.won_confirmed',
      payload: { dealNumber: 'DEAL-2026-0001', ownerEmpId: 'ACV-0009', confirmedByEmpId: 'ACV-0003', client: { partyId: null, name: 'Globex', email: null, country: null }, service: 'Website', value: '1500.00', currency: 'USD' },
    };
    expect(outboxEventSchema.safeParse(event).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...event, payload: { ...event.payload, dealNumber: '' } }).success).toBe(false);
  });

  it('notification types: the essential ones are part of the list, and a preference is a partial map', () => {
    for (const type of ESSENTIAL_NOTIFICATION_TYPES) expect(notificationTypeSchema.safeParse(type).success).toBe(true);
    expect(isEssentialNotificationType('security_alert')).toBe(true);
    expect(isEssentialNotificationType('payslip_available')).toBe(false);
    expect(notificationPrefsSchema.safeParse({ email: { payslip_available: false }, dailySummary: true }).success).toBe(true);
    expect(notificationPrefsSchema.safeParse({ email: { not_a_type: false }, dailySummary: true }).success).toBe(false);
    expect(markNotificationsReadSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(markNotificationsReadSchema.safeParse({}).success).toBe(true);
  });

  it('module settings: a key is lower case, a change carries a version and a reason', () => {
    expect(settingsModuleKeySchema.safeParse('notifications').success).toBe(true);
    expect(settingsModuleKeySchema.safeParse('Notifications').success).toBe(false);
    expect(updateModuleSettingsSchema.safeParse({ value: { emailEnabled: false }, version: 0, reason: 'Mail server is down' }).success).toBe(true);
    expect(updateModuleSettingsSchema.safeParse({ value: { emailEnabled: false }, version: 0, reason: 'x' }).success).toBe(false);
    expect(notificationSettingsSchema.safeParse({ emailEnabled: 'yes' }).success).toBe(false);
  });
});

describe('Module 13 billing contracts', () => {
  const uuid = '7d4f3a62-8f0e-4b8e-9a43-0c7a6c2c9a11';
  it('a recurring invoice needs a billing period; a one-time invoice has none', () => {
    const base = { requestKey: uuid, partyId: uuid, issueDate: '2026-11-18', termsDays: 14, lines: [{ description: 'Build', quantity: '1', unitPrice: '100.00' }] };
    expect(createBillingInvoiceSchema.safeParse(base).success).toBe(true);
    expect(createBillingInvoiceSchema.safeParse({ ...base, kind: 'recurring' }).success).toBe(false);
    expect(createBillingInvoiceSchema.safeParse({ ...base, kind: 'recurring', period: 'monthly' }).success).toBe(true);
    expect(createBillingInvoiceSchema.safeParse({ ...base, period: 'monthly' }).success).toBe(false);
  });

  it('a payment reference that contains a card number is refused; other references pass', () => {
    expect(containsCardNumber('Card 4111 1111 1111 1111')).toBe(true);
    expect(containsCardNumber('TT-778899 / 2026-11-18')).toBe(false);
    const p = { requestKey: uuid, bankAccountId: uuid, date: '2026-11-18', amount: '10.00', method: 'card_provider' };
    expect(recordInvoicePaymentSchema.safeParse({ ...p, reference: 'pi_3PqXyz' }).success).toBe(true);
    expect(recordInvoicePaymentSchema.safeParse({ ...p, reference: '4111-1111-1111-1111' }).success).toBe(false);
  });

  it('customer emails cannot be switched on without the sending address and the legal name; the defaults invent nothing', () => {
    expect(billingSettingsSchema.safeParse(BILLING_SETTINGS_DEFAULTS).success).toBe(true);
    expect(BILLING_SETTINGS_DEFAULTS.company.legalName).toBeNull();
    expect(BILLING_SETTINGS_DEFAULTS.customerEmails).toEqual({ enabled: false, fromAddress: null, replyTo: null });
    expect(BILLING_SETTINGS_DEFAULTS.reminderOffsets).toEqual([-3, 0, 3, 7]);
    const on = { ...BILLING_SETTINGS_DEFAULTS, customerEmails: { enabled: true, fromAddress: null, replyTo: null } };
    expect(billingSettingsSchema.safeParse(on).success).toBe(false);
    expect(billingSettingsSchema.safeParse({ ...on, customerEmails: { enabled: true, fromAddress: 'billing@company.test', replyTo: null }, company: { ...on.company, legalName: 'Company Ltd' } }).success).toBe(true);
  });

  it('a Won-deal handover is resolved by choosing exactly one client (no other fields)', () => {
    expect(resolveDealHandoverSchema.safeParse({ partyId: uuid }).success).toBe(true);
    expect(resolveDealHandoverSchema.safeParse({}).success).toBe(false);
    expect(resolveDealHandoverSchema.safeParse({ partyId: uuid, createClient: true }).success).toBe(false);
  });

  it('the default terms and income account are configurable development defaults (not fixed in code)', () => {
    expect(billingSettingsSchema.safeParse({ ...BILLING_SETTINGS_DEFAULTS, defaultTermsDays: 30, defaultIncomeAccountCode: '4200' }).success).toBe(true);
    expect(billingSettingsSchema.safeParse({ ...BILLING_SETTINGS_DEFAULTS, defaultIncomeAccountCode: null }).success).toBe(true);
  });

  it('a subscription cost is estimated or actual; the bill and the provider invoice reference are optional', () => {
    expect(subscriptionCostSchema.safeParse({ amount: '10.00', currency: 'PKR', estimated: true }).success).toBe(true);
    expect(subscriptionCostSchema.safeParse({ amount: '10.00', currency: 'PKR', estimated: false }).success).toBe(true);
    expect(subscriptionCostSchema.safeParse({ amount: '10.00', currency: 'PKR', estimated: false, reference: 'INV-77' }).success).toBe(true);
    expect(subscriptionCostSchema.safeParse({ amount: '10.00', currency: 'PKR' }).success).toBe(false); // estimated or not must be said
  });

  it('"@all" mentions everyone; an e-mail address or a longer word does not', () => {
    expect(mentionsAll('@all standup now')).toBe(true);
    expect(mentionsAll('Hi @All, please read')).toBe(true);
    expect(mentionsAll('(@all)')).toBe(true);
    expect(mentionsAll('ops@all.example')).toBe(false);
    expect(mentionsAll('@allison hi')).toBe(false);
    expect(mentionsAll('@all-hands')).toBe(false);
    expect(mentionedEmpIds('@all and @ACV-0006')).toEqual(['ACV-0006']);
  });

  it('subscriptions and their costs are kept in PKR only: a missing currency means PKR, USD is refused with a plain message', () => {
    const cost = { amount: '18145.00', estimated: true };
    expect(subscriptionCostSchema.parse(cost).currency).toBe('PKR');
    const refused = subscriptionCostSchema.safeParse({ ...cost, currency: 'USD' });
    expect(refused.success).toBe(false);
    expect(JSON.stringify(refused.error?.issues)).toContain('kept in PKR');
    const sub = { vendor: 'Apollo.io', product: 'Sales', category: 'sales_tools', ownerEmpId: 'ACV-0009', plan: 'Plan 3', cost: '18145.00', period: 'monthly', renewalDate: '2027-01-03', alertDaysBefore: 7 };
    expect(subscriptionSchema.parse(sub).currency).toBe('PKR');
    expect(subscriptionSchema.safeParse({ ...sub, currency: 'PKR' }).success).toBe(true);
    expect(subscriptionSchema.safeParse({ ...sub, currency: 'USD' }).success).toBe(false);
  });
});
describe('Module 14 part 1: conversation and message contracts', () => {
  const key = '3f2b8c1e-5a4d-4e6b-9c7a-1d2e3f4a5b6c';

  it('message text is plain text of 1 to 4,000 characters; Windows line endings become new lines', () => {
    expect(sendMessageSchema.parse({ clientKey: key, body: 'line one\r\nline two' }).body).toBe('line one\nline two');
    expect(sendMessageSchema.safeParse({ clientKey: key, body: 'x'.repeat(MESSAGE_MAX_LENGTH) }).success).toBe(true);
    expect(sendMessageSchema.safeParse({ clientKey: key, body: 'x'.repeat(MESSAGE_MAX_LENGTH + 1) }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ clientKey: key, body: '   \n ' }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ clientKey: key, body: 'bell\u0007' }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ clientKey: 'not-a-uuid', body: 'hi' }).success).toBe(false);
    // HTML is just text: it is kept as typed and shown as text, never interpreted.
    expect(sendMessageSchema.parse({ clientKey: key, body: '<b>bold</b>' }).body).toBe('<b>bold</b>');
    expect(editMessageSchema.safeParse({ body: '' }).success).toBe(false);
  });

  it('mentions are Emp-ID tokens, never names', () => {
    expect(mentionedEmpIds('@ACV-0006 and @ACV-0007, again @ACV-0006')).toEqual(['ACV-0006', 'ACV-0007']);
    expect(mentionedEmpIds('@Fahad and email@ACV-00 and @ACV-00061x')).toEqual(['ACV-00061']);
    expect(mentionedEmpIds('no mentions')).toEqual([]);
  });

  it('a conversation is a DM, a group or a channel with the right fields', () => {
    expect(createConversationSchema.safeParse({ kind: 'dm', empId: 'ACV-0006' }).success).toBe(true);
    expect(createConversationSchema.safeParse({ kind: 'dm', empId: 'Fahad' }).success).toBe(false);
    expect(createConversationSchema.safeParse({ kind: 'group', memberEmpIds: [] }).success).toBe(false);
    expect(createConversationSchema.safeParse({ kind: 'group', memberEmpIds: ['ACV-0006', 'ACV-0006'] }).success).toBe(false);
    expect(createConversationSchema.safeParse({ kind: 'channel', scope: 'department', name: 'eng', departmentId: 'dep-eng' }).success).toBe(true);
    expect(createConversationSchema.safeParse({ kind: 'channel', scope: 'department', name: 'eng' }).success).toBe(false);
    expect(createConversationSchema.safeParse({ kind: 'channel', scope: 'project', name: 'web', projectName: 'Website', projectCode: 'WEB-1' }).success).toBe(true);
    expect(createConversationSchema.safeParse({ kind: 'channel', scope: 'project', name: 'web' }).success).toBe(false);
    expect(createConversationSchema.safeParse({ kind: 'channel', scope: 'project', name: 'web', projectName: 'Website', departmentId: 'dep-eng' }).success).toBe(false);
  });

  it('reactions are emoji; history uses before or after; read positions are whole numbers', () => {
    for (const ok of ['👍', '🎉', '❤️', '👍🏽', '🇵🇰']) expect(reactionEmojiSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of ['ok', '<b>', '', '1', '#']) expect(reactionEmojiSchema.safeParse(bad).success, bad).toBe(false);
    expect(messageHistoryQuerySchema.parse({ before: '10' })).toEqual({ before: 10, limit: 50 });
    expect(messageHistoryQuerySchema.safeParse({ before: '10', after: '2' }).success).toBe(false);
    expect(markSeqSchema.safeParse({ seq: -1 }).success).toBe(false);
    expect(messageSearchQuerySchema.safeParse({ q: 'a' }).success).toBe(false);
  });

  it('message events carry ids and Emp-IDs, never the text', () => {
    const created = {
      ...base,
      type: 'comms.message.created',
      payload: { conversationId: key, conversationKind: 'dm', messageId: key, seq: 1, authorEmpId: 'ACV-0006', parentMessageId: null, mentionedEmpIds: [] },
    };
    expect(outboxEventSchema.safeParse(created).success).toBe(true);
    expect(Object.keys(commsMessageCreatedV1.shape.payload.shape)).not.toContain('body');
    expect(outboxEventSchema.safeParse({ ...created, payload: { ...created.payload, seq: 0 } }).success).toBe(false);
    const removed = { ...base, type: 'comms.member.removed', payload: { conversationId: key, empId: 'ACV-0008', byEmpId: 'ACV-0006', reason: 'removed' } };
    expect(outboxEventSchema.safeParse(removed).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...removed, payload: { ...removed.payload, reason: 'kicked' } }).success).toBe(false);
  });
});

describe('Module 14, part 2: live delivery contract', () => {
  it('fixes the agreed socket limits and the passive-read header', async () => {
    const rt = await import('./realtime');
    expect(rt.MAX_SOCKETS_PER_PERSON).toBe(5);
    expect(rt.SOCKET_EVENTS_PER_SECOND).toBe(20);
    expect(rt.REALTIME_PATH).toBe('/socket.io');
    expect(rt.PASSIVE_REQUEST_HEADER).toBe('x-aceva-passive');
  });

  it('lets a browser send only the catch-up request; everything else is a change and goes through REST', async () => {
    const rt = await import('./realtime');
    expect([...rt.CLIENT_EVENTS]).toEqual(['sync']);
  });

  it('names every refusal a screen must handle', async () => {
    const rt = await import('./realtime');
    expect(rt.realtimeRefusalSchema.options.sort()).toEqual(
      ['auth_incomplete', 'forbidden', 'origin_not_allowed', 'realtime_unavailable', 'too_many_attempts', 'too_many_connections', 'unauthenticated'].sort(),
    );
    expect(rt.realtimeRefusalSchema.safeParse('kicked').success).toBe(false);
  });
});

describe('Module 14, part 2: message change events', () => {
  it('describe a change by ids only, never the text', async () => {
    const { outboxEventSchema } = await import('./events');
    const base = { id: '7f2c1f1e-1d2a-4f61-9c0e-4c3b9a5d1e10', version: 1, occurredAt: '2026-11-20T10:00:00.000Z', actor: 'ACV-0006' };
    const ids = { conversationId: '1b0b6b4e-2a7c-4d3e-9a6f-0c1d2e3f4a5b', messageId: '2c1c7c5f-3b8d-4e4f-8b7a-1d2e3f4a5b6c' };
    for (const change of ['edited', 'deleted', 'removed', 'reaction', 'pinned', 'unpinned']) {
      expect(outboxEventSchema.safeParse({ ...base, type: 'comms.message.changed', payload: { ...ids, change } }).success).toBe(true);
    }
    expect(outboxEventSchema.safeParse({ ...base, type: 'comms.message.changed', payload: { ...ids, change: 'renamed' } }).success).toBe(false);
    // Unknown keys (such as a body) are not part of the event.
    const parsed = outboxEventSchema.parse({ ...base, type: 'comms.message.changed', payload: { ...ids, change: 'edited', body: 'secret' } });
    expect(parsed.payload).not.toHaveProperty('body');
  });
});

describe('Module 4 event contracts', () => {
  it('a logout can end for every reason Module 4 understands, including from another device and after too many wrong codes', () => {
    const reasons = ['user', 'idle_timeout', 'max_duration', 'password_changed', 'forced', 'employee_left', 'user_other_device', 'too_many_wrong_codes'];
    for (const reason of reasons) {
      const event = { ...base, type: 'auth.logout', payload: { empId: 'ACV-0007', sessionId: base.id, reason } };
      expect(outboxEventSchema.safeParse(event).success).toBe(true);
    }
    expect(outboxEventSchema.safeParse({ ...base, type: 'auth.logout', payload: { empId: 'ACV-0007', sessionId: base.id, reason: 'shut_laptop' } }).success).toBe(false);
  });

  it('accepts a security event by an administrator and by the system', () => {
    const byAdmin = { ...base, type: 'auth.security', payload: { empId: 'ACV-0011', kind: 'account_locked', byEmpId: 'ACV-0003' } };
    const bySystem = { ...base, actor: 'system', type: 'auth.security', payload: { empId: 'ACV-0011', kind: 'account_locked', byEmpId: null } };
    expect(outboxEventSchema.safeParse(byAdmin).success).toBe(true);
    expect(outboxEventSchema.safeParse(bySystem).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...byAdmin, payload: { ...byAdmin.payload, kind: 'password_shown' } }).success).toBe(false);
  });

  it('accepts a flagged activity and a raised alert, never with internal UUIDs as Emp-IDs', () => {
    const flagged = { ...base, type: 'activity.flagged', payload: { eventId: base.id, empId: 'ACV-0008', kind: 'finance_blocked', at: base.occurredAt, module: 'Ledger', rows: null } };
    expect(outboxEventSchema.safeParse(flagged).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...flagged, payload: { ...flagged.payload, empId: base.id } }).success).toBe(false);
    const raised = { ...base, type: 'activity.alert.raised', payload: { alertId: base.id, kind: 'new_device', severity: 'medium', empId: 'ACV-0008' } };
    expect(outboxEventSchema.safeParse(raised).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...raised, payload: { ...raised.payload, severity: 'critical' } }).success).toBe(false);
  });
});

describe('Module 4 request contracts', () => {
  it('a logout without a body is a plain logout; the browser may say it timed out, and nothing else', () => {
    expect(logoutRequestSchema.parse(undefined)).toEqual({});
    expect(logoutRequestSchema.parse({})).toEqual({});
    expect(logoutRequestSchema.parse({ reason: 'idle_timeout', financeScreen: true })).toEqual({ reason: 'idle_timeout', financeScreen: true });
    expect(logoutRequestSchema.safeParse({ reason: 'forced' }).success).toBe(false);
    expect(logoutRequestSchema.safeParse({ reason: 'idle_timeout', extra: 1 }).success).toBe(false);
    expect(logoutRequestSchema.safeParse({ financeScreen: 'yes' }).success).toBe(false);
  });

  it('a heartbeat carries only a yes/no, nothing else (no keystrokes, no screen content)', () => {
    expect(heartbeatRequestSchema.safeParse({ active: true }).success).toBe(true);
    expect(heartbeatRequestSchema.safeParse({ active: 'yes' }).success).toBe(false);
    expect(heartbeatRequestSchema.safeParse({ active: true, keys: 'abc' }).success).toBe(false);
  });

  it('a screen view is a label and an optional page path', () => {
    expect(screenViewRequestSchema.safeParse({ screen: 'My tasks', path: '/tasks' }).success).toBe(true);
    expect(screenViewRequestSchema.safeParse({ screen: '' }).success).toBe(false);
    expect(screenViewRequestSchema.safeParse({ screen: 'Ledger', path: 'finance/ledger' }).success).toBe(false);
  });

  it('a browser signal is a kind, a screen label and a duration or a tab label: nothing about other tabs, no page content', () => {
    const screen = { screen: 'Tasks', path: '/tasks' };
    expect(browserSignalRequestSchema.safeParse({ kind: 'away', how: 'tab', ...screen }).success).toBe(true);
    expect(browserSignalRequestSchema.safeParse({ kind: 'away', how: 'window', ...screen, section: 'Board' }).success).toBe(true);
    expect(browserSignalRequestSchema.safeParse({ kind: 'back', awaySeconds: 840, ...screen }).success).toBe(true);
    expect(browserSignalRequestSchema.safeParse({ kind: 'section', section: 'Alerts', screen: 'Activity', path: '/activity' }).success).toBe(true);
    // the browser can only say HOW the tab left the front, never where it went
    expect(browserSignalRequestSchema.safeParse({ kind: 'away', how: 'tab', ...screen, url: 'https://example.com', title: 'Some other tab' }).success).toBe(false);
    expect(browserSignalRequestSchema.safeParse({ kind: 'away', how: 'newtab', ...screen }).success).toBe(false);
    expect(browserSignalRequestSchema.safeParse({ kind: 'back', awaySeconds: -1, ...screen }).success).toBe(false);
    expect(browserSignalRequestSchema.safeParse({ kind: 'back', awaySeconds: 86_401, ...screen }).success).toBe(false);
    expect(browserSignalRequestSchema.safeParse({ kind: 'back', awaySeconds: 1.5, ...screen }).success).toBe(false);
    expect(browserSignalRequestSchema.safeParse({ kind: 'section', section: '', screen: 'Activity' }).success).toBe(false);
    expect(browserSignalRequestSchema.safeParse({ kind: 'section', section: 'x'.repeat(61), screen: 'Activity' }).success).toBe(false);
    expect(browserSignalRequestSchema.safeParse({ kind: 'section', section: 'Alerts', screen: 'Activity', keys: 'abc' }).success).toBe(false);
    expect(browserSignalRequestSchema.safeParse({ kind: 'screenshot', screen: 'Tasks' }).success).toBe(false);
    expect(browserSignalRequestSchema.safeParse({ kind: 'away', how: 'tab', screen: 'Tasks', path: 'tasks' }).success).toBe(false);
  });

  it('a site signal is only a host name: no address, path, port, title or page content', () => {
    const ok = (body: unknown) => browserSignalRequestSchema.safeParse(body).success;
    expect(ok({ kind: 'site', host: 'github.com' })).toBe(true);
    expect(ok({ kind: 'site', host: 'mail.google.com' })).toBe(true);
    expect(ok({ kind: 'site', host: 'localhost', own: true })).toBe(true);
    expect(ok({ kind: 'site', host: '192.168.1.20' })).toBe(true);
    expect(ok({ kind: 'site', host: 'xn--bcher-kva.example' })).toBe(true);
    expect(ok({ kind: 'site', host: null })).toBe(true); // another app, or a page that is not a website
    expect(browserSignalRequestSchema.parse({ kind: 'site', host: ' GitHub.COM ' })).toEqual({ kind: 'site', host: 'github.com' });
    expect(ok({ kind: 'site' })).toBe(false); // a site signal must say a host or null
    expect(ok({ kind: 'site', host: '' })).toBe(false);
    expect(ok({ kind: 'site', host: 'https://github.com' })).toBe(false);
    expect(ok({ kind: 'site', host: 'github.com/notifications?id=7' })).toBe(false);
    expect(ok({ kind: 'site', host: 'github.com:8080' })).toBe(false);
    expect(ok({ kind: 'site', host: 'my page title' })).toBe(false);
    expect(ok({ kind: 'site', host: '-bad.example' })).toBe(false);
    expect(ok({ kind: 'site', host: 'a..b' })).toBe(false);
    expect(ok({ kind: 'site', host: `${'a'.repeat(64)}.com` })).toBe(false);
    expect(ok({ kind: 'site', host: 'github.com', title: 'Pull requests', url: 'https://github.com/x' })).toBe(false);
  });

  it('an app signal is only a program name: no path, address, window title, mail address or extra field', () => {
    const ok = (body: unknown) => browserSignalRequestSchema.safeParse(body).success;
    for (const app of ['Microsoft Excel', 'Visual Studio Code', 'Google Chrome', 'WhatsApp', 'Notepad++', 'Adobe Acrobat (64-bit)', "Microsoft Teams", 'Pomodoro-Timer 2', 'Büro Manager']) {
      expect(ok({ kind: 'app', app }), app).toBe(true);
    }
    expect(ok({ kind: 'app', app: null })).toBe(true); // the screen is locked, or a system window
    expect(browserSignalRequestSchema.parse({ kind: 'app', app: '  Microsoft Excel ' })).toEqual({ kind: 'app', app: 'Microsoft Excel' });
    expect(ok({ kind: 'app' })).toBe(false);
    expect(ok({ kind: 'app', app: '' })).toBe(false);
    expect(ok({ kind: 'app', app: 'C:\\Program Files\\Excel\\excel.exe' })).toBe(false); // a path
    expect(ok({ kind: 'app', app: 'Budget 2026.xlsx - Excel / confidential' })).toBe(false); // a window title with a slash
    expect(ok({ kind: 'app', app: 'Re: salary slip - someone@example.com' })).toBe(false); // an email subject
    expect(ok({ kind: 'app', app: 'https://example.com' })).toBe(false);
    expect(ok({ kind: 'app', app: 'x'.repeat(61) })).toBe(false);
    expect(ok({ kind: 'app', app: ' Excel' + '\n' + 'secret' })).toBe(false);
    expect(ok({ kind: 'app', app: 'Excel', host: 'github.com' })).toBe(false);
    expect(ok({ kind: 'app', app: 'Excel', url: 'https://example.com' })).toBe(false);
    // a window title may come with the name (the server cleans it); it must be text and not endless
    expect(ok({ kind: 'app', app: 'Microsoft Excel', title: 'Budget 2026.xlsx - Excel' })).toBe(true);
    expect(ok({ kind: 'app', app: null, title: 'x' })).toBe(true);
    expect(ok({ kind: 'app', app: 'Excel', title: 42 })).toBe(false);
    expect(ok({ kind: 'app', app: 'Excel', title: 'x'.repeat(501) })).toBe(false);
  });

  it('a window title is cleaned before it is kept: links, emails and long numbers are hidden, and browsers and password managers have none', () => {
    expect(cleanWindowTitle('Budget 2026.xlsx - Excel')).toBe('Budget 2026.xlsx - Excel');
    expect(cleanWindowTitle('Re: salary slip - someone@example.com - Outlook')).toBe('Re: salary slip - [email] - Outlook');
    expect(cleanWindowTitle('Call 0300-1234567 about invoice')).toBe('Call [number] about invoice');
    expect(cleanWindowTitle('Card 4111 1111 1111 1111 expires 12/28')).toBe('Card [number] expires 12/28');
    expect(cleanWindowTitle('CNIC 42201-1234567-1')).toBe('CNIC [number]');
    expect(cleanWindowTitle('Order 1234567 and 12 34')).toBe('Order 1234567 and 12 34'); // under eight digits is kept
    expect(cleanWindowTitle('Open https://bank.example/login?token=abc and www.example.com/x now')).toBe('Open [link] and [link] now');
    expect(cleanWindowTitle('  Notes\u0000 \u0007 \n  today  ')).toBe('Notes today');
    expect(cleanWindowTitle('x'.repeat(400))).toHaveLength(WINDOW_TITLE_MAX);
    expect(cleanWindowTitle('   \u0000 ')).toBeNull();
    expect(cleanWindowTitle('')).toBeNull();
    // what is left never holds an address, an email or a long number
    for (const raw of ['a@b.co 99999999', 'https://x.y/z', 'mail me: john.doe+tag@sub.example.org', '1 2 3 4 5 6 7 8 9']) {
      expect(cleanWindowTitle(raw) ?? '').not.toMatch(/@|https?:|\d{8}/);
    }
    // browsers (the title would be the page title) and password managers never have a title; a program that is not one does
    for (const app of ['Google Chrome', 'Google Chrome for Testing', 'Microsoft Edge', 'Mozilla Firefox', 'Brave Browser', 'Opera', 'Vivaldi', 'KeePassXC', '1Password', 'Bitwarden', 'My Password Safe']) {
      expect(usableWindowTitle(app, 'Inbox (3) - private'), app).toBeNull();
    }
    for (const app of ['Microsoft Excel', 'Visual Studio Code', 'Notepad', 'Knowledge Base Viewer', 'Windows Explorer']) {
      expect(usableWindowTitle(app, 'Budget 2026.xlsx'), app).toBe('Budget 2026.xlsx');
    }
    expect(usableWindowTitle(null, 'Lock screen')).toBeNull();
    expect(usableWindowTitle('Microsoft Excel', null)).toBeNull();
    expect(usableWindowTitle('Microsoft Excel', undefined)).toBeNull();
  });

  it('the action list has the browser action once, and an account is in one of four states', () => {
    expect(ACTIVITY_ACTIONS.filter((a) => a === 'browser')).toHaveLength(1);
    expect(new Set(ACTIVITY_ACTIONS).size).toBe(ACTIVITY_ACTIONS.length);
    expect([...LOGIN_ACCOUNT_STATUSES]).toEqual(['new', 'active', 'locked', 'disabled']);
  });

  it('activity search treats empty filters as "any"', () => {
    const parsed = activityEventsQuerySchema.parse({ action: '', source: '', module: 'People', from: '2026-11-01', to: '2026-11-07' });
    expect(parsed).toEqual({ module: 'People', from: '2026-11-01', to: '2026-11-07' });
    expect(activityEventsQuerySchema.safeParse({ action: 'teleport' }).success).toBe(false);
    expect(activityEventsQuerySchema.safeParse({ empId: '42' }).success).toBe(false);
  });

  it('summaries need a date range that runs forwards', () => {
    expect(summariesQuerySchema.safeParse({ from: '2026-11-01', to: '2026-11-07', scope: 'team' }).success).toBe(true);
    expect(summariesQuerySchema.safeParse({ from: '2026-11-08', to: '2026-11-07' }).success).toBe(false);
  });

  it('checking an alert needs a note; an export log needs a row count and a format', () => {
    expect(checkAlertRequestSchema.safeParse({ note: 'Confirmed with the employee' }).success).toBe(true);
    expect(checkAlertRequestSchema.safeParse({ note: '  ' }).success).toBe(false);
    expect(exportLogRequestSchema.safeParse({ rows: 120, format: 'xlsx' }).success).toBe(true);
    expect(exportLogRequestSchema.safeParse({ rows: -1, format: 'xlsx' }).success).toBe(false);
    expect(exportLogRequestSchema.safeParse({ rows: 1, format: 'docx' }).success).toBe(false);
  });

  it('the activity search offers every module the server records, including Org (structure changes), and none twice', () => {
    expect(ACTIVITY_MODULES).toEqual(expect.arrayContaining(['Org', 'Home', 'Login', 'People', 'Ledger', 'Banking', 'Payroll', 'Statements', 'Sales', 'Announcements']));
    expect(new Set(ACTIVITY_MODULES).size).toBe(ACTIVITY_MODULES.length);
    // Every label is a valid search filter
    for (const module of ACTIVITY_MODULES) expect(activityEventsQuerySchema.safeParse({ module }).success).toBe(true);
  });
});

describe('Module 5 task contracts', () => {
  const task = '7d3f1c9a-2b4e-4a6d-8c1f-0e5a9b7c3d21';
  const create = { title: 'Fix login bug', assignee: 'ACV-0007', size: 'M', estimatedHours: 16, startDate: '2026-11-16T04:00:00.000Z', deadline: '2026-11-19T13:00:00.000Z' };

  it('creating a task needs a title, an assignee below you, a size, hours and a deadline; defaults are filled in', () => {
    const parsed = createTaskRequestSchema.parse(create);
    expect(parsed).toMatchObject({ priority: 'medium', description: '', checklist: [] });
    expect(createTaskRequestSchema.safeParse({ ...create, assignee: undefined }).success).toBe(false);
    expect(createTaskRequestSchema.safeParse({ ...create, assignee: '7' }).success).toBe(false);
    expect(createTaskRequestSchema.safeParse({ ...create, size: 'XXL' }).success).toBe(false);
    expect(createTaskRequestSchema.safeParse({ ...create, deadline: '2026-11-15T13:00:00.000Z' }).success).toBe(false);
    expect(createTaskRequestSchema.safeParse({ ...create, deadline: 'next week' }).success).toBe(false);
    expect(createTaskRequestSchema.safeParse({ ...create, estimatedHours: 0 }).success).toBe(false);
    expect(createTaskRequestSchema.safeParse({ ...create, surprise: 1 }).success).toBe(false);
  });

  it('refuses dates outside the years 2020 to 2100 (a far-off deadline such as 9999-12-31 is never a plan)', () => {
    for (const deadline of ['9999-12-31T00:00:00.000Z', '2101-01-01T00:00:00.000Z', '1999-12-31T23:59:59.000Z']) {
      expect(createTaskRequestSchema.safeParse({ ...create, startDate: '2026-11-16T04:00:00.000Z', deadline }).success).toBe(false);
      expect(updateTaskRequestSchema.safeParse({ deadline, reason: 'Client moved the date' }).success).toBe(false);
      expect(requestExtensionRequestSchema.safeParse({ requestedDeadline: deadline, reason: 'Waiting for the API keys' }).success).toBe(false);
    }
    expect(createTaskRequestSchema.safeParse({ ...create, startDate: '1970-01-01T00:00:00.000Z' }).success).toBe(false);
    expect(createTaskRequestSchema.safeParse({ ...create, deadline: '2100-12-31T23:59:59.000Z' }).success).toBe(true);
    expect(updateTaskRequestSchema.safeParse({ deadline: '2100-12-31T23:59:59.000Z', reason: 'Client moved the date' }).success).toBe(true);
  });

  it('a personal to-do has no assignee and never repeats', () => {
    const todo = { ...create, assignee: '', personal: true };
    expect(createTaskRequestSchema.safeParse(todo).success).toBe(true);
    expect(createTaskRequestSchema.safeParse({ ...todo, assignee: 'ACV-0007' }).success).toBe(false);
    expect(createTaskRequestSchema.safeParse({ ...todo, repeat: { every: 'week', on: 1 } }).success).toBe(false);
  });

  it('a repeat rule is weekly on a weekday 1 to 7 or monthly on a day 1 to 28, with an optional stop date', () => {
    expect(repeatRuleSchema.safeParse({ every: 'week', on: 1 }).success).toBe(true);
    expect(repeatRuleSchema.safeParse({ every: 'week', on: 1, until: '2027-03-01' }).success).toBe(true);
    expect(repeatRuleSchema.safeParse({ every: 'week', on: 8 }).success).toBe(false);
    expect(repeatRuleSchema.safeParse({ every: 'month', on: 28 }).success).toBe(true);
    expect(repeatRuleSchema.safeParse({ every: 'month', on: 29 }).success).toBe(false);
    expect(repeatRuleSchema.safeParse({ every: 'year', on: 1 }).success).toBe(false);
  });

  it('an empty edit is refused; the reason for a deadline change is checked by the server (a personal to-do needs none)', () => {
    expect(updateTaskRequestSchema.safeParse({ deadline: '2026-11-20T13:00:00.000Z', reason: 'Client moved the date' }).success).toBe(true);
    expect(updateTaskRequestSchema.safeParse({ deadline: '2026-11-20T13:00:00.000Z' }).success).toBe(true);
    expect(updateTaskRequestSchema.safeParse({ reason: 'Because' }).success).toBe(false);
    expect(updateTaskRequestSchema.safeParse({ title: 'New title' }).success).toBe(true);
  });

  it('approve needs a rating from 1 to 5; rework, hold and cancel need a reason', () => {
    expect(approveTaskRequestSchema.safeParse({ rating: 5, comment: 'Great' }).success).toBe(true);
    expect(approveTaskRequestSchema.safeParse({ rating: 0 }).success).toBe(false);
    expect(approveTaskRequestSchema.safeParse({ rating: 6 }).success).toBe(false);
    expect(approveTaskRequestSchema.safeParse({ rating: 3.5 }).success).toBe(false);
    expect(approveTaskRequestSchema.safeParse({}).success).toBe(false);
    expect(reasonActionRequestSchema.safeParse({ reason: 'Tests are missing' }).success).toBe(true);
    expect(reasonActionRequestSchema.safeParse({ reason: '  ' }).success).toBe(false);
    expect(reasonActionRequestSchema.safeParse({}).success).toBe(false);
  });

  it('an extension asks for a new date and says why; a comment cannot be empty', () => {
    expect(requestExtensionRequestSchema.safeParse({ requestedDeadline: '2026-11-25T13:00:00.000Z', reason: 'Waiting for the API keys' }).success).toBe(true);
    expect(requestExtensionRequestSchema.safeParse({ requestedDeadline: '2026-11-25T13:00:00.000Z' }).success).toBe(false);
    expect(addCommentRequestSchema.safeParse({ body: 'Thanks @Mariam' }).success).toBe(true);
    expect(addCommentRequestSchema.safeParse({ body: '   ' }).success).toBe(false);
  });

  it('the task list treats empty filters as "any" and only knows the three scopes', () => {
    expect(taskListQuerySchema.parse({})).toEqual({ scope: 'mine' });
    expect(taskListQuerySchema.parse({ scope: 'team', status: '', assignee: 'ACV-0008', includePersonal: 'true' })).toEqual({ scope: 'team', assignee: 'ACV-0008', includePersonal: true });
    expect(taskListQuerySchema.safeParse({ scope: 'everyone' }).success).toBe(false);
    expect(taskListQuerySchema.safeParse({ status: 'late' }).success).toBe(false);
  });

  it('the task list can ask for open tasks only, or for the closed ones older than 90 days too', () => {
    expect(taskListQuerySchema.parse({ open: 'true', closed: 'all' })).toEqual({ scope: 'mine', open: true, closed: 'all' });
    expect(taskListQuerySchema.parse({ open: '', closed: '' })).toEqual({ scope: 'mine' });
    expect(taskListQuerySchema.parse({ closed: 'recent' })).toEqual({ scope: 'mine', closed: 'recent' });
    expect(taskListQuerySchema.safeParse({ closed: 'never' }).success).toBe(false);
    expect(taskListQuerySchema.safeParse({ open: 'maybe' }).success).toBe(false);
  });

  it('a size rule change needs a reason and at least one change', () => {
    expect(updateSizeRuleRequestSchema.safeParse({ hours: 20, reason: 'Our M tasks run longer' }).success).toBe(true);
    expect(updateSizeRuleRequestSchema.safeParse({ reason: 'Our M tasks run longer' }).success).toBe(false);
    expect(updateSizeRuleRequestSchema.safeParse({ hours: 20 }).success).toBe(false);
    expect(updateSizeRuleRequestSchema.safeParse({ points: -1, reason: 'Our M tasks run longer' }).success).toBe(false);
  });

  it('an approval decision may carry a rating, a reason and a comment, and nothing else', () => {
    expect(decideApprovalRequestSchema.parse(undefined)).toEqual({});
    expect(decideApprovalRequestSchema.safeParse({ rating: 4, comment: 'Good' }).success).toBe(true);
    expect(decideApprovalRequestSchema.safeParse({ rating: 9 }).success).toBe(false);
    expect(decideApprovalRequestSchema.safeParse({ secret: 1 }).success).toBe(false);
  });

  it('the task events accept Emp-IDs, never internal UUIDs, and carry what Module 6 needs', () => {
    const approved = {
      ...base,
      type: 'task.approved',
      payload: {
        taskId: task, number: 'TSK-0001', assignee: 'ACV-0007', reviewer: 'ACV-0004', rating: 4, size: 'M', points: 3, estimatedHours: 16,
        deadline: '2026-11-19T13:00:00.000Z', originalDeadline: '2026-11-18T13:00:00.000Z', startedAt: '2026-11-16T05:00:00.000Z', submittedAt: '2026-11-19T10:00:00.000Z',
        onTime: true, extensionsCount: 1, reworkCount: 0,
      },
    };
    expect(outboxEventSchema.safeParse(approved).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...approved, payload: { ...approved.payload, rating: 6 } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...approved, payload: { ...approved.payload, assignee: task } }).success).toBe(false);
    const reworked = { ...base, type: 'task.reworked', payload: { taskId: task, number: 'TSK-0001', assignee: 'ACV-0007', reviewer: 'ACV-0004', reason: 'Tests missing', reworkCount: 1 } };
    expect(outboxEventSchema.safeParse(reworked).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...reworked, payload: { ...reworked.payload, reworkCount: 0 } }).success).toBe(false);
    const reminder = { ...base, actor: 'system', type: 'task.reminder.due', payload: { taskId: task, number: 'TSK-0001', kind: 'overdue', recipients: ['ACV-0007', 'ACV-0004'], deadline: '2026-11-19T13:00:00.000Z', day: '2026-11-20' } };
    expect(outboxEventSchema.safeParse(reminder).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...reminder, payload: { ...reminder.payload, recipients: [] } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...reminder, payload: { ...reminder.payload, kind: 'whenever' } }).success).toBe(false);
  });
});

describe('Module 6 request contracts', () => {
  it('the live figures and the scorecard list take an optional Emp-ID; empty filters mean "any"; latest accepts 1 or true', () => {
    expect(liveQuerySchema.parse({})).toEqual({});
    expect(liveQuerySchema.parse({ empId: '' })).toEqual({});
    expect(liveQuerySchema.safeParse({ empId: 'not-an-id' }).success).toBe(false);
    expect(scorecardListQuerySchema.parse({ empId: 'ACV-0007', latest: '1' })).toEqual({ empId: 'ACV-0007', latest: true });
    expect(scorecardListQuerySchema.parse({ latest: 'false', month: '2026-10', limit: '12' })).toEqual({ latest: false, month: '2026-10', limit: 12 });
    expect(scorecardListQuerySchema.safeParse({ month: '2026-13' }).success).toBe(false);
    expect(scorecardListQuerySchema.safeParse({ limit: '500' }).success).toBe(false);
  });

  it('a remark needs some words; a release and an acknowledgement may carry a note but need none', () => {
    expect(scorecardRemarkRequestSchema.safeParse({ remark: 'ok' }).success).toBe(false);
    expect(scorecardRemarkRequestSchema.safeParse({ remark: 'Steady month, keep going.' }).success).toBe(true);
    expect(releaseScorecardRequestSchema.parse(undefined)).toEqual({});
    expect(releaseScorecardRequestSchema.safeParse({ remark: 'Good.' }).success).toBe(true);
    expect(acknowledgeScorecardRequestSchema.parse(undefined)).toEqual({});
    expect(acknowledgeScorecardRequestSchema.safeParse({ comment: 'Thanks.' }).success).toBe(true);
    expect(acknowledgeScorecardRequestSchema.safeParse({ comment: 'Thanks.', extra: 1 }).success).toBe(false);
  });

  it('a dispute names the scorecard, a task number and a real reason', () => {
    const ok = { scorecardId: '3f2b8c1e-5a4d-4e6b-9c7a-1d2e3f4a5b6c', taskNumber: 'TSK-0142', reason: 'The client changed the brief twice.' };
    expect(raiseDisputeRequestSchema.safeParse(ok).success).toBe(true);
    expect(raiseDisputeRequestSchema.safeParse({ ...ok, taskNumber: 'TODO-0001' }).success).toBe(false);
    expect(raiseDisputeRequestSchema.safeParse({ ...ok, scorecardId: 'sc_0006_2026-10' }).success).toBe(false);
    expect(raiseDisputeRequestSchema.safeParse({ ...ok, reason: 'no' }).success).toBe(false);
  });

  it('a decision keeps the rating or changes it; the new rating is 1 to 5 and the reason is required', () => {
    expect(decideDisputeRequestSchema.safeParse({ change: false, decision: 'Rating kept.' }).success).toBe(true);
    expect(decideDisputeRequestSchema.safeParse({ change: true, decision: 'Fair point.', newRating: 4 }).success).toBe(true);
    expect(decideDisputeRequestSchema.safeParse({ change: true, decision: 'Fair point.', newRating: 6 }).success).toBe(false);
    expect(decideDisputeRequestSchema.safeParse({ change: true, decision: 'Fair point.', newRating: 3.5 }).success).toBe(false);
    expect(decideDisputeRequestSchema.safeParse({ change: false, decision: '' }).success).toBe(false);
    expect(disputeListQuerySchema.parse({ status: '' })).toEqual({});
    expect(disputeListQuerySchema.safeParse({ status: 'whatever' }).success).toBe(false);
  });

  it('new score weights name a kind, whole-number weights and a reason (the server checks the sum of 100 and the metric names)', () => {
    const ok = { kind: 'standard', weights: { quality: 35, onTime: 25, completion: 20, rework: 10, attendance: 10 }, reason: 'Deadlines matter more' };
    expect(saveScoreWeightsRequestSchema.safeParse(ok).success).toBe(true);
    expect(saveScoreWeightsRequestSchema.safeParse({ ...ok, kind: 'executive' }).success).toBe(false);
    expect(saveScoreWeightsRequestSchema.safeParse({ ...ok, weights: { quality: '35' } }).success).toBe(false);
    expect(saveScoreWeightsRequestSchema.safeParse({ ...ok, reason: '' }).success).toBe(false);
    expect(saveScoreWeightsRequestSchema.safeParse({ ...ok, departmentId: 'dep-eng' }).success).toBe(false);
    expect(saveScoreWeightsRequestSchema.safeParse({ ...ok, departmentId: '3f2b8c1e-5a4d-4e6b-9c7a-1d2e3f4a5b6c' }).success).toBe(true);
    expect(scoreWeightsQuerySchema.parse({ kind: '', departmentId: '' })).toEqual({});
  });
});

describe('Module 6 event contracts', () => {
  const card = { scorecardId: '3f2b8c1e-5a4d-4e6b-9c7a-1d2e3f4a5b6c', empId: 'ACV-0007', month: '2026-10', kind: 'standard' };

  it('a draft scorecard names the reviewer (none for the Director) and may have no score', () => {
    const drafted = { ...base, actor: 'system', type: 'scorecard.drafted', payload: { ...card, reviewer: 'ACV-0004', score: 84.6, taskCount: 6, smallSample: false } };
    expect(outboxEventSchema.safeParse(drafted).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...drafted, payload: { ...drafted.payload, reviewer: null, score: null } }).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...drafted, payload: { ...drafted.payload, score: 120 } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...drafted, payload: { ...drafted.payload, month: '2026-10-01' } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...drafted, payload: { ...drafted.payload, reviewer: card.scorecardId } }).success).toBe(false);
  });

  it('released and acknowledged scorecards', () => {
    const released = { ...base, type: 'scorecard.released', payload: { ...card, releasedBy: 'ACV-0004', automatic: false, hasRemark: true } };
    expect(outboxEventSchema.safeParse(released).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...released, actor: 'system', payload: { ...released.payload, releasedBy: null, automatic: true } }).success).toBe(true);
    const acknowledged = { ...base, actor: 'ACV-0007', type: 'scorecard.acknowledged', payload: { ...card, reviewer: 'ACV-0004', hasComment: false } };
    expect(outboxEventSchema.safeParse(acknowledged).success).toBe(true);
  });

  it('disputes: raised, and decided with the score before and after', () => {
    const raised = {
      ...base,
      actor: 'ACV-0007',
      type: 'scorecard.dispute_raised',
      payload: { disputeId: card.scorecardId, scorecardId: card.scorecardId, empId: 'ACV-0007', month: '2026-10', taskId: card.scorecardId, taskNumber: 'TSK-0142', ratingAtRaise: 3, decider: 'ACV-0003' },
    };
    expect(outboxEventSchema.safeParse(raised).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...raised, payload: { ...raised.payload, ratingAtRaise: 0 } }).success).toBe(false);
    const decided = {
      ...base,
      type: 'scorecard.dispute_decided',
      payload: { disputeId: card.scorecardId, scorecardId: card.scorecardId, empId: 'ACV-0007', month: '2026-10', taskNumber: 'TSK-0142', decision: 'changed', decidedBy: 'ACV-0003', ratingBefore: 3, ratingAfter: 5, scoreBefore: 80.1, scoreAfter: 83.4 },
    };
    expect(outboxEventSchema.safeParse(decided).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...decided, payload: { ...decided.payload, decision: 'upheld', ratingAfter: null, scoreBefore: null, scoreAfter: null } }).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...decided, payload: { ...decided.payload, decision: 'maybe' } }).success).toBe(false);
  });

  it('a new version of the score weights', () => {
    const created = {
      ...base,
      type: 'score_weights.created',
      payload: { versionId: card.scorecardId, kind: 'sales', departmentId: null, versionNo: 2, weights: { activity: 20, meetings: 25, won: 30, dataQuality: 10, attendance: 15 }, previousVersionId: card.scorecardId },
    };
    expect(outboxEventSchema.safeParse(created).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...created, payload: { ...created.payload, weights: { activity: 0.2 } } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...created, payload: { ...created.payload, versionNo: 0 } }).success).toBe(false);
  });
});

describe('Module 15.1: leads and companies contracts', () => {
  it('normalises emails and website domains for the duplicate check, without guessing', async () => {
    const { normalizeEmail, websiteDomain } = await import('./sales');
    expect(normalizeEmail('  Ayesha.Khan@Acme.COM ')).toBe('ayesha.khan@acme.com');
    expect(normalizeEmail('a+b@x.io')).toBe('a+b@x.io'); // "+" and dots are kept: no rule says otherwise
    expect(websiteDomain('https://www.Acme.com/about?x=1')).toBe('acme.com');
    expect(websiteDomain('acme.com')).toBe('acme.com');
    expect(websiteDomain('http://WWW.acme.co.uk.')).toBe('acme.co.uk');
    expect(websiteDomain('shop.acme.com')).toBe('shop.acme.com'); // sub-domains are not merged
    expect(websiteDomain('localhost')).toBeNull();
    expect(websiteDomain('http://192.168.1.10')).toBeNull();
    expect(websiteDomain('ftp://acme.com')).toBeNull();
    expect(websiteDomain('not a website')).toBeNull();
    expect(websiteDomain('   ')).toBeNull();
  });

  it('a lead needs a name and a source from the plan list; email, website and LinkedIn must be real addresses', async () => {
    const { createSalesLeadSchema, SALES_LEAD_SOURCES } = await import('./sales');
    expect([...SALES_LEAD_SOURCES]).toEqual(['apollo', 'fiverr', 'linkedin', 'referral', 'website', 'field', 'walk_in', 'hubspot']);
    const ok = createSalesLeadSchema.parse({ fullName: ' Ayesha Khan ', source: 'linkedin', email: 'ayesha@acme.com', company: { name: 'Acme', website: 'acme.com' } });
    expect(ok.fullName).toBe('Ayesha Khan');
    expect(createSalesLeadSchema.parse({ fullName: 'A', source: 'walk_in', email: '' }).email).toBeNull();
    expect(createSalesLeadSchema.safeParse({ fullName: 'A', source: 'cold_call' }).success).toBe(false);
    expect(createSalesLeadSchema.safeParse({ fullName: '  ', source: 'website' }).success).toBe(false);
    expect(createSalesLeadSchema.safeParse({ fullName: 'A', source: 'website', email: 'not-an-email' }).success).toBe(false);
    expect(createSalesLeadSchema.safeParse({ fullName: 'A', source: 'website', company: { name: 'X', website: 'nope' } }).success).toBe(false);
    expect(createSalesLeadSchema.safeParse({ fullName: 'A', source: 'website', companyId: '00000000-0000-4000-8000-000000000000', company: { name: 'X' } }).success).toBe(false);
    expect(createSalesLeadSchema.safeParse({ fullName: 'A', source: 'website', ownerEmpId: 'bob' }).success).toBe(false);
  });

  it('edits name the version they read and change something; reassigning needs a reason', async () => {
    const { updateSalesLeadSchema, updateSalesCompanySchema, reassignSalesLeadSchema, salesDuplicateCheckSchema } = await import('./sales');
    expect(updateSalesLeadSchema.safeParse({ notes: 'Called' }).success).toBe(false);
    expect(updateSalesLeadSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(updateSalesLeadSchema.parse({ phone: null, version: 2 })).toMatchObject({ phone: null, version: 2 });
    expect(updateSalesCompanySchema.safeParse({ version: 1 }).success).toBe(false);
    expect(reassignSalesLeadSchema.safeParse({ toEmpId: 'ACV-0012', reason: 'ok', version: 1 }).success).toBe(false);
    expect(reassignSalesLeadSchema.safeParse({ toEmpId: 'ACV-0012', reason: 'Taking over the account', version: 1 }).success).toBe(true);
    expect(salesDuplicateCheckSchema.safeParse({}).success).toBe(false);
  });

  it('the settings start with no shared domains (nothing invented); entries must be plain domains', async () => {
    const { salesSettingsSchema, SALES_SETTINGS_DEFAULTS } = await import('./sales');
    expect(SALES_SETTINGS_DEFAULTS.sharedWebsiteDomains).toEqual([]);
    expect(salesSettingsSchema.parse({ sharedWebsiteDomains: ['Fiverr.com'] }).sharedWebsiteDomains).toEqual(['fiverr.com']);
    expect(salesSettingsSchema.safeParse({ sharedWebsiteDomains: ['https://fiverr.com'] }).success).toBe(false);
    expect(salesSettingsSchema.safeParse({ sharedWebsiteDomains: ['www.fiverr.com'] }).success).toBe(false);
    expect(salesSettingsSchema.safeParse({ sharedWebsiteDomains: ['a.com', 'a.com'] }).success).toBe(false);
  });
});

describe('Module 15.2: deals and pipeline contracts', () => {
  it('the eight stages of the plan, in order; six are open', async () => {
    const { SALES_DEAL_STAGES, SALES_OPEN_STAGES, isOpenDealStage, SALES_DEAL_SERVICES } = await import('./sales');
    expect([...SALES_DEAL_STAGES]).toEqual(['new', 'contacted', 'replied', 'meeting_booked', 'proposal_sent', 'negotiation', 'won', 'lost']);
    expect([...SALES_OPEN_STAGES]).toEqual(['new', 'contacted', 'replied', 'meeting_booked', 'proposal_sent', 'negotiation']);
    expect(isOpenDealStage('won')).toBe(false);
    expect(isOpenDealStage('lost')).toBe(false);
    expect([...SALES_DEAL_SERVICES]).toEqual(['website', 'custom_software', 'ai_automation', 'mobile_app', 'ecommerce']);
  });

  it('a deal needs a service, an amount in PKR, dates and a next step (USD is refused: sales values are kept in PKR)', async () => {
    const { createSalesDealSchema } = await import('./sales');
    const ok = { leadId: '00000000-0000-4000-8000-000000000001', service: 'website', value: '1500.50', currency: 'PKR', expectedClose: '2026-12-31', nextStep: 'Call', nextStepDate: '2026-12-08' };
    expect(createSalesDealSchema.safeParse(ok).success).toBe(true);
    expect(createSalesDealSchema.parse({ ...ok, currency: undefined }).currency).toBe('PKR'); // left out means PKR
    expect(createSalesDealSchema.safeParse({ ...ok, currency: 'USD' }).success).toBe(false);
    expect(createSalesDealSchema.safeParse({ ...ok, currency: 'EUR' }).success).toBe(false);
    expect(createSalesDealSchema.safeParse({ ...ok, value: '12.345' }).success).toBe(false);
    expect(createSalesDealSchema.safeParse({ ...ok, value: '-1' }).success).toBe(false);
    expect(createSalesDealSchema.safeParse({ ...ok, nextStep: ' ' }).success).toBe(false);
    expect(createSalesDealSchema.safeParse({ ...ok, nextStepDate: '08/12/2026' }).success).toBe(false);
  });

  it('Won is never a move; Lost needs a reason; edits and decisions name a version; sending back needs a reason', async () => {
    const { moveSalesDealSchema, updateSalesDealSchema, rejectSalesWonSchema, salesDealVersionSchema } = await import('./sales');
    expect(moveSalesDealSchema.safeParse({ toStage: 'won', version: 1 }).success).toBe(false);
    expect(moveSalesDealSchema.safeParse({ toStage: 'lost', version: 1 }).success).toBe(false);
    expect(moveSalesDealSchema.safeParse({ toStage: 'lost', lostReason: 'Price', version: 1 }).success).toBe(true);
    expect(moveSalesDealSchema.safeParse({ toStage: 'contacted', version: 1 }).success).toBe(true);
    expect(moveSalesDealSchema.safeParse({ toStage: 'contacted' }).success).toBe(false);
    expect(updateSalesDealSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(rejectSalesWonSchema.safeParse({ reason: 'no', version: 1 }).success).toBe(false);
    expect(salesDealVersionSchema.safeParse({ version: 0 }).success).toBe(false);
  });

  it('lost reasons and the re-contact period start unset (nothing invented); stored settings without them still read', async () => {
    const { salesSettingsSchema, SALES_SETTINGS_DEFAULTS } = await import('./sales');
    // M15.5 adds the archive period, whose default is the plan's own 12 months (approved decision 9)
    expect(SALES_SETTINGS_DEFAULTS).toEqual({ sharedWebsiteDomains: [], lostReasons: [], recontactMonths: null, archiveMonths: 12 });
    expect(salesSettingsSchema.parse({ sharedWebsiteDomains: [] })).toEqual({ sharedWebsiteDomains: [], lostReasons: [], recontactMonths: null, archiveMonths: 12 });
    expect(salesSettingsSchema.safeParse({ sharedWebsiteDomains: [], lostReasons: ['Price', 'price'], recontactMonths: 6 }).success).toBe(false);
    expect(salesSettingsSchema.safeParse({ sharedWebsiteDomains: [], lostReasons: ['Price'], recontactMonths: 0 }).success).toBe(false);
  });
});

describe('Module 15.3: activities and follow-ups contracts', () => {
  it('the manual kinds of the plan (and Fiverr), a follow-up kind, and the sources; contacts move a deal forward', async () => {
    const { SALES_MANUAL_ACTIVITY_KINDS, SALES_ACTIVITY_KINDS, SALES_ACTIVITY_SOURCES, SALES_ACTIVITY_STAGE } = await import('./sales');
    expect([...SALES_MANUAL_ACTIVITY_KINDS]).toEqual(['call', 'email_sent', 'reply', 'meeting', 'linkedin', 'whatsapp', 'fiverr', 'proposal', 'note']);
    expect(SALES_ACTIVITY_KINDS).toContain('follow_up');
    expect([...SALES_ACTIVITY_SOURCES]).toEqual(['manual', 'apollo', 'millionverifier', 'mailbox', 'hubspot']);
    expect(SALES_ACTIVITY_STAGE).toEqual({ call: 'contacted', email_sent: 'contacted', linkedin: 'contacted', whatsapp: 'contacted', fiverr: 'contacted', reply: 'replied' });
  });

  it('a reply moves a deal only from Contacted (never New straight to Replied); the reasons a stage stays are named', async () => {
    const { SALES_ACTIVITY_MOVES_FROM, SALES_STAGE_NOT_CHANGED_REASONS } = await import('./sales');
    expect(SALES_ACTIVITY_MOVES_FROM).toEqual({ reply: ['contacted'] });
    expect([...SALES_STAGE_NOT_CHANGED_REASONS]).toEqual(['deal_closed', 'won_pending', 'not_forward', 'needs_contacted']);
  });

  it('a logged activity: a manual kind and a summary; a meeting date only on a meeting; a web link only on a proposal', async () => {
    const { logSalesActivitySchema } = await import('./sales');
    expect(logSalesActivitySchema.safeParse({ kind: 'call', summary: 'Called' }).success).toBe(true);
    expect(logSalesActivitySchema.safeParse({ kind: 'follow_up', summary: 'Done' }).success).toBe(false); // written by the follow-up route only
    expect(logSalesActivitySchema.safeParse({ kind: 'bounce', summary: 'x' }).success).toBe(false); // Module 16
    expect(logSalesActivitySchema.safeParse({ kind: 'call', summary: ' ' }).success).toBe(false);
    expect(logSalesActivitySchema.safeParse({ kind: 'meeting', summary: 'Booked', meetingAt: '2026-12-10T10:00:00+05:00' }).success).toBe(true);
    expect(logSalesActivitySchema.safeParse({ kind: 'call', summary: 'x x', meetingAt: '2026-12-10T10:00:00Z' }).success).toBe(false);
    expect(logSalesActivitySchema.safeParse({ kind: 'proposal', summary: 'Sent', proposalUrl: 'https://docs.example.com/p' }).success).toBe(true);
    expect(logSalesActivitySchema.safeParse({ kind: 'proposal', summary: 'Sent', proposalUrl: 'ftp://docs.example.com/p' }).success).toBe(false);
    expect(logSalesActivitySchema.safeParse({ kind: 'note', summary: 'x x', proposalUrl: 'https://docs.example.com/p' }).success).toBe(false);
    expect(logSalesActivitySchema.safeParse({ kind: 'call', summary: 'x x', at: 'yesterday' }).success).toBe(false);
  });

  it('completing a follow-up names the next step, its date and the version; the list query has safe defaults', async () => {
    const { completeSalesFollowUpSchema, salesFollowUpListQuerySchema } = await import('./sales');
    expect(completeSalesFollowUpSchema.safeParse({ nextStep: 'Send scope', nextStepDate: '2026-12-10', version: 3 }).success).toBe(true);
    expect(completeSalesFollowUpSchema.safeParse({ nextStep: 'Send scope', nextStepDate: '2026-12-10' }).success).toBe(false);
    expect(salesFollowUpListQuerySchema.parse({})).toEqual({ scope: 'mine', status: 'all' });
    expect(salesFollowUpListQuerySchema.safeParse({ scope: 'everyone' }).success).toBe(false);
  });
});

describe('Module 15.4: do-not-contact and import contracts', () => {
  it('masks an email to its first character and domain, never more', async () => {
    const { maskEmail } = await import('./sales');
    expect(maskEmail(' Ayesha.Khan@Northwind.co.uk ')).toBe('a***@northwind.co.uk');
    expect(maskEmail('x@y.test')).toBe('x***@y.test');
    expect(maskEmail('not-an-email')).toBe('***');
  });

  it('a reason is required to mark a lead or add an email; the email must be a real address', async () => {
    const { markSalesLeadDncSchema, addSalesDncEmailSchema } = await import('./sales');
    expect(markSalesLeadDncSchema.safeParse({ reason: 'Asked us not to' }).success).toBe(true);
    expect(markSalesLeadDncSchema.safeParse({ reason: ' x ' }).success).toBe(false);
    expect(addSalesDncEmailSchema.safeParse({ email: ' a@b.test ', reason: 'Unsubscribed' }).success).toBe(true);
    expect(addSalesDncEmailSchema.safeParse({ email: 'a@', reason: 'Unsubscribed' }).success).toBe(false);
  });

  it('blocks only the approved outgoing kinds; sources and limits are the approved ones', async () => {
    const c = await import('./sales');
    expect([...c.SALES_DNC_BLOCKED_KINDS]).toEqual(['call', 'email_sent', 'linkedin', 'whatsapp', 'meeting', 'proposal']);
    expect([...c.SALES_DNC_SOURCES]).toEqual(['manual', 'apollo', 'mailbox']);
    expect([...c.SALES_IMPORT_COLUMNS]).toEqual(['name', 'email', 'company', 'website', 'country', 'title', 'source']);
    expect([c.SALES_IMPORT_MAX_BYTES, c.SALES_IMPORT_MAX_ROWS, c.SALES_IMPORT_PREVIEW_MINUTES]).toEqual([2 * 1024 * 1024, 5000, 30]);
    expect([...c.SALES_IMPORT_ROW_STATUSES]).toEqual(['ok', 'duplicate', 'repeated', 'dnc', 'invalid']);
  });

  it('a preview names a valid source for the file; the owner is optional', async () => {
    const { salesImportPreviewSchema } = await import('./sales');
    expect(salesImportPreviewSchema.safeParse({ source: 'apollo' }).success).toBe(true);
    expect(salesImportPreviewSchema.safeParse({ source: 'apollo', ownerEmpId: 'ACV-0009' }).success).toBe(true);
    expect(salesImportPreviewSchema.safeParse({ source: 'newsletter' }).success).toBe(false);
    expect(salesImportPreviewSchema.safeParse({}).success).toBe(false);
  });
});

describe('Module 15.5: archiving and leavers contracts', () => {
  it('the archive period is a setting: 12 months by default, 1 to 120', async () => {
    const { salesSettingsSchema, SALES_SETTINGS_DEFAULTS } = await import('./sales');
    expect(SALES_SETTINGS_DEFAULTS.archiveMonths).toBe(12);
    expect(salesSettingsSchema.parse({ sharedWebsiteDomains: [] }).archiveMonths).toBe(12);
    expect(salesSettingsSchema.safeParse({ sharedWebsiteDomains: [], archiveMonths: 6 }).success).toBe(true);
    for (const bad of [0, 121, 1.5]) expect(salesSettingsSchema.safeParse({ sharedWebsiteDomains: [], archiveMonths: bad }).success, String(bad)).toBe(false);
  });

  it('archiving removes exactly the approved contact details; the reasons are named', async () => {
    const c = await import('./sales');
    expect([...c.SALES_ARCHIVE_CLEARED_FIELDS]).toEqual(['email', 'phone', 'linkedinUrl']);
    expect([...c.SALES_ARCHIVE_REASONS]).toEqual(['inactive']);
    expect([...c.SALES_REASSIGNMENT_ISSUE_REASONS]).toEqual(['no_recipient']);
  });
});

describe('Module 15.6: targets, daily log, proof and report contracts', () => {
  it('daily metrics are the plan’s four; emails checked is not measured; monthly are meetings, proposals and deals won', async () => {
    const c = await import('./sales');
    expect([...c.SALES_DAILY_METRICS]).toEqual(['leadsAdded', 'emailsChecked', 'emailsSent', 'followUpsDone']);
    expect([...c.SALES_UNMEASURED_METRICS]).toEqual(['emailsChecked']);
    expect([...c.SALES_MONTHLY_METRICS]).toEqual(['meetingsBooked', 'proposalsSent', 'wonValue']);
    expect([...c.SALES_LOG_FIELDS]).toEqual(['linkedin', 'whatsapp', 'fiverr', 'calls', 'fieldVisits']);
    expect([...c.SALES_PROOF_STATUSES]).toEqual(['open', 'answered', 'closed']);
  });

  it('targets are whole numbers from 0 to 10,000 (null clears one); a deals-won target needs a positive amount in PKR', async () => {
    const { setSalesDailyTargetsSchema, setSalesMonthlyTargetsSchema } = await import('./sales');
    const base = { empId: 'ACV-0009', effectiveFrom: '2026-12-10' };
    expect(setSalesDailyTargetsSchema.safeParse({ ...base, leadsAdded: 30, emailsChecked: null }).success).toBe(true);
    for (const bad of [-1, 10_001, 2.5]) expect(setSalesDailyTargetsSchema.safeParse({ ...base, leadsAdded: bad }).success, String(bad)).toBe(false);
    expect(setSalesDailyTargetsSchema.safeParse(base).success).toBe(false); // nothing to set
    expect(setSalesMonthlyTargetsSchema.safeParse({ empId: 'ACV-0009', month: '2026-12', wonValue: { amount: '5000.00', currency: 'PKR' } }).success).toBe(true);
    expect(setSalesMonthlyTargetsSchema.safeParse({ empId: 'ACV-0009', month: '2026-12', wonValue: { amount: '5000.00' } }).success).toBe(true); // left out means PKR
    expect(setSalesMonthlyTargetsSchema.safeParse({ empId: 'ACV-0009', month: '2026-12', wonValue: { amount: '5000.00', currency: 'USD' } }).success).toBe(false);
    expect(setSalesMonthlyTargetsSchema.safeParse({ empId: 'ACV-0009', month: '2026-12', wonValue: { amount: '0', currency: 'PKR' } }).success).toBe(false);
    expect(setSalesMonthlyTargetsSchema.safeParse({ empId: 'ACV-0009', month: '2026-12', wonValue: { amount: '10.00', currency: 'EUR' } }).success).toBe(false);
    expect(setSalesMonthlyTargetsSchema.safeParse({ empId: 'ACV-0009', month: '2026-13', meetingsBooked: 2 }).success).toBe(false);
  });

  it('a log names the version it read and has counts from 0 to 1,000; proof notes need a reason', async () => {
    const { submitSalesDailyLogSchema, requestSalesProofSchema, answerSalesProofSchema } = await import('./sales');
    const log = { linkedin: 1, whatsapp: 0, fiverr: 0, calls: 2, fieldVisits: 0, version: 0 };
    expect(submitSalesDailyLogSchema.safeParse(log).success).toBe(true);
    expect(submitSalesDailyLogSchema.safeParse({ ...log, version: undefined }).success).toBe(false);
    expect(submitSalesDailyLogSchema.safeParse({ ...log, calls: 1001 }).success).toBe(false);
    expect(requestSalesProofSchema.safeParse({ empId: 'ACV-0009', day: '2026-12-08', note: 'ok' }).success).toBe(false);
    expect(answerSalesProofSchema.safeParse({ answer: 'Sent by message' }).success).toBe(true);
  });

  it('the two new notification types exist and are not essential (people may switch their emails off)', async () => {
    const n = await import('./notifications');
    for (const t of ['sales_daily_report', 'sales_proof_requested'] as const) {
      expect(n.notificationTypeSchema.safeParse(t).success, t).toBe(true);
      expect(n.isEssentialNotificationType(t), t).toBe(false);
    }
  });
});

describe('Module 15.7: commission contracts', () => {
  it('a rule is a percentage from 0.01 to 100 with at most 2 decimals, a day and a reason', async () => {
    const { setSalesCommissionRuleSchema } = await import('./sales');
    const ok = { ratePercent: '10', effectiveFrom: '2026-12-11', reason: 'Approved company rate' };
    expect(setSalesCommissionRuleSchema.safeParse(ok).success).toBe(true);
    expect(setSalesCommissionRuleSchema.safeParse({ ...ok, ratePercent: '7.50' }).success).toBe(true);
    for (const ratePercent of ['0', '0.00', '100.01', '10.555', '-1', 'ten', '']) expect(setSalesCommissionRuleSchema.safeParse({ ...ok, ratePercent }).success, ratePercent).toBe(false);
    expect(setSalesCommissionRuleSchema.safeParse({ ...ok, reason: 'ok' }).success).toBe(false);
    expect(setSalesCommissionRuleSchema.safeParse({ ...ok, effectiveFrom: '11/12/2026' }).success).toBe(false);
  });

  it('decisions name the version read; rejecting, holding and the leaver decision need a reason', async () => {
    const { approveSalesCommissionSchema, decideSalesCommissionSchema, salesCommissionLeaverDecisionSchema } = await import('./sales');
    expect(approveSalesCommissionSchema.safeParse({ version: 2 }).success).toBe(true);
    expect(approveSalesCommissionSchema.safeParse({}).success).toBe(false);
    // the Owner's approval of the Director's own line carries a reason (at least 5 characters)
    expect(approveSalesCommissionSchema.safeParse({ version: 2, reason: 'Signed off by the Owner' }).success).toBe(true);
    expect(approveSalesCommissionSchema.safeParse({ version: 2, reason: 'ok' }).success).toBe(false);
    expect(decideSalesCommissionSchema.safeParse({ reason: 'The client asked for a refund', version: 3 }).success).toBe(true);
    expect(decideSalesCommissionSchema.safeParse({ reason: 'no', version: 3 }).success).toBe(false);
    expect(salesCommissionLeaverDecisionSchema.safeParse({ decision: 'pay', reason: 'Final settlement', version: 2 }).success).toBe(true);
    expect(salesCommissionLeaverDecisionSchema.safeParse({ decision: 'split', reason: 'Final settlement', version: 2 }).success).toBe(false);
  });

  it('the statuses are fixed, and the earner notification exists and is not essential', async () => {
    const { SALES_COMMISSION_STATUSES } = await import('./sales');
    expect(SALES_COMMISSION_STATUSES).toEqual(['waiting_rate', 'calculated', 'approved', 'rejected', 'held', 'included']);
    const n = await import('./notifications');
    expect(n.notificationTypeSchema.safeParse('sales_commission_decided').success).toBe(true);
    expect(n.isEssentialNotificationType('sales_commission_decided')).toBe(false);
  });
});

describe('journal entry notes', () => {
  const A = '3f0f8e1c-5b7a-4c1e-9a52-0a1b2c3d4e5f';
  const B = '7a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const entry = (extra: Record<string, unknown> = {}) => ({
    date: '2026-10-15',
    description: 'Hosting',
    lines: [{ accountId: A, debit: '100.00' }, { accountId: B, credit: '100.00' }],
    ...extra,
  });

  it('is optional', () => {
    const r = createEntrySchema.safeParse(entry());
    expect(r.success).toBe(true);
    expect(r.success && r.data.notes).toBeUndefined();
  });

  it('is trimmed, and keeps line breaks inside', () => {
    const r = createEntrySchema.parse(entry({ notes: ['  Line one', 'Line two  '].join(String.fromCharCode(10)) }));
    expect(r.notes).toBe(['Line one', 'Line two'].join(String.fromCharCode(10)));
  });

  it('allows 2000 characters and refuses 2001, counted after trimming', () => {
    expect(createEntrySchema.safeParse(entry({ notes: 'a'.repeat(2000) })).success).toBe(true);
    expect(createEntrySchema.safeParse(entry({ notes: `  ${'a'.repeat(2000)}  ` })).success).toBe(true);
    const long = createEntrySchema.safeParse(entry({ notes: 'a'.repeat(2001) }));
    expect(long.success).toBe(false);
    expect(!long.success && long.error.issues[0]?.path).toEqual(['notes']);
  });

  it('must be text', () => {
    for (const notes of [5, true, ['a'], { a: 1 }, null]) expect(createEntrySchema.safeParse(entry({ notes })).success, JSON.stringify(notes)).toBe(false);
  });

  it('is part of editing a draft too, with the same limit', () => {
    const { submit: _ignored, ...edit } = entry({ notes: 'Edited note' }) as Record<string, unknown>;
    void _ignored;
    expect(updateEntrySchema.parse(edit).notes).toBe('Edited note');
    expect(updateEntrySchema.safeParse({ ...edit, notes: 'a'.repeat(2001) }).success).toBe(false);
  });
});

describe('finance notes', () => {
  const U = '3f0f8e1c-5b7a-4c1e-9a52-0a1b2c3d4e5f';
  const V = '7a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const NL = String.fromCharCode(10);

  describe('the shared rule', () => {
    it('trims, keeps line breaks inside, and allows blank (blank clears)', () => {
      expect(financeNoteSchema.parse('  One' + NL + 'Two  ')).toBe('One' + NL + 'Two');
      expect(financeNoteSchema.parse('   ')).toBe('');
      expect(financeNoteSchema.parse('')).toBe('');
    });

    it('allows 2000 characters after trimming and refuses 2001', () => {
      expect(financeNoteSchema.safeParse('a'.repeat(2000)).success).toBe(true);
      expect(financeNoteSchema.safeParse(`  ${'a'.repeat(2000)}  `).success).toBe(true);
      expect(financeNoteSchema.safeParse('a'.repeat(2001)).success).toBe(false);
    });

    it('refuses a payment card number anywhere in the text, but not other long numbers', () => {
      expect(financeNoteSchema.safeParse('Customer paid by card 4111 1111 1111 1111 today').success).toBe(false);
      expect(financeNoteSchema.safeParse('4111-1111-1111-1111').success).toBe(false);
      expect(financeNoteSchema.safeParse('Transfer TT-778899 on 2026-11-18, invoice 20261118001').success).toBe(true);
      expect(financeNoteSchema.safeParse('Account PK36SCBL0000001123456702').success).toBe(true);
    });

    it('says in plain words what to do, not only that it is refused', () => {
      const r = financeNoteSchema.safeParse('Customer card 4111 1111 1111 1111');
      expect(r.success).toBe(false);
      const message = !r.success ? r.error.issues[0]?.message ?? '' : '';
      expect(message).toBe(CARD_NUMBER_IN_NOTE_MESSAGE);
      expect(message).toMatch(/looks like a payment card number/);
      expect(message).toMatch(/last 4 digits/);
      expect(message).not.toMatch(/^Do not/); // not an order
    });

    it('refuses only digits that pass the card check: the same length that fails it is a normal note', () => {
      expect(financeNoteSchema.safeParse('Reference 4111111111111111').success).toBe(false); // passes the card check
      expect(financeNoteSchema.safeParse('Reference 4111111111111112').success).toBe(true); // 16 digits that do not
      expect(financeNoteSchema.safeParse('Invoice INV-2026-0001, 12 digits 202612031234').success).toBe(true);
    });

    it('still finds card numbers after the check moved to its own file', () => {
      expect(looksLikeCardNumber('4111111111111111')).toBe(true);
      expect(looksLikeCardNumber('4111111111111112')).toBe(false);
      expect(containsCardNumber('Card 4111 1111 1111 1111')).toBe(true);
    });

    it('must be text', () => {
      for (const notes of [5, true, ['a'], { a: 1 }, null, undefined]) expect(financeNoteSchema.safeParse(notes).success, JSON.stringify(notes)).toBe(false);
    });
  });

  describe('the "save the note" body', () => {
    it('takes only a note (blank clears) and nothing else', () => {
      expect(entityNotesSchema.safeParse({ notes: 'Paid late, agreed with the client' }).success).toBe(true);
      expect(entityNotesSchema.safeParse({ notes: '' }).success).toBe(true);
      expect(entityNotesSchema.safeParse({}).success).toBe(false);
      expect(entityNotesSchema.safeParse({ notes: 'x', total: '5' }).success).toBe(false);
      expect(entityNotesSchema.safeParse({ notes: 'a'.repeat(2001) }).success).toBe(false);
    });
  });

  describe('every record that gets a Notes box accepts it when created', () => {
    const cases: Array<[string, { parse: (v: unknown) => any; safeParse: (v: unknown) => { success: boolean } }, Record<string, unknown>]> = [
      ['account', createAccountSchema, { code: '5400', name: 'Hosting', group: 'expense' }],
      ['bank account', createBankAccountSchema, { code: '1010', name: 'Main bank', currency: 'PKR', bankName: 'Example Bank', accountNumber: 'PK36SCBL0000001123456702' }],
      ['client or vendor', createPartySchema, { kind: 'vendor', name: 'Example Hosting' }],
      ['project', createProjectSchema, { code: 'ACME-WEB', name: 'Acme website' }],
      ['bill', createBillSchema, { partyId: U, billDate: '2026-12-01', dueDate: '2026-12-15', accountId: V, description: 'Hosting', total: '100.00' }],
      ['payment', createPaymentSchema, { direction: 'made', partyId: U, bankAccountId: V, paymentDate: '2026-12-01', amount: '100.00' }],
    ];
    for (const [name, schema, base] of cases) {
      it(`${name}: optional, trimmed, 2000 at most, no card number`, () => {
        expect(schema.safeParse(base).success, 'without a note').toBe(true);
        expect(schema.parse({ ...base, notes: '  Pays monthly  ' }).notes).toBe('Pays monthly');
        expect(schema.safeParse({ ...base, notes: 'a'.repeat(2001) }).success).toBe(false);
        expect(schema.safeParse({ ...base, notes: 'Card 4111 1111 1111 1111' }).success).toBe(false);
      });
    }
  });

  describe('changing a client, vendor or project', () => {
    it('takes a note (blank clears) and leaves it alone when it is not sent', () => {
      expect(updatePartySchema.parse({ notes: 'Net 30' }).notes).toBe('Net 30');
      expect(updatePartySchema.parse({ notes: '' }).notes).toBe('');
      expect(updatePartySchema.parse({ name: 'New name' }).notes).toBeUndefined();
      // an edit never adds a currency of its own: a USD client or vendor must stay USD when only the name or the note changes
      expect('currency' in updatePartySchema.parse({ name: 'New name' })).toBe(false);
      expect('currency' in updatePartySchema.parse({ notes: 'Net 30' })).toBe(false);
      expect(updatePartySchema.parse({ currency: 'USD' }).currency).toBe('USD');
      expect(updateProjectSchema.parse({ notes: 'Fixed price' }).notes).toBe('Fixed price');
      expect(updateProjectSchema.parse({ archived: true }).notes).toBeUndefined();
      expect(updatePartySchema.safeParse({ notes: 'a'.repeat(2001) }).success).toBe(false);
      expect(updateProjectSchema.safeParse({ notes: 'Card 4111 1111 1111 1111' }).success).toBe(false);
    });
  });

  describe('invoices: the private note and the payment note', () => {
    const base = { requestKey: U, partyId: V, issueDate: '2026-12-01', termsDays: 14, lines: [{ description: 'Build', quantity: '1', unitPrice: '100.00' }] };
    it('has an internal note next to the customer note, trimmed and limited', () => {
      const r = createBillingInvoiceSchema.parse({ ...base, notes: 'Thank you', internalNotes: '  Customer asked to pay in two parts  ' });
      expect(r.notes).toBe('Thank you');
      expect(r.internalNotes).toBe('Customer asked to pay in two parts');
      expect(createBillingInvoiceSchema.parse(base).internalNotes).toBeUndefined();
      expect(createBillingInvoiceSchema.safeParse({ ...base, internalNotes: 'a'.repeat(2001) }).success).toBe(false);
      expect(createBillingInvoiceSchema.safeParse({ ...base, internalNotes: 'Card 4111 1111 1111 1111' }).success).toBe(false);
    });

    it('a payment can carry a note, with the same rules', () => {
      const p = { requestKey: U, bankAccountId: V, date: '2026-12-01', amount: '10.00', method: 'bank_transfer' };
      expect(recordInvoicePaymentSchema.parse({ ...p, notes: ' Part payment ' }).notes).toBe('Part payment');
      expect(recordInvoicePaymentSchema.safeParse({ ...p, notes: 'Card 4111 1111 1111 1111' }).success).toBe(false);
      expect(recordInvoicePaymentSchema.safeParse({ ...p, notes: 'a'.repeat(2001) }).success).toBe(false);
    });
  });
});

describe('Modules 10 to 12 event contracts', () => {
  const closed = { ...base, type: 'finance.period.closed', payload: { month: '2026-10', byEmpId: 'ACV-0003' } };
  const closeRequested = { ...base, actor: 'ACV-0010', type: 'finance.period.close_requested', payload: { month: '2026-10', byEmpId: 'ACV-0010' } };
  const submitted = {
    ...base,
    actor: 'ACV-0010',
    type: 'ledger.entry.submitted',
    payload: { entryNumber: 'JE-2026-0071', source: 'manual', makerEmpId: 'ACV-0010', requiredLevel: 2, ownerNotice: null },
  };
  const correctionRequested = {
    ...base,
    actor: 'ACV-0007',
    type: 'attendance.correction.requested',
    payload: { empId: 'ACV-0007', date: '2026-11-09', approverEmpId: 'ACV-0004' },
  };
  const integrity = {
    ...base,
    actor: 'system',
    type: 'audit.integrity.checked',
    payload: { ok: true, rows: 1204, headSeq: 1204, brokenAtSeq: null, reason: null },
  };
  const backupDone = { ...base, actor: 'system', type: 'backup.completed', payload: { kind: 'daily', ok: true, copiesKept: 31 } };
  const restoreTested = { ...base, type: 'backup.restore_tested', payload: { ok: true, byEmpId: 'ACV-0004' } };

  const all = [closed, closeRequested, submitted, correctionRequested, integrity, backupDone, restoreTested];

  it('accepts the documented payload of every new event', () => {
    for (const event of all) expect(outboxEventSchema.safeParse(event).success, event.type).toBe(true);
  });

  it('every new event is registered at version 1 only, in the map and in the union', () => {
    for (const event of all) {
      expect(Object.keys(outboxEventSchemas[event.type as keyof typeof outboxEventSchemas]), event.type).toEqual(['1']);
      expect(outboxEventSchema.safeParse({ ...event, version: 2 }).success, event.type).toBe(false);
    }
  });

  it('refuses an amount or any other field that is not documented, on every new event', () => {
    for (const event of all) {
      for (const extra of [{ amount: '1250.00' }, { totalAmount: 1250 }, { balance: '0.00' }, { entryId: base.id }]) {
        expect(outboxEventSchema.safeParse({ ...event, payload: { ...event.payload, ...extra } }).success, `${event.type} + ${Object.keys(extra)[0]}`).toBe(false);
      }
    }
  });

  it('refuses an internal UUID where an Emp-ID is required', () => {
    expect(outboxEventSchema.safeParse({ ...closed, payload: { ...closed.payload, byEmpId: base.id } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...closeRequested, payload: { ...closeRequested.payload, byEmpId: base.id } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...submitted, payload: { ...submitted.payload, makerEmpId: base.id } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...correctionRequested, payload: { ...correctionRequested.payload, empId: base.id } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...correctionRequested, payload: { ...correctionRequested.payload, approverEmpId: base.id } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...restoreTested, payload: { ok: true, byEmpId: base.id } }).success).toBe(false);
  });

  it('months and days have their fixed shape', () => {
    expect(outboxEventSchema.safeParse({ ...closed, payload: { ...closed.payload, month: '2026-10-01' } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...closed, payload: { ...closed.payload, month: '2026-13' } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...correctionRequested, payload: { ...correctionRequested.payload, date: '09/11/2026' } }).success).toBe(false);
  });

  it('ledger.entry.submitted: level 1 or 2, owner notice one of two reasons or null', () => {
    expect(outboxEventSchema.safeParse({ ...submitted, payload: { ...submitted.payload, requiredLevel: 1, ownerNotice: 'capital_or_loan' } }).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...submitted, payload: { ...submitted.payload, ownerNotice: 'large_amount' } }).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...submitted, payload: { ...submitted.payload, requiredLevel: 3 } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...submitted, payload: { ...submitted.payload, ownerNotice: 'big' } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...submitted, payload: { ...submitted.payload, approverLevel: 2 } }).success).toBe(false);
  });

  it('ledger.entry.submitted: an import reference is optional, 12 hex characters, never an id', () => {
    const accepts = (importRef: unknown) => outboxEventSchema.safeParse({ ...submitted, payload: { ...submitted.payload, importRef } }).success;
    expect(accepts('0b1c3a5277f4')).toBe(true);
    for (const bad of [base.id, '', '0B1C3A5277F4', '0b1c3a5277f', '0b1c3a5277f40', 'import:0b1c3a', 12, null]) expect(accepts(bad), String(bad)).toBe(false);
  });

  it('attendance.correction.requested names an approver (the request is refused when nobody is above)', () => {
    expect(outboxEventSchema.safeParse({ ...correctionRequested, payload: { ...correctionRequested.payload, approverEmpId: null } }).success).toBe(false);
  });

  it('attendance.correction.requested carries no internal id: a correction id is refused', () => {
    expect(outboxEventSchema.safeParse({ ...correctionRequested, payload: { ...correctionRequested.payload, correctionId: base.id } }).success).toBe(false);
    expect(JSON.stringify(correctionRequested.payload)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
  });

  it('audit.integrity.checked: a failed check may also name the newest broken row and the count, as whole numbers', () => {
    const broken = { ...integrity, payload: { ok: false, rows: 1204, headSeq: 1204, brokenAtSeq: 57, reason: 'hash_mismatch', newestBrokenAtSeq: 900, brokenRows: 2 } };
    expect(outboxEventSchema.safeParse(broken).success).toBe(true);
    for (const patch of [{ newestBrokenAtSeq: -1 }, { newestBrokenAtSeq: 1.5 }, { newestBrokenAtSeq: null }, { brokenRows: 0 }, { brokenRows: '2' }, { brokenRowIds: [57] }]) {
      expect(outboxEventSchema.safeParse({ ...broken, payload: { ...broken.payload, ...patch } }).success, JSON.stringify(patch)).toBe(false);
    }
  });

  it('audit.integrity.checked: a failure names where and why, and an empty chain has no head', () => {
    const broken = { ...integrity, payload: { ok: false, rows: 1204, headSeq: 1204, brokenAtSeq: 311, reason: 'hash_mismatch' } };
    expect(outboxEventSchema.safeParse(broken).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...integrity, payload: { ok: true, rows: 0, headSeq: null, brokenAtSeq: null, reason: null } }).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...broken, payload: { ...broken.payload, reason: 'tampered' } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...broken, payload: { ...broken.payload, rows: -1 } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...broken, payload: { ok: false, rows: 1204 } }).success).toBe(false);
  });

  it('backup events: a kind from the list, a count, and who did the restore test (null for the automatic check)', () => {
    expect(outboxEventSchema.safeParse({ ...backupDone, payload: { kind: 'monthly', ok: false, copiesKept: 0 } }).success).toBe(true);
    expect(outboxEventSchema.safeParse({ ...backupDone, payload: { kind: 'weekly', ok: true, copiesKept: 3 } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...backupDone, payload: { kind: 'daily', ok: true, copiesKept: 1.5 } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...backupDone, payload: { kind: 'daily', ok: 'yes', copiesKept: 3 } }).success).toBe(false);
    expect(outboxEventSchema.safeParse({ ...restoreTested, actor: 'system', payload: { ok: false, byEmpId: null } }).success).toBe(true);
  });
});
