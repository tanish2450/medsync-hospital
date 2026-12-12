import { getItem, scan } from "./db.js";
import type { Caller } from "./http.js";
import type { Doctor, Patient } from "./types.js";

/**
 * Department scope for hospital staff. A nurse works for one or more departments, or hospital-wide (e.g. Emergency).
 * The admin is always hospital-wide. Stored on the nurse's Users record: { departments: string[], allDepartments: boolean }.
 * A nurse with no departments set yet is treated as hospital-wide, so existing accounts are not locked out.
 */
export interface Scope { all: boolean; departments: Set<string> }
export const ALL: Scope = { all: true, departments: new Set() };

export async function scopeOf(caller: Pick<Caller, "sub" | "role">): Promise<Scope> {
  if (caller.role === "admin") return ALL;
  if (caller.role !== "admin_nurse") return { all: false, departments: new Set() };
  const u = await getItem<{ departments?: string[]; allDepartments?: boolean }>("Users", { id: caller.sub });
  if (!u || u.allDepartments || !u.departments?.length) return ALL;
  return { all: false, departments: new Set(u.departments) };
}

// Doctor -> department, cached per warm Lambda for a minute (doctors rarely move departments).
let deptCache: { at: number; map: Map<string, string> } | null = null;
export async function doctorDepartments(): Promise<Map<string, string>> {
  if (deptCache && Date.now() - deptCache.at < 60_000) return deptCache.map;
  const map = new Map((await scan<Doctor>("Doctors")).map((d) => [d.id, d.specialty]));
  deptCache = { at: Date.now(), map };
  return map;
}

export const inScopeDept = (s: Scope, department: string | undefined) => s.all || (!!department && s.departments.has(department));
export const doctorInScope = (s: Scope, doctorId: string, depts: Map<string, string>) => s.all || s.departments.has(depts.get(doctorId) ?? "");

/** A patient is in a nurse's scope when one of their doctors is in the nurse's departments. New patients with no doctor yet are visible to every nurse, so the front desk can pick them up. */
export const patientInScope = (s: Scope, p: Pick<Patient, "assignedDoctors">, depts: Map<string, string>) =>
  s.all || !p.assignedDoctors?.length || p.assignedDoctors.some((d) => doctorInScope(s, d, depts));
