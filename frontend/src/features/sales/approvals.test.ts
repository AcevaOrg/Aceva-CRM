import { afterEach, describe, expect, it, vi } from "vitest";
import type { Viewer } from "@/lib/auth/viewer";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("salesApprovals with Module 15 live", () => {
  it("lists nothing from the demo data: Won requests and commission lines come from the server", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "live");
    const { salesApprovals } = await import("./approvals");
    // The Director, who in the demo would be offered both kinds.
    const director = { employee: { empId: "ACV-0003" }, can: () => true } as unknown as Viewer;
    expect(salesApprovals.list(director)).toEqual([]);
  });
});
