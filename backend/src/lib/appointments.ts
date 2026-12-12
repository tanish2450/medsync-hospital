import { randomUUID } from "node:crypto";
import { badRequest, forbidden, HttpError, notFound } from "./http.js";
import { deleteItem, getItem, query, transact, tn, updateItem } from "./db.js";
import { audit } from "./audit.js";
import { loadPatient, nowIso } from "./services.js";
import { generateSlots, isConfiguredSlot } from "../domain/slots.js";
import { addDays } from "../domain/versioning.js";
import { isDesk, type Appointment, type Doctor, type Role } from "./types.js";
import { doctorDepartments, doctorInScope, scopeOf } from "./scope.js";

/**
 * Booking, rescheduling and cancelling appointments: one implementation shared by the app's API routes and the AI
 * receptionist, so both go through the same slot locks, checks and audit trail.
 */

/** Who is acting. `via` marks actions taken on a caller's behalf, e.g. by the AI receptionist. */
export interface Actor { sub: string; role: string; via?: string }

export async function loadDoctor(id: string) { const d = await getItem<Doctor>("Doctors", { id }); if (!d) throw notFound("Doctor not found"); return d; }
export async function loadAppt(id: string) { const a = await getItem<Appointment>("Appointments", { id }); if (!a) throw notFound("Appointment not found"); return a; }

async function bookedStarts(doctorId: string, from: string, to: string): Promise<Set<string>> {
  const locks = await query<{ slotStart: string }>("SlotLocks", { pk: "doctorId", pkValue: doctorId, skName: "slotStart", skBetween: [from, to] });
  return new Set(locks.map((l) => l.slotStart));
}

const conflict = (e: any) => e?.name === "TransactionCanceledException" || e?.name === "ConditionalCheckFailedException";
const istEnd = (startIso: string, minutes: number) =>
  new Date(new Date(startIso).getTime() + minutes * 60000 + 5.5 * 3600_000).toISOString().replace("Z", "+05:30").replace(/\.\d{3}/, "");
const meta = (a: Actor) => (a.via ? { via: a.via } : undefined);

export function assertCanTouch(caller: { role: string; sub: string }, a: Appointment) {
  const ok = isDesk(caller.role as Role) || (caller.role === "doctor" && a.doctorId === caller.sub) || (caller.role === "patient" && a.patientId === caller.sub);
  if (!ok) throw forbidden();
}

/** A department nurse may only manage appointments with doctors in their departments. */
async function assertDeskScope(actor: Actor, doctorId: string) {
  if (actor.role !== "admin_nurse") return;
  const scope = await scopeOf({ sub: actor.sub, role: "admin_nurse" });
  if (!doctorInScope(scope, doctorId, await doctorDepartments())) throw forbidden("That doctor is not in your departments");
}

/** Free slots: configured availability − breaks − leave − already booked, over `days` days from `date` (YYYY-MM-DD). */
export async function openSlots(d: Doctor, date: string, days = 1): Promise<{ start: string; end: string }[]> {
  if (!d.active) return [];
  const last = addDays(date, days - 1);
  const booked = await bookedStarts(d.id, `${date}T00:00:00+05:30`, `${last}T23:59:59+05:30`);
  const out: { start: string; end: string }[] = [];
  for (let i = 0; i < days; i++) out.push(...generateSlots(d.availability, addDays(date, i), booked));
  return out;
}

export async function bookAppointment(actor: Actor, input: { patientId: string; doctorId: string; slotStart: string; reason?: string }): Promise<Appointment> {
  const { patientId, doctorId, slotStart } = input;
  if (!patientId) throw badRequest("patientId required");
  if (!doctorId || !slotStart) throw badRequest("doctorId and slotStart required");
  await assertDeskScope(actor, doctorId);
  const [patient, doctor] = await Promise.all([loadPatient(patientId), loadDoctor(doctorId)]);
  if (!doctor.active) throw badRequest("Doctor is not active");
  if (new Date(slotStart).getTime() <= Date.now()) throw badRequest("Slot is in the past");
  if (!isConfiguredSlot(doctor.availability, slotStart)) throw badRequest("Not an available slot for this doctor");
  const now = nowIso();
  const appt: Appointment = {
    id: randomUUID(), patientId, patientName: patient.name, doctorId: doctor.id, doctorName: doctor.name,
    slotStart, slotEnd: istEnd(slotStart, doctor.availability.slotMinutes), status: "Booked", confirmationStatus: "None", reason: input.reason,
    createdBy: actor.sub, createdAt: now, updatedAt: now,
  };
  try {
    await transact([
      { Put: { TableName: tn("SlotLocks"), Item: { doctorId: doctor.id, slotStart, appointmentId: appt.id }, ConditionExpression: "attribute_not_exists(doctorId)" } },
      { Put: { TableName: tn("Appointments"), Item: appt } },
    ]);
  } catch (e) {
    if (conflict(e)) throw new HttpError(409, "That slot has just been booked. Please choose another.");
    throw e;
  }
  if (!patient.assignedDoctors?.includes(doctor.id)) await updateItem("Patients", { id: patient.id }, { assignedDoctors: [...(patient.assignedDoctors ?? []), doctor.id], updatedAt: now });
  await audit({ actor: actor.sub, actorRole: actor.role as any, action: "appointment.book", entity: `patient#${patient.id}`, after: appt, meta: meta(actor) });
  return appt;
}

export async function cancelAppointment(actor: Actor, id: string): Promise<Appointment> {
  const a = await loadAppt(id); assertCanTouch(actor, a); await assertDeskScope(actor, a.doctorId);
  if (a.status !== "Booked") throw badRequest(`Appointment is already ${a.status}`);
  const now = nowIso();
  try {
    await transact([
      { Delete: { TableName: tn("SlotLocks"), Key: { doctorId: a.doctorId, slotStart: a.slotStart } } },
      { Update: { TableName: tn("Appointments"), Key: { id: a.id }, UpdateExpression: "SET #s = :c, updatedAt = :u", ConditionExpression: "#s = :b",
        ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":c": "Cancelled", ":b": "Booked", ":u": now } } },
    ]);
  } catch (e) { if (conflict(e)) throw new HttpError(409, "Appointment changed; refresh and retry"); throw e; }
  await deleteItem("ConfirmationTasks", { appointmentId: a.id });
  await audit({ actor: actor.sub, actorRole: actor.role as any, action: "appointment.cancel", entity: `patient#${a.patientId}`, before: a, after: { ...a, status: "Cancelled" }, meta: meta(actor) });
  return { ...a, status: "Cancelled", updatedAt: now };
}

export async function rescheduleAppointment(actor: Actor, id: string, slotStart: string): Promise<Appointment> {
  const a = await loadAppt(id); assertCanTouch(actor, a); await assertDeskScope(actor, a.doctorId);
  if (a.status !== "Booked") throw badRequest(`Appointment is already ${a.status}`);
  if (!slotStart) throw badRequest("slotStart required");
  const doctor = await loadDoctor(a.doctorId);
  if (new Date(slotStart).getTime() <= Date.now()) throw badRequest("Slot is in the past");
  if (!isConfiguredSlot(doctor.availability, slotStart)) throw badRequest("Not an available slot for this doctor");
  const end = istEnd(slotStart, doctor.availability.slotMinutes);
  const now = nowIso();
  try {
    await transact([
      { Put: { TableName: tn("SlotLocks"), Item: { doctorId: a.doctorId, slotStart, appointmentId: a.id }, ConditionExpression: "attribute_not_exists(doctorId)" } },
      { Delete: { TableName: tn("SlotLocks"), Key: { doctorId: a.doctorId, slotStart: a.slotStart } } },
      { Update: { TableName: tn("Appointments"), Key: { id: a.id }, UpdateExpression: "SET slotStart = :s, slotEnd = :e, updatedAt = :u, confirmationStatus = :n",
        ConditionExpression: "#st = :b", ExpressionAttributeNames: { "#st": "status" }, ExpressionAttributeValues: { ":s": slotStart, ":e": end, ":u": now, ":b": "Booked", ":n": "None" } } },
    ]);
  } catch (e) { if (conflict(e)) throw new HttpError(409, "That slot has just been booked. Please choose another."); throw e; }
  await deleteItem("ConfirmationTasks", { appointmentId: a.id });
  const after = { ...a, slotStart, slotEnd: end, updatedAt: now };
  await audit({ actor: actor.sub, actorRole: actor.role as any, action: "appointment.reschedule", entity: `patient#${a.patientId}`, before: a, after, meta: meta(actor) });
  return after;
}

/** A patient's upcoming booked appointments, soonest first. */
export async function upcomingFor(patientId: string): Promise<Appointment[]> {
  // slotStart is stored as IST with an offset ("...T10:00:00+05:30"), so compare against "now" in the same form.
  const nowIst = istEnd(nowIso(), 0);
  const list = await query<Appointment>("Appointments", { index: "byPatient", pk: "patientId", pkValue: patientId, skName: "slotStart", skBetween: [nowIst, "9999"] });
  return list.filter((a) => a.patientId === patientId && a.status === "Booked").sort((a, b) => a.slotStart.localeCompare(b.slotStart));
}
