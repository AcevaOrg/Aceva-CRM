"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isLive } from "@/lib/api/http";
import { useSession } from "@/lib/auth/session";
import { integrationsApi } from "./api";
import { salesToolsApi } from "./live-api";
import type { AddApolloAccountInput, AddMailboxInput, ConnectionPatch, ToolId } from "./types";

export const integrationKeys = {
  all: ["integrations"] as const,
  overview: (empId: string | null) => ["integrations", "overview", empId] as const,
  tool: (tool: ToolId) => ["integrations", "tool", tool] as const,
  runs: ["integrations", "runs"] as const,
  mailboxes: ["integrations", "mailboxes"] as const,
  unmatched: ["integrations", "unmatched"] as const,
};

export function useIntegrationsOverview() {
  const empId = useSession((s) => s.empId);
  return useQuery({ queryKey: integrationKeys.overview(empId), queryFn: () => integrationsApi.overview(), enabled: !!empId });
}

export function useTool(tool: ToolId) {
  return useQuery({ queryKey: integrationKeys.tool(tool), queryFn: () => integrationsApi.get(tool) });
}

export function useSyncRuns() {
  return useQuery({ queryKey: integrationKeys.runs, queryFn: () => integrationsApi.syncRuns() });
}

export function useMailboxes(enabled = true) {
  return useQuery({ queryKey: integrationKeys.mailboxes, queryFn: () => integrationsApi.mailboxes(), enabled });
}

export function useUnmatched() {
  return useQuery({ queryKey: integrationKeys.unmatched, queryFn: () => integrationsApi.unmatched() });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ["integrations"] });
    qc.invalidateQueries({ queryKey: ["sales"] });
  };
}

export function useSaveKey() {
  const done = useInvalidate();
  return useMutation({ mutationFn: ({ tool, key }: { tool: ToolId; key: string }) => integrationsApi.saveKey(tool, key), onSuccess: done });
}

/** Option B: add another Apollo account (step-up first). */
export function useAddApolloAccount() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (input: AddApolloAccountInput) => integrationsApi.addApolloAccount(input), onSuccess: done });
}

export function useRemoveConnection() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (tool: ToolId) => integrationsApi.removeConnection(tool), onSuccess: done });
}

/** A test changes what the connection may do next (turning on needs a passed test), so the screens reload. */
export function useTestConnection() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (tool: ToolId) => integrationsApi.test(tool), onSuccess: done });
}

export function useLinkUser() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: ({ tool, externalUserId, empId }: { tool: ToolId; externalUserId: string; empId: string | null }) => integrationsApi.linkUser(tool, externalUserId, empId),
    onSuccess: done,
  });
}

export function useUpdateConnection() {
  const done = useInvalidate();
  return useMutation({ mutationFn: ({ tool, patch }: { tool: ToolId; patch: ConnectionPatch }) => integrationsApi.update(tool, patch), onSuccess: done });
}

export function useSyncNow() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (tool: ToolId) => integrationsApi.syncNow(tool), onSettled: done });
}

export function usePauseMailbox() {
  const done = useInvalidate();
  return useMutation({ mutationFn: ({ id, paused }: { id: string; paused: boolean }) => integrationsApi.pauseMailbox(id, paused), onSuccess: done });
}

export function useAddMailbox() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (input: AddMailboxInput) => integrationsApi.addMailbox(input), onSuccess: done });
}

export function useSetMailboxOwner() {
  const done = useInvalidate();
  return useMutation({ mutationFn: ({ id, empId }: { id: string; empId: string | null }) => integrationsApi.setMailboxOwner(id, empId), onSuccess: done });
}

export function useChangeMailboxPassword() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: ({ id, password, imapHost }: { id: string; password: string; imapHost?: string }) => integrationsApi.changeMailboxPassword(id, password, imapHost),
    onSuccess: done,
  });
}

export function useRemoveMailbox() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (id: string) => integrationsApi.removeMailbox(id), onSuccess: done });
}

export function useTestMailbox() {
  const done = useInvalidate();
  return useMutation({ mutationFn: (id: string) => integrationsApi.testMailbox(id), onSuccess: done });
}

/* ---------- The sales team's side (live only: the screens show these cards when m16 is live) ---------- */

export function useToolStatus() {
  const viewer = useSession((s) => s.empId);
  return useQuery({ queryKey: ["integrations", "sales-status", viewer], queryFn: salesToolsApi.status, enabled: !!viewer && isLive("m16") });
}

export function useToolActivity(empId: string | undefined) {
  const viewer = useSession((s) => s.empId);
  return useQuery({ queryKey: ["integrations", "sales-activity", viewer, empId ?? null], queryFn: () => salesToolsApi.activity(empId), enabled: !!viewer && isLive("m16") });
}

/** HubSpot deals (shown only). Asked for only once HubSpot is connected. */
export function useHubspotDeals(empId: string | undefined, connected: boolean) {
  const viewer = useSession((s) => s.empId);
  return useQuery({ queryKey: ["integrations", "hubspot-deals", viewer, empId ?? null], queryFn: () => salesToolsApi.hubspotDeals(empId), enabled: !!viewer && connected && isLive("m16") });
}

export function useToolFlags() {
  const viewer = useSession((s) => s.empId);
  return useQuery({ queryKey: ["integrations", "sales-flags", viewer], queryFn: salesToolsApi.flags, enabled: !!viewer && isLive("m16") });
}

export function useFlagToolItem() {
  const done = useInvalidate();
  return useMutation({ mutationFn: ({ itemId, reason }: { itemId: string; reason: string }) => salesToolsApi.flag(itemId, reason), onSuccess: done });
}

export function useResolveToolFlag() {
  const done = useInvalidate();
  return useMutation({
    mutationFn: ({ flagId, resolution, note }: { flagId: string; resolution: "kept" | "excluded"; note: string }) => salesToolsApi.resolve(flagId, resolution, note),
    onSuccess: done,
  });
}
