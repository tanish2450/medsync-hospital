import { randomUUID } from "node:crypto";
import type { Route } from "../router.js";
import { badRequest, notFound } from "../../lib/http.js";
import { getItem, putItem, scan, updateItem } from "../../lib/db.js";
import { audit } from "../../lib/audit.js";
import { createCognitoUser } from "../../lib/cognito.js";
import { nowIso } from "../../lib/services.js";
import { inHouseLab, inHousePharmacy, slug, type Department } from "../../lib/hospital.js";
import { isDesk, type Doctor, type Role } from "../../lib/types.js";
import { testByCode } from "../../domain/labs.js";

/**
 * Running the hospital: departments, staff accounts (admins, nurses, lab and pharmacy staff; doctors are added
 * through POST /doctors) and the in-house lab and pharmacy settings. Admin only, except reading departments.
 */

const EVERYONE: Role[] = ["admin", "admin_nurse", "doctor", "patient", "caregiver", "pharmacy", "lab"];
const STAFF_ROLES = ["admin", "admin_nurse", "lab", "pharmacy"] as const;
type StaffRole = (typeof STAFF_ROLES)[number];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface UserRow { id: string; role: Role; name: string; email: string; status?: string; departments?: string[]; allDepartments?: boolean; labId?: string; pharmacyId?: string }

async function departmentNames(): Promise<Set<string>> {
  return new Set((await scan<Department>("Departments")).filter((d) => d.active).map((d) => d.name));
}

/** Department list for a nurse: valid names only; "all" for hospital-wide (e.g. Emergency) nurses. */
async function nurseScopeFrom(body: any): Promise<{ departments: string[]; allDepartments: boolean }> {
  const allDepartments = body.allDepartments === true;
  const names = await departmentNames();
  const departments = [...new Set<string>(Array.isArray(body.departments) ? body.departments : [])];
  const unknown = departments.filter((d) => !names.has(d));
  if (unknown.length) throw badRequest(`Unknown department: ${unknown.join(", ")}`);
  if (!allDepartments && !departments.length) throw badRequest("Choose at least one department, or give hospital-wide access");
  return { departments: allDepartments ? [] : departments, allDepartments };
}

export const hospitalRoutes: Route[] = [
  // ---- departments ----
  {
    method: "GET", path: "/departments", roles: EVERYONE,
    async handler({ caller }) {
      const [all, doctors] = await Promise.all([scan<Department>("Departments"), scan<Doctor>("Doctors")]);
      const count = (name: string) => doctors.filter((d) => d.active && d.specialty === name).length;
      return all.filter((d) => d.active || isDesk(caller.role)).sort((a, b) => a.name.localeCompare(b.name)).map((d) => ({ ...d, doctors: count(d.name) }));
    },
  },
  {
    method: "POST", path: "/departments", roles: ["admin"], status: 201,
    async handler({ caller, body }) {
      const name = String(body.name ?? "").trim().replace(/\s+/g, " ");
      if (name.length < 2 || name.length > 60) throw badRequest("Department name must be 2–60 characters");
      const id = slug(name);
      if (await getItem("Departments", { id })) throw badRequest("That department already exists");
      const dept: Department = { id, name, description: String(body.description ?? "").trim().slice(0, 200) || undefined, active: true, createdAt: nowIso() };
      await putItem("Departments", dept as any);
      await audit({ actor: caller.sub, actorRole: caller.role, action: "department.create", entity: `department#${id}`, after: dept });
      return dept;
    },
  },
  {
    // Names stay fixed (doctors and nurses refer to them); description and active can change.
    method: "PUT", path: "/departments/:id", roles: ["admin"],
    async handler({ caller, params, body }) {
      const before = await getItem<Department>("Departments", { id: params.id });
      if (!before) throw notFound("Department not found");
      const patch: Record<string, unknown> = {};
      if (typeof body.description === "string") patch.description = body.description.trim().slice(0, 200);
      if (typeof body.active === "boolean") patch.active = body.active;
      if (!Object.keys(patch).length) throw badRequest("Nothing to update");
      await updateItem("Departments", { id: before.id }, patch);
      await audit({ actor: caller.sub, actorRole: caller.role, action: "department.update", entity: `department#${before.id}`, before, after: { ...before, ...patch } });
      return { ...before, ...patch };
    },
  },
  // ---- staff ----
  {
    method: "GET", path: "/staff", roles: ["admin"],
    async handler() {
      const [users, doctors] = await Promise.all([scan<UserRow>("Users"), scan<Doctor>("Doctors")]);
      const dept = new Map(doctors.map((d) => [d.id, d.specialty]));
      return users.filter((u) => u.role !== "patient" && u.role !== "caregiver")
        .map(({ id, role, name, email, status, departments, allDepartments }) => ({
          id, role, name, email, status: status ?? "active",
          departments: role === "doctor" ? [dept.get(id)].filter(Boolean) : role === "admin_nurse" && !allDepartments ? departments ?? [] : [],
          allDepartments: role === "admin" || (role === "admin_nurse" && (allDepartments || !departments?.length)),
        }))
        .sort((a, b) => a.role.localeCompare(b.role) || a.name.localeCompare(b.name));
    },
  },
  {
    // Adds an admin, nurse, lab or pharmacy staff login. Cognito emails them a temporary password.
    method: "POST", path: "/staff", roles: ["admin"], status: 201,
    async handler({ caller, body }) {
      const role = body.role as StaffRole;
      if (!STAFF_ROLES.includes(role)) throw badRequest("role must be admin, admin_nurse, lab or pharmacy (add doctors from the Doctors page)");
      const name = String(body.name ?? "").trim(); const email = String(body.email ?? "").trim().toLowerCase();
      if (name.length < 2) throw badRequest("Name is required");
      if (!EMAIL.test(email)) throw badRequest("A valid email is required");
      const row: UserRow & Record<string, unknown> = { id: "", role, name, email, language: "en", status: "active" };
      if (role === "admin_nurse") Object.assign(row, await nurseScopeFrom(body));
      const place = role === "lab" ? await inHouseLab() : role === "pharmacy" ? await inHousePharmacy() : null;
      if ((role === "lab" || role === "pharmacy") && !place) throw badRequest(`Set up the hospital ${role} first`);
      row.id = await createCognitoUser({ email, name, role });
      if (role === "lab") row.labId = place!.id;
      if (role === "pharmacy") row.pharmacyId = place!.id;
      await putItem("Users", row as any);
      if (place) await updateItem(role === "lab" ? "Labs" : "Pharmacies", { id: place.id }, { staffIds: [...new Set([...(place.staffIds ?? []), row.id])] });
      await audit({ actor: caller.sub, actorRole: caller.role, action: "staff.create", entity: `user#${row.id}`, after: { role, name, email, departments: row.departments, allDepartments: row.allDepartments } });
      return row;
    },
  },
  {
    // A nurse's departments, or hospital-wide access.
    method: "PUT", path: "/staff/:id", roles: ["admin"],
    async handler({ caller, params, body }) {
      const u = await getItem<UserRow>("Users", { id: params.id });
      if (!u) throw notFound("Staff member not found");
      if (u.role !== "admin_nurse") throw badRequest("Only nurses have departments; a doctor's department is set on the Doctors page");
      const patch = await nurseScopeFrom(body);
      await updateItem("Users", { id: u.id }, patch);
      await audit({ actor: caller.sub, actorRole: caller.role, action: "staff.scope", entity: `user#${u.id}`, before: { departments: u.departments, allDepartments: u.allDepartments }, after: patch });
      return { ...u, ...patch };
    },
  },
  // ---- the in-house lab and pharmacy ----
  { method: "GET", path: "/lab", roles: EVERYONE, handler: async () => ({ lab: await inHouseLab() }) },
  {
    method: "PUT", path: "/lab", roles: ["admin"],
    async handler({ caller, body }) {
      const before = await inHouseLab<any>();
      const patch: Record<string, unknown> = { inHouse: true, active: true };
      for (const k of ["name", "phone", "hours"]) if (typeof body[k] === "string" && body[k].trim()) patch[k] = body[k].trim().slice(0, 120);
      if (typeof body.homeCollection === "boolean") patch.homeCollection = body.homeCollection;
      if (Array.isArray(body.tests)) {
        const tests = body.tests.filter((c: string) => testByCode(c));
        if (!tests.length) throw badRequest("Choose at least one test the lab offers");
        patch.tests = tests;
      }
      const lab = before ? { ...before, ...patch } : { id: randomUUID(), name: "MedSync Lab", phone: "", hours: "", tests: [], homeCollection: false, staffIds: [], verified: true, createdAt: nowIso(), ...patch };
      await putItem("Labs", lab);
      await audit({ actor: caller.sub, actorRole: caller.role, action: "lab.settings", entity: `lab#${lab.id}`, before, after: lab });
      return { lab };
    },
  },
  { method: "GET", path: "/pharmacy", roles: EVERYONE, handler: async () => ({ pharmacy: await inHousePharmacy() }) },
  {
    method: "PUT", path: "/pharmacy", roles: ["admin"],
    async handler({ caller, body }) {
      const before = await inHousePharmacy<any>();
      const patch: Record<string, unknown> = { inHouse: true, active: true };
      for (const k of ["name", "phone", "hours"]) if (typeof body[k] === "string" && body[k].trim()) patch[k] = body[k].trim().slice(0, 120);
      if (typeof body.delivery === "boolean") patch.delivery = body.delivery;
      const pharmacy = before ? { ...before, ...patch } : { id: randomUUID(), name: "MedSync Pharmacy", phone: "", hours: "", delivery: true, staffIds: [], verified: true, createdAt: nowIso(), ...patch };
      await putItem("Pharmacies", pharmacy);
      await audit({ actor: caller.sub, actorRole: caller.role, action: "pharmacy.settings", entity: `pharmacy#${pharmacy.id}`, before, after: pharmacy });
      return { pharmacy };
    },
  },
];
