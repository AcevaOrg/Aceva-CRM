import { APOLLO_TOOL, APOLLO_TOOL_PREFIX, isApolloTool, type IntegrationTool, type SalesActivitySource } from '@aceva/contracts';

/**
 * Module 16: names of connections now that there can be several Apollo accounts (Option B). Pure: no database, no network.
 * Every Apollo account is "Apollo" to the sales team (the timeline, activity tracking, the do-not-contact reason); the
 * team name is added where the CTO and the Director need to know which account it is (screens, alerts, notices).
 */

/** The connection's name on the screens and in alerts: "Apollo", "Apollo (Team Sara)", "MillionVerifier"... */
export function toolLabel(tool: IntegrationTool | string, displayName?: string | null): string {
  if (tool === 'millionverifier') return 'MillionVerifier';
  if (tool === 'mailboxes') return 'Outreach mailboxes';
  if (isApolloTool(tool)) {
    const team = displayName?.trim() || (tool === APOLLO_TOOL ? null : tool.slice(APOLLO_TOOL_PREFIX.length));
    return team ? `Apollo (${team})` : 'Apollo';
  }
  return tool;
}

/** The tool's name in a sentence about an item ("Email sent (Apollo)"). */
export function toolName(tool: IntegrationTool | string): string {
  if (tool === 'millionverifier') return 'MillionVerifier';
  if (tool === 'mailboxes') return 'outreach mailbox';
  return 'Apollo';
}

/** The source a tool's entries carry on a lead's timeline and in activity tracking (the same for every Apollo account). */
export function sourceOf(tool: IntegrationTool | string): Exclude<SalesActivitySource, 'manual'> {
  if (tool === 'millionverifier') return 'millionverifier';
  if (tool === 'mailboxes') return 'mailbox';
  return 'apollo';
}

/** A Prisma filter for every Apollo account ("apollo" and "apollo-..."). */
export const APOLLO_TOOLS_WHERE = { OR: [{ tool: APOLLO_TOOL }, { tool: { startsWith: APOLLO_TOOL_PREFIX } }] };

/** The tools that see emails (every Apollo account and the mailboxes): the same email from two of them counts once. */
export function isMailTool(tool: string): boolean {
  return tool === 'mailboxes' || isApolloTool(tool);
}

/** The order connections are shown in: the first Apollo account, the added ones by name, then the other tools. */
export function toolOrder(a: string, b: string): number {
  const rank = (t: string) => (t === APOLLO_TOOL ? 0 : isApolloTool(t) ? 1 : t === 'millionverifier' ? 2 : 3);
  return rank(a) - rank(b) || a.localeCompare(b);
}
