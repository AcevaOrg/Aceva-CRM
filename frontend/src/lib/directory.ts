/**
 * Company directory: the list of people every module refers to by Emp-ID.
 * Mock: the "employees" table (Module 3 writes to it on onboarding/offboarding).
 * Live: GET /org/tree, GET /employees and GET /org/departments
 */
import type { DepartmentsResponse, DirectoryEntry } from "@aceva/contracts";
import { create } from "zustand";
import type { Department, Employee, Office } from "@/types";
import { http, isLive } from "@/lib/api/http";
import { mock } from "@/lib/api/mock";
import { fetchLiveOrgNodes, type LiveOrgNode } from "@/lib/live-org";
import { table } from "@/mocks/db";
import { DEPARTMENTS, OFFICES, seedEmployees } from "@/mocks/seed/people";

export interface Directory {
  employees: Employee[];
  departments: Department[];
  offices: Office[];
}

/**
 * Module 3 live: the last directory read from the server, for the synchronous lookups below. Empty until the first load
 * (a lookup then finds nobody, and a name shows as the Emp-ID). The demo roster never stands in for it, because a real
 * Emp-ID can be the same as a demo one. Not saved in the browser.
 */
export const useLiveDirectory = create<{ directory: Directory | null }>(() => ({ directory: null }));
const liveSnapshot = () => useLiveDirectory.getState().directory;

export const employeesTable = (): Employee[] => (isLive("m3") ? (liveSnapshot()?.employees ?? []) : table<Employee>("employees", seedEmployees));
export const departmentsTable = (): Department[] =>
  isLive("m3") ? (liveSnapshot()?.departments ?? []) : table<Department>("departments", () => structuredClone(DEPARTMENTS));
export const officesTable = (): Office[] => (isLive("m3") ? (liveSnapshot()?.offices ?? []) : table<Office>("offices", () => structuredClone(OFFICES)));

export const directoryApi = {
  /**
   * GET /directory
   * With Module 3 live everything is the server's (liveDirectory). While it is still mock, names and profile data come
   * from the mock roster; with Module 1 live the hierarchy fields (level, role, reports to, duties, status, department,
   * office) then come from the real server, so every screen shows the same reporting lines as the org chart.
   */
  get: async (): Promise<Directory> => {
    if (isLive("m3")) return liveDirectory();
    const base = await mock<Directory>(() => ({ employees: employeesTable(), departments: departmentsTable(), offices: officesTable() }), { delay: 80 });
    if (!isLive("m1")) return base;
    const live = new Map((await fetchLiveOrgNodes()).map((n) => [n.empId, n]));
    return {
      ...base,
      employees: base.employees.map((e) => {
        const n = live.get(e.empId);
        return n
          ? { ...e, level: n.level, role: n.role, reportsTo: n.reportsTo, duties: n.duties, status: n.status, departmentId: n.departmentId, officeId: n.officeId, designation: n.designation }
          : e;
      }),
    };
  },
};

/** Synchronous lookup: the mock roster, or with Module 3 live the people the server last sent. */
export function findEmployee(empId: string | null | undefined) {
  return empId ? employeesTable().find((e) => e.empId === empId) : undefined;
}

export function employeeName(empId: string | null | undefined) {
  return findEmployee(empId)?.name ?? empId ?? "Unknown";
}

/**
 * The server's three answers in the shapes the screens use: the reporting structure (/org/tree) joined with the staff
 * directory (/employees: official e-mail; people who left are not in it) and the departments and offices
 * (/org/departments). Each person's photo version comes from the directory too (the avatars show the photo).
 * Nothing is taken from the demo data. Joining date, type and weekly capacity are in none of the
 * three (the profile screen reads the real ones): the date stays empty (shown as "—"), the others get neutral defaults.
 */
export function toLiveDirectory(
  nodes: LiveOrgNode[],
  entries: Array<Pick<DirectoryEntry, "empId" | "officialEmail"> & Partial<Pick<DirectoryEntry, "photoVersion">>>,
  structure: Pick<DepartmentsResponse, "departments" | "offices">,
): Directory {
  const email = new Map(entries.map((x) => [x.empId, x.officialEmail ?? ""]));
  const photo = new Map(entries.map((x) => [x.empId, x.photoVersion ?? undefined]));
  // Colours are styling only (the server keeps none): the familiar one for a known department code.
  const colours = new Map(DEPARTMENTS.map((d) => [d.id, d.color]));
  return {
    employees: nodes.map((n) => ({
      ...n,
      id: n.empId,
      officialEmail: email.get(n.empId) ?? "",
      photoVersion: photo.get(n.empId),
      joiningDate: "",
      type: "full_time",
      weeklyCapacityHours: 40,
    })),
    departments: structure.departments.map((d, i) => ({
      id: d.id,
      name: d.name,
      headEmpId: d.headEmpId ?? "",
      officeIds: d.officeIds,
      color: colours.get(d.id) ?? `var(--chart-${(i % 5) + 1})`,
    })),
    offices: structure.offices.map((o) => ({ id: o.id, name: o.name, city: o.city })),
  };
}

/** Module 3 live: everyone, every department and every office comes from the real server. */
async function liveDirectory(): Promise<Directory> {
  const [nodes, entries, structure] = await Promise.all([
    fetchLiveOrgNodes(),
    http.get<DirectoryEntry[]>("/employees"),
    http.get<DepartmentsResponse>("/org/departments"),
  ]);
  const directory = toLiveDirectory(nodes, entries, structure);
  if (JSON.stringify(directory) !== JSON.stringify(liveSnapshot())) useLiveDirectory.setState({ directory });
  return directory;
}
