"use client";
/**
 * Who is using the app right now, and what they may do (spec §8).
 * useViewer() / useCan() for components; getViewer() for api.ts code.
 *
 * Real login (Module 2 live): who this is (name, level, role, duties, permissions) is what GET /auth/me says. What it
 * does not carry (department, office, job title, reporting line, status) comes from the real org tree and directory.
 * The demo roster is never consulted there, because a real Emp-ID can be the same as a demo one.
 */
import { useMemo } from "react";
import { isLive } from "@/lib/api/http";
import { useLiveDirectory } from "@/lib/directory";
import { roleFromApi, useLiveOrg, type LiveOrgNode } from "@/lib/live-org";
import { EMPLOYEES } from "@/mocks/seed/people";
import type { Duty, Employee, Level } from "@/types";
import { permissionsFor, type Permission } from "./permissions";
import { useSession, type LiveMe } from "./session";

export interface Viewer {
  employee: Employee;
  permissions: Set<Permission>;
  can: (p: Permission | Permission[]) => boolean;
  isSales: boolean;
  hasFinanceDuty: boolean;
}

/** What the real server has told this browser about people, besides /auth/me. */
export interface RealPeople {
  /** GET /org/tree */
  nodes: LiveOrgNode[];
  /** The live directory (Module 3): the same people, with their official e-mail. */
  people?: Employee[];
}

const realPeople = (): RealPeople => ({ nodes: useLiveOrg.getState().nodes, people: useLiveDirectory.getState().directory?.employees });

function viewerOf(employee: Employee, permissions: Set<Permission>): Viewer {
  return {
    employee,
    permissions,
    can: (p) => (Array.isArray(p) ? p.some((x) => permissions.has(x)) : permissions.has(p)),
    isSales: employee.departmentId === "dep-sales",
    hasFinanceDuty: employee.duties.includes("finance"),
  };
}

/**
 * The signed-in person as the server describes them. Every value must come out the same on every call (no "now"):
 * the viewer is part of query keys.
 */
function liveEmployee(me: LiveMe, real: RealPeople): Employee {
  const record: Partial<Employee> | undefined = real.people?.find((e) => e.empId === me.empId) ?? real.nodes.find((n) => n.empId === me.empId);
  const duties = me.duties as Duty[];
  const departmentId = record?.departmentId ?? "";
  return {
    id: me.empId,
    empId: me.empId,
    name: me.name,
    designation: record?.designation ?? "",
    departmentId,
    officeId: record?.officeId ?? "",
    officialEmail: record?.officialEmail ?? "",
    level: me.level as Level,
    role: roleFromApi(me.roleKey, me.level, departmentId, duties),
    duties,
    reportsTo: record?.reportsTo ?? null,
    joiningDate: record?.joiningDate ?? "",
    type: record?.type ?? "full_time",
    status: record?.status ?? "active",
    weeklyCapacityHours: record?.weeklyCapacityHours ?? 40,
    avatarHue: (Number(me.empId.replace(/\D/g, "")) * 47) % 360,
  };
}

/**
 * Build the viewer object for a person. Real login: only for the signed-in person, once the server has answered for
 * them (anyone else is null). Mock: any person on the demo roster (also used for oversight lists).
 */
export function viewerFor(empId: string | null, liveMe: LiveMe | null = null, real: RealPeople = realPeople()): Viewer | null {
  if (!empId) return null;
  if (isLive("m2")) {
    // A login saved before the permissions were kept counts as "not answered yet": /auth/me fills it in.
    if (!liveMe || liveMe.empId !== empId || !Array.isArray(liveMe.permissions)) return null;
    // The server's own list (role plus duties, as the database has them now) decides what the screens offer.
    return viewerOf(liveEmployee(liveMe, real), new Set(liveMe.permissions as Permission[]));
  }
  const employee = EMPLOYEES.find((e) => e.empId === empId);
  return employee ? viewerOf(employee, permissionsFor(employee.role, employee.duties)) : null;
}

/** Non-hook access for api.ts. */
export function getViewer(): Viewer {
  const st = useSession.getState();
  const v = viewerFor(st.empId, st.liveMe);
  if (!v) throw new Error("Not signed in");
  return v;
}

export function useViewer(): Viewer | null {
  const empId = useSession((s) => s.empId);
  const liveMe = useSession((s) => s.liveMe);
  // Live: the department and the people the lookups use arrive after sign-in. Every screen that asks who is looking is
  // drawn again then, so checks such as "is this person in Sales" are asked again.
  const nodes = useLiveOrg((s) => s.nodes);
  const directory = useLiveDirectory((s) => s.directory);
  return useMemo(() => viewerFor(empId, liveMe, { nodes, people: directory?.employees }), [empId, liveMe, nodes, directory]);
}

/** true if the viewer has the permission (or any of a list). */
export function useCan(p: Permission | Permission[]) {
  const viewer = useViewer();
  return viewer ? viewer.can(p) : false;
}

/** Mock rule for who needs 2FA: levels 1–3 and anyone with finance duty (plan §6). */
export function requires2fa(e: Employee) {
  return e.level <= 3 || e.duties.includes("finance");
}
