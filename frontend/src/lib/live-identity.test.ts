import { afterEach, describe, expect, it, vi } from "vitest";
import type { LiveMe } from "@/lib/auth/session";
import type { LiveOrgNode } from "@/lib/live-org";

/**
 * Who the app thinks people are. With the real server the demo roster must never answer, because a real Emp-ID can be
 * the same as a demo one (ACV-0001, ACV-0003 ... are on both).
 */
async function load(mode: "mock" | "live") {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_API_MODE", mode);
  vi.stubEnv("NEXT_PUBLIC_LIVE_MODULES", "");
  const directory = await import("@/lib/directory");
  const { viewerFor } = await import("@/lib/auth/viewer");
  const { formatDate } = await import("@/lib/dates");
  return { ...directory, viewerFor, formatDate };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const node: LiveOrgNode = {
  empId: "ACV-0003",
  name: "Real Seller",
  designation: "Account Executive",
  level: 4,
  departmentId: "dep-sales",
  officeId: "off-real",
  reportsTo: "ACV-0002",
  avatarHue: 141,
  status: "active",
  role: "sales",
  duties: [],
};

const me: LiveMe = { empId: "ACV-0003", name: "Real Seller", level: 4, roleKey: "sales", duties: [], permissions: ["org.view", "sales.own"] };

const structure = {
  departments: [
    { id: "dep-sales", name: "Revenue", headEmpId: null, officeIds: ["off-real"] },
    { id: "dep-new", name: "New team", headEmpId: "ACV-0003", officeIds: [] },
  ],
  offices: [{ id: "off-real", name: "Real office", city: "Lahore" }],
};

describe("the viewer with the real login", () => {
  it("is nobody until the server has answered for this person", async () => {
    const { viewerFor } = await load("live");
    expect(viewerFor("ACV-0003", null)).toBeNull();
    expect(viewerFor("ACV-0001", me)).toBeNull();
    expect(viewerFor(null, me)).toBeNull();
    // A login saved before the permissions were kept.
    expect(viewerFor("ACV-0003", { ...me, permissions: undefined as unknown as string[] })).toBeNull();
  });

  it("takes name, role and permissions from the server, also for an Emp-ID the demo roster has", async () => {
    const { viewerFor } = await load("live");
    const v = viewerFor("ACV-0003", { empId: "ACV-0003", name: "Real Developer", level: 5, roleKey: "employee", duties: [], permissions: ["task.view_own"] }, { nodes: [] });
    expect(v?.employee).toMatchObject({ name: "Real Developer", level: 5, role: "developer", duties: [], departmentId: "", designation: "", officialEmail: "" });
    expect([...(v?.permissions ?? [])]).toEqual(["task.view_own"]);
    expect(v?.can("org.manage")).toBe(false);
    expect(v?.isSales).toBe(false);
    expect(v?.hasFinanceDuty).toBe(false);
  });

  it("takes department, office, title and reporting line from the real org tree", async () => {
    const { viewerFor } = await load("live");
    const v = viewerFor("ACV-0003", me, { nodes: [node] });
    expect(v?.employee).toMatchObject({ departmentId: "dep-sales", officeId: "off-real", designation: "Account Executive", reportsTo: "ACV-0002" });
    expect(v?.isSales).toBe(true);
    expect(v?.can(["sales.team", "sales.own"])).toBe(true);
  });

  it("knows the finance duty from the server", async () => {
    const { viewerFor } = await load("live");
    expect(viewerFor("ACV-0003", { ...me, roleKey: "finance", duties: ["finance"] }, { nodes: [] })?.hasFinanceDuty).toBe(true);
  });

  it("comes out the same every time (it is part of query keys)", async () => {
    const { viewerFor } = await load("live");
    expect(JSON.stringify(viewerFor("ACV-0003", me, { nodes: [node] })?.employee)).toBe(JSON.stringify(viewerFor("ACV-0003", me, { nodes: [node] })?.employee));
  });
});

describe("the synchronous lookups with Module 3 live", () => {
  it("know nobody before the directory has loaded, and show the Emp-ID", async () => {
    const { findEmployee, employeeName, employeesTable, departmentsTable, officesTable } = await load("live");
    expect(findEmployee("ACV-0001")).toBeUndefined();
    expect(employeeName("ACV-0001")).toBe("ACV-0001");
    expect(employeesTable()).toEqual([]);
    expect(departmentsTable()).toEqual([]);
    expect(officesTable()).toEqual([]);
  });

  it("see the real people, departments and offices once loaded, and no demo ones", async () => {
    const { findEmployee, employeeName, employeesTable, departmentsTable, officesTable, toLiveDirectory, useLiveDirectory } = await load("live");
    useLiveDirectory.setState({ directory: toLiveDirectory([node], [{ empId: "ACV-0003", officialEmail: "real@example.com" }], structure) });
    expect(findEmployee("ACV-0003")).toMatchObject({ name: "Real Seller", role: "sales", officialEmail: "real@example.com" });
    expect(employeeName("ACV-0009")).toBe("ACV-0009");
    expect(employeesTable()).toHaveLength(1);
    expect(departmentsTable().map((d) => d.name)).toEqual(["Revenue", "New team"]);
    expect(officesTable().map((o) => o.name)).toEqual(["Real office"]);
  });

  it("take nothing from the demo data for what the server does not send", async () => {
    const { toLiveDirectory, formatDate } = await load("live");
    // ACV-0001 is on the demo roster; this one left, so the staff directory has no e-mail for them.
    const built = toLiveDirectory([{ ...node, empId: "ACV-0001", status: "left" }], [], structure);
    expect(built.employees[0]).toMatchObject({ id: "ACV-0001", officialEmail: "", joiningDate: "", type: "full_time", weeklyCapacityHours: 40 });
    expect(formatDate(built.employees[0].joiningDate)).toBe("—");
    expect(built.departments[0].headEmpId).toBe("");
    expect(built.departments[1].color).toBe("var(--chart-2)");
  });
});

describe("mock mode", () => {
  it("still answers from the demo roster", async () => {
    const { viewerFor, findEmployee } = await load("mock");
    expect(viewerFor("ACV-0001")?.employee.empId).toBe("ACV-0001");
    expect(findEmployee("ACV-0001")?.name).toBeTruthy();
  });
});
