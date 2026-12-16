import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "My sales day" on the live system lists the real salespeople (GET /sales/targets/people), never the demo list
 * (ACV-0009, ACV-0012, ACV-0014), and opens the viewer's own day, or the first of their team.
 */
let me = "ACV-0021";
let team: string[] = [];

vi.mock("@/lib/api/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/http")>()),
  isLive: (m: string) => m === "m15",
}));
vi.mock("@/lib/auth/viewer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/viewer")>()),
  getViewer: () => ({ can: () => true, employee: { empId: me } }),
}));
vi.mock("./performance-live", () => ({
  performanceApi: {
    people: async () => {
      if (team.includes("fail")) throw new Error("The server could not be reached");
      return team.map((empId) => ({ empId, fullName: empId }));
    },
  },
}));

const { salesDayApi } = await import("./api");

beforeEach(() => {
  me = "ACV-0021";
  team = [];
});

describe("My sales day, live", () => {
  it("lists the salespeople the server names, not the demo IDs", async () => {
    team = ["ACV-0015", "ACV-0021"];
    expect(await salesDayApi.people()).toEqual(["ACV-0015", "ACV-0021"]);
  });

  it("a salesperson opens their own day, even when they are not in the demo list", async () => {
    team = ["ACV-0021"];
    expect((await salesDayApi.myDay())?.empId).toBe("ACV-0021");
  });

  it("a manager opens the person asked for when it is one of theirs, else the first of the team", async () => {
    me = "ACV-0003";
    team = ["ACV-0015", "ACV-0021"];
    expect((await salesDayApi.myDay("ACV-0021"))?.empId).toBe("ACV-0021");
    expect((await salesDayApi.myDay("ACV-0012"))?.empId).toBe("ACV-0015"); // not one of theirs: the first of the team
    expect((await salesDayApi.myDay())?.empId).toBe("ACV-0015");
  });

  it("someone with no salespeople to see gets no day", async () => {
    expect(await salesDayApi.myDay()).toBeNull();
  });

  it("a server error is shown as an error, not as an empty day", async () => {
    team = ["fail"];
    await expect(salesDayApi.myDay()).rejects.toThrow("could not be reached");
  });
});
