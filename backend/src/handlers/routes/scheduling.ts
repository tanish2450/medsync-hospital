import type { Route } from "../router.js";
import { isDesk } from "../../lib/types.js";
import { doctorDepartments, doctorInScope, patientInScope, scopeOf } from "../../lib/scope.js";
import { badRequest, forbidden } from "../../lib/http.js";
import { putItem, query, scan, updateItem } from "../../lib/db.js";
import { audit } from "../../lib/audit.js";
import { createCognitoUser } from "../../lib/cognito.js";
import { nextSlotsFor } from "../../lib/slotsvc.js";
import { bookAppointment, cancelAppointment, loadDoctor, openSlots, rescheduleAppointment } from "../../lib/appointments.js";
import type { Appointment, Availability, Doctor } from "../../lib/types.js";
import type { Department } from "../../lib/hospital.js";

const DEFAULT_AV: Availability = { slotMinutes: 30, weeklyHours: {}, breaks: [], leaveDates: [] };
// What the hospital admin sets for a doctor. The department ("specialty") must be one of the hospital's departments.
const DOCTOR_FIELDS = ["name", "specialty", "room", "registrationNo", "qualifications", "languages", "fee", "consultationHours", "active", "experienceYears"] as const;
async function assertDepartment(name: unknown) {
  const ok = (await scan<Department>("Departments")).some((d) => d.active && d.name === name);
  if (!ok) throw badRequest("Choose one of the hospital's departments");
}
const pick = (o: any, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const dateOk = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

export const schedulingRoutes: Route[] = [
  {
    method: "GET", path: "/doctors", roles: ["admin_nurse", "doctor", "patient", "caregiver"],
    async handler({ caller, query: q }) {
      let list = await scan<Doctor>("Doctors");
      if (!isDesk(caller.role)) list = list.filter((d) => d.active);
      if (q.specialty) list = list.filter((d) => d.specialty.toLowerCase() === q.specialty.toLowerCase());
      if (q.language) list = list.filter((d) => d.languages?.some((l) => l.toLowerCase() === q.language.toLowerCase()));
      if (q.maxFee) list = list.filter((d) => d.fee <= Number(q.maxFee));
      if (q.q) list = list.filter((d) => `${d.name} ${d.specialty} ${d.clinic?.name}`.toLowerCase().includes(q.q.toLowerCase()));
      list = list.sort((a, b) => a.name.localeCompare(b.name));
      if (q.slots === "1") return Promise.all(list.map(async (d) => ({ ...d, nextSlots: await nextSlotsFor(d, 7, 6) })));
      return list;
    },
  },
  {
    method: "POST", path: "/doctors", roles: ["admin"], status: 201,
    async handler({ caller, body }) {
      for (const f of ["name", "email", "specialty", "registrationNo"]) if (!body[f]?.trim?.()) throw badRequest(`${f === "specialty" ? "department" : f} is required`);
      await assertDepartment(body.specialty);
      const id = await createCognitoUser({ email: body.email, name: body.name, role: "doctor" });
      const doctor: Doctor = {
        id, email: body.email, ...(pick(body, DOCTOR_FIELDS) as any), languages: body.languages ?? ["English"], fee: Number(body.fee ?? 0),
        availability: { ...DEFAULT_AV, ...(body.availability ?? {}) }, onlineStatus: "Offline", active: true, googleCalendarConnected: false,
      };
      await putItem("Doctors", doctor as any);
      await putItem("Users", { id, role: "doctor", name: body.name, email: body.email, language: "en", status: "active" });
      await audit({ actor: caller.sub, actorRole: caller.role, action: "doctor.create", entity: `doctor#${id}`, after: doctor });
      return doctor;
    },
  },
  {
    method: "GET", path: "/doctors/:id", roles: ["admin_nurse", "doctor", "patient", "caregiver"],
    handler: async ({ params }) => loadDoctor(params.id),
  },
  {
    method: "PUT", path: "/doctors/:id", roles: ["admin", "doctor"],
    async handler({ caller, params, body }) {
      const d = await loadDoctor(params.id);
      let patch: Record<string, unknown>;
      if (caller.role === "admin") { patch = pick(body, DOCTOR_FIELDS); if (patch.specialty !== undefined) await assertDepartment(patch.specialty); }
      else if (d.id === caller.sub) {
        patch = pick(body, ["availability", "onlineStatus"]);
        if (patch.onlineStatus && !["Available", "Busy", "Offline"].includes(patch.onlineStatus as string)) throw badRequest("Invalid onlineStatus");
      } else throw forbidden();
      if (patch.availability) {
        const av = patch.availability as Availability;
        if (!av.slotMinutes || av.slotMinutes < 5 || av.slotMinutes > 120 || typeof av.weeklyHours !== "object") throw badRequest("Invalid availability");
        patch.availability = { ...DEFAULT_AV, ...av };
      }
      if (!Object.keys(patch).length) throw badRequest("No editable fields supplied");
      await updateItem("Doctors", { id: d.id }, patch);
      await audit({ actor: caller.sub, actorRole: caller.role, action: "doctor.update", entity: `doctor#${d.id}`, before: pick(d, Object.keys(patch)), after: patch });
      return { ...d, ...patch };
    },
  },
  {
    // Slots = configured availability − breaks − leave − already booked. `date` + `days` (default 1, max 14)
    method: "GET", path: "/doctors/:id/slots", roles: ["admin_nurse", "doctor", "patient", "caregiver"],
    async handler({ params, query: q }) {
      if (!dateOk(q.date)) throw badRequest("date=YYYY-MM-DD required");
      const days = Math.min(Math.max(Number(q.days ?? 1), 1), 14);
      return openSlots(await loadDoctor(params.id), q.date, days);
    },
  },
  {
    method: "POST", path: "/appointments", roles: ["patient", "admin_nurse"], status: 201,
    async handler({ caller, body }) {
      const patientId = caller.role === "patient" ? caller.sub : body.patientId;
      return bookAppointment(caller, { patientId, doctorId: body.doctorId, slotStart: body.slotStart, reason: body.reason });
    },
  },
  {
    method: "GET", path: "/appointments", roles: ["admin_nurse", "doctor", "patient"],
    async handler({ caller, query: q }) {
      let list: Appointment[];
      if (isDesk(caller.role)) {
        const [scope, depts] = await Promise.all([scopeOf(caller), doctorDepartments()]);
        list = (await scan<Appointment>("Appointments")).filter((a) => doctorInScope(scope, a.doctorId, depts));
      }
      else if (caller.role === "doctor") list = await query<Appointment>("Appointments", { index: "byDoctor", pk: "doctorId", pkValue: caller.sub });
      else list = await query<Appointment>("Appointments", { index: "byPatient", pk: "patientId", pkValue: caller.sub });
      // A doctor must only ever see appointments booked WITH them, never the patient's visits to other doctors
      if (caller.role === "doctor") list = list.filter((a) => a.doctorId === caller.sub);
      if (caller.role === "patient") list = list.filter((a) => a.patientId === caller.sub);
      if (q.from) list = list.filter((a) => a.slotStart >= q.from);
      if (q.to) list = list.filter((a) => a.slotStart <= q.to);
      if (q.status) list = list.filter((a) => a.status === q.status);
      return list.sort((a, b) => a.slotStart.localeCompare(b.slotStart));
    },
  },
  {
    method: "POST", path: "/appointments/:id/cancel", roles: ["patient", "admin_nurse", "doctor"],
    async handler({ caller, params }) {
      return cancelAppointment(caller, params.id);
    },
  },
  {
    method: "POST", path: "/appointments/:id/reschedule", roles: ["patient", "admin_nurse", "doctor"],
    async handler({ caller, params, body }) {
      return rescheduleAppointment(caller, params.id, body.slotStart);
    },
  },
];
