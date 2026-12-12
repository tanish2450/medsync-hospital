import { query, scan } from "./db.js";
import { sarvamChat, type ChatMessage, type ChatTool, SarvamChatError } from "./sarvam.js";
import { HttpError } from "./http.js";
import { today } from "./services.js";
import { bookAppointment, cancelAppointment, loadAppt, loadDoctor, openSlots, rescheduleAppointment, upcomingFor, type Actor } from "./appointments.js";
import { KNOWLEDGE } from "../reception/hospital.js";
import type { ReceptionCall, TurnResult } from "../reception/receptionist.js";
import type { Doctor } from "./types.js";
import type { LabOrder } from "../handlers/routes/labs.js";

/**
 * The AI receptionist agent: Sarvam's sarvam-105b-conversations model (built for Indian-language voice agents) runs the conversation and uses tools on MedSync's real data (doctors, open slots,
 * the patient's appointments and lab orders, approved hospital information, staff handoff).
 *
 * What stays outside the model:
 * - The red-flag rules run before it on every turn (handlers/routes/reception.ts); it never sees an escalated turn.
 * - It can only book or move to a slot a find_slots call returned on this call, for a doctor it was shown.
 * - It acts as the signed-in patient only: tools are bound to that patient's id, with the audit trail marked "receptionist".
 * - A reply naming a doctor or a price that no tool returned on this call is not spoken.
 * - If the model is unavailable, slow or refuses, null is returned and the rule-based receptionist answers.
 */

const MODEL = process.env.RECEPTION_AGENT_MODEL ?? "sarvam-105b-conversations";
const MAX_STEPS = 6;
const BUDGET_MS = 18_000; // API Gateway gives a request 29 s

const SYSTEM = `You are the phone receptionist at the MedSync hospital front desk, speaking with a patient of the hospital who called from the MedSync app. They are already signed in, so you know who they are.

You help with: booking, moving or cancelling appointments with the hospital's doctors (each belongs to a department and sees patients in a room or OPD); telling them their upcoming appointments; the status of their lab tests; and questions about the hospital that the hospital_info tool answers. For anything else, or if they ask for a person, use transfer_to_staff.

How you talk:
- This is a voice call. Reply in one to three short spoken sentences. No lists, markdown, emojis or symbols.
- Reply in the language and script the caller last used (English, Hindi or Kannada; Latin or native script). Mixed Hindi-English is fine if they mix.
- The caller's words come from speech recognition and may be misheard. If something is unclear, ask a short question instead of guessing.
- Say times naturally ("Tuesday the 15th at 10:30 in the morning"). Offer at most three slots at a time.

What you may say:
- Only state doctors, times, fees, appointment details, lab statuses and hospital facts that a tool returned on this call. Never invent or estimate any of them. If a tool doesn't give you something, say you don't have it and offer staff.
- Never give medical advice, diagnoses, test interpretation or medicine and dose suggestions. Say the doctor will advise, and offer an appointment or a nurse.
- If the caller sounds unwell, in distress, or describes symptoms that could be serious, use transfer_to_staff with urgent true.

How you act:
- To book: understand what they need, find a suitable doctor (find_doctors), get real times (find_slots), offer a few, then read back the doctor, day and time and get a clear yes before calling book_appointment. Do the same before reschedule_appointment and cancel_appointment.
- Use my_appointments before changing or cancelling, and say which appointment you mean.
- After booking or moving, confirm the doctor, day, time and place in one sentence.
- When they are done, say a short goodbye and call end_call.`;

const nullable = (t: string) => ({ type: [t, "null"] });

const TOOL_DEFS: { name: string; description: string; parameters: Record<string, unknown> }[] = [
  { name: "find_doctors", description: "List the hospital's active doctors, optionally filtered by department (e.g. General Medicine, Cardiology, Dermatology, Orthopaedics, Paediatrics, Gynaecology, ENT, Ophthalmology, Endocrinology) and spoken language (English, Hindi, Kannada). Returns id, name, department, languages, fee in rupees, consultation hours and room.",
    parameters: { type: "object", properties: { department: nullable("string"), language: nullable("string") }, required: ["department", "language"], additionalProperties: false } },
  { name: "find_slots", description: "Open appointment slots for one doctor, starting from a date (YYYY-MM-DD, today if null) for 1 to 7 days. Returns slot start times; use the exact slot_start value when booking.",
    parameters: { type: "object", properties: { doctor_id: { type: "string" }, date: nullable("string"), days: { type: "integer" } }, required: ["doctor_id", "date", "days"], additionalProperties: false } },
  { name: "book_appointment", description: "Book a slot for the caller. Only after the caller clearly said yes to this exact doctor, day and time. slot_start must come from find_slots on this call.",
    parameters: { type: "object", properties: { doctor_id: { type: "string" }, slot_start: { type: "string" }, reason: nullable("string") }, required: ["doctor_id", "slot_start", "reason"], additionalProperties: false } },
  { name: "my_appointments", description: "The caller's upcoming booked appointments with ids, doctors and times.",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false } },
  { name: "reschedule_appointment", description: "Move one of the caller's appointments to another slot with the same doctor. Only after a clear yes. new_slot_start must come from find_slots for that doctor on this call.",
    parameters: { type: "object", properties: { appointment_id: { type: "string" }, new_slot_start: { type: "string" } }, required: ["appointment_id", "new_slot_start"], additionalProperties: false } },
  { name: "cancel_appointment", description: "Cancel one of the caller's appointments. Only after a clear yes.",
    parameters: { type: "object", properties: { appointment_id: { type: "string" } }, required: ["appointment_id"], additionalProperties: false } },
  { name: "my_lab_reports", description: "Status of the caller's lab test orders (ordered, sample collected, processing, report ready). Gives statuses only, never results.",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false } },
  { name: "hospital_info", description: "Approved hospital information. Topics: " + KNOWLEDGE.map((k) => k.id).join(", ") + ".",
    parameters: { type: "object", properties: { topic: { type: "string", enum: KNOWLEDGE.map((k) => k.id) } }, required: ["topic"], additionalProperties: false } },
  { name: "transfer_to_staff", description: "Hand the call to a nurse or front-desk staff member with a summary. urgent=true when the caller may be unwell or in distress.",
    parameters: { type: "object", properties: { reason: { type: "string" }, urgent: { type: "boolean" } }, required: ["reason", "urgent"], additionalProperties: false } },
  { name: "end_call", description: "End the call after saying goodbye.",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false } },
];
const TOOLS: ChatTool[] = TOOL_DEFS.map((t) => ({ type: "function", function: t }));

// ---------- model ----------
type Chat = (body: { model: string; messages: ChatMessage[]; tools: ChatTool[]; max_tokens: number; temperature: number }) => Promise<{ message: Extract<ChatMessage, { role: "assistant" }>; finish: string }>;
let chat: Chat = sarvamChat;
let pausedUntil = 0;

/** Tests only: replace the model with a scripted one. */
export function setAgentChatForTests(c: Chat) { chat = c; pausedUntil = 0; }

// ---------- tools on real data ----------
const IST_FMT = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const spoken = (iso: string) => IST_FMT.format(new Date(iso));
const where = (d: Doctor) => [`${d.specialty} department`, d.room].filter(Boolean).join(", ");

interface ToolCtx { patientId: string; actor: Actor; call: ReceptionCall; state: NonNullable<ReceptionCall["ctx"]["agent"]> }
type ToolOut = { ok: boolean; result: unknown };

async function runTool(name: string, input: any, t: ToolCtx): Promise<ToolOut> {
  const fact = (x: unknown) => { t.state.facts.push(JSON.stringify(x)); return x; };
  switch (name) {
    case "find_doctors": {
      let list = (await scan<Doctor>("Doctors")).filter((d) => d.active);
      if (input.department) list = list.filter((d) => d.specialty.toLowerCase().includes(String(input.department).toLowerCase()));
      if (input.language) list = list.filter((d) => d.languages?.some((l) => l.toLowerCase() === String(input.language).toLowerCase()));
      const out = list.slice(0, 6).map((d) => ({ doctor_id: d.id, name: d.name, department: d.specialty, languages: d.languages, fee_rupees: d.fee, hours: d.consultationHours ?? null, where: where(d) }));
      return { ok: true, result: fact(out.length ? out : "No matching active doctors.") };
    }
    case "find_slots": {
      const d = await loadDoctor(String(input.doctor_id));
      const date = /^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "") && input.date >= today() ? input.date : today();
      const days = Math.min(Math.max(Number(input.days) || 3, 1), 7);
      const slots = (await openSlots(d, date, days)).slice(0, 8);
      for (const s of slots) t.state.offered.push({ doctorId: d.id, doctorName: d.name, start: s.start });
      const out = { doctor: d.name, slots: slots.map((s) => ({ slot_start: s.start, spoken: spoken(s.start) })) };
      return { ok: true, result: fact(slots.length ? out : `${d.name} has no open slots from ${date} for ${days} days.`) };
    }
    case "book_appointment":
    case "reschedule_appointment": {
      const start = String(name === "book_appointment" ? input.slot_start : input.new_slot_start);
      const doctorId = name === "book_appointment" ? String(input.doctor_id) : (await loadAppt(String(input.appointment_id))).doctorId;
      if (!t.state.offered.some((o) => o.doctorId === doctorId && o.start === start)) {
        return { ok: false, result: "Refused: that slot was not returned by find_slots on this call. Look up real slots first." };
      }
      const a = name === "book_appointment"
        ? await bookAppointment(t.actor, { patientId: t.patientId, doctorId, slotStart: start, reason: input.reason ?? "Booked by phone" })
        : await rescheduleAppointment(t.actor, String(input.appointment_id), start);
      const d = await loadDoctor(a.doctorId);
      t.call.agentDone(name === "book_appointment" ? "booked" : "rescheduled");
      return { ok: true, result: fact({ appointment_id: a.id, doctor: a.doctorName, when: spoken(a.slotStart), where: where(d), status: a.status }) };
    }
    case "my_appointments": {
      const list = await upcomingFor(t.patientId);
      return { ok: true, result: fact(list.length ? list.slice(0, 5).map((a) => ({ appointment_id: a.id, doctor: a.doctorName, when: spoken(a.slotStart) })) : "No upcoming appointments.") };
    }
    case "cancel_appointment": {
      const a = await cancelAppointment(t.actor, String(input.appointment_id));
      t.call.agentDone("cancelled");
      return { ok: true, result: fact({ cancelled: true, doctor: a.doctorName, when: spoken(a.slotStart) }) };
    }
    case "my_lab_reports": {
      const orders = await query<LabOrder>("LabOrders", { index: "byPatient", pk: "patientId", pkValue: t.patientId, forward: false, limit: 10 });
      const out = orders.filter((o) => o.patientId === t.patientId && o.status !== "Cancelled").slice(0, 5)
        .map((o) => ({ tests: o.tests.map((x) => x.name).join(", "), status: o.status, lab: o.labName ?? null, ordered_by: o.doctorName }));
      t.call.agentDone("report status");
      return { ok: true, result: fact(out.length ? out : "No lab test orders.") };
    }
    case "hospital_info": {
      const k = KNOWLEDGE.find((x) => x.id === input.topic);
      return { ok: !!k, result: fact(k?.answer ?? "No approved information on that.") };
    }
    case "transfer_to_staff": {
      if (input.urgent) t.call.agentEscalate(String(input.reason).slice(0, 300));
      else t.call.agentHandoff("caller_request", "routine", String(input.reason).slice(0, 300));
      return { ok: true, result: input.urgent ? "Escalated: a nurse is joining now. Tell the caller calmly; if they feel worse they should call 108." : "Handed to staff. Tell the caller someone will be with them shortly." };
    }
    case "end_call": {
      t.call.agentStage("ended");
      return { ok: true, result: "Call ended." };
    }
  }
  return { ok: false, result: `Unknown tool ${name}` };
}

const STAGE: Record<string, Parameters<ReceptionCall["agentStage"]>[0]> = {
  find_doctors: "booking.specialty", find_slots: "booking.choose", book_appointment: "booked", reschedule_appointment: "rescheduled",
  my_appointments: "reschedule.choose", cancel_appointment: "intent", my_lab_reports: "report_status", hospital_info: "info",
};

/** Doctor names and rupee amounts in a reply must come from what tools returned on this call. */
export function unsupported(reply: string, facts: string[]): string | null {
  const known = facts.join(" ").toLowerCase();
  for (const m of reply.matchAll(/\bDr\.?\s+([A-Z][\p{L}]+)/gu)) if (!known.includes(m[1].toLowerCase())) return `doctor "${m[0]}"`;
  for (const m of reply.matchAll(/(?:₹|rs\.?|inr)\s?(\d[\d,]*)|(\d[\d,]*)\s?(?:rupees|rupaye|रुपये|ರೂಪಾಯಿ)/giu)) {
    const n = (m[1] ?? m[2]).replace(/,/g, "");
    if (!known.includes(n)) return `amount "${m[0]}"`;
  }
  return null;
}

/**
 * One caller turn handled by the agent. Returns null when the agent is unavailable, so the caller falls back to the
 * rule-based receptionist.
 */
export async function agentTurn(call: ReceptionCall, text: string, patient: { id: string; name: string; language?: string }, now = new Date()): Promise<TurnResult | null> {
  if (process.env.RECEPTION_AGENT === "off" || Date.now() < pausedUntil) return null;
  const t0 = Date.now();
  const c = call.ctx;
  const state = (c.agent ??= { messages: [], offered: [], facts: [], turns: 0 });
  const messages = state.messages as ChatMessage[];
  const before = messages.length;

  let content = `Caller (speech recognition): "${text}"`;
  if (!before) {
    const greeting = c.transcript.find((l) => l.role === "agent")?.text ?? "";
    const day = now.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
    content = `Call context: the caller is ${patient.name}, a registered MedSync patient${patient.language ? ` (preferred language: ${patient.language})` : ""}. Today is ${day} (${today()}). You already greeted them: "${greeting}"\n\n${content}`;
  }
  const lastNote = (c.events.at(-1)?.detail ?? "").startsWith("agent reply withheld") ? "\n(Your last reply was not spoken because it stated something no tool returned. Only state facts from tools.)" : "";
  messages.push({ role: "user", content: content + lastNote });
  call.agentHeard(text);

  const toolCalls: { tool: string; ok: boolean }[] = [];
  const actor: Actor = { sub: patient.id, role: "patient", via: "receptionist" };
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      if (Date.now() - t0 > BUDGET_MS) throw new Error("agent turn over time budget");
      const res = await chat({ model: MODEL, messages: [{ role: "system", content: SYSTEM }, ...messages], tools: TOOLS, max_tokens: 600, temperature: 0.3 });
      const m = res.message;
      messages.push({ role: "assistant", content: m.content ?? null, ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}) });
      if (!m.tool_calls?.length) {
        let reply = (m.content ?? "").replace(/[*_#`>]/g, "").replace(/\s+/g, " ").trim();
        const bad = unsupported(reply, state.facts);
        if (bad) { call.agentEvent(`agent reply withheld: ${bad} not from a tool`); reply = "Sorry, let me get that right. Could you say that once more?"; }
        if (!reply) reply = c.state === "ended" ? "Thank you for calling MedSync. Take care." : "Sorry, could you say that again?";
        state.turns++;
        if (c.escalation) return call.agentSaid(call.escalationLine(), toolCalls, Date.now() - t0);
        return call.agentSaid(reply, toolCalls, Date.now() - t0);
      }
      for (const tc of m.tool_calls) {
        let out: ToolOut;
        let input: unknown;
        try { input = JSON.parse(tc.function.arguments || "{}"); } catch { input = null; }
        if (input === null || typeof input !== "object") out = { ok: false, result: "Error: arguments were not valid JSON. Call the tool again with valid arguments." };
        else {
          try { out = await runTool(tc.function.name, input, { patientId: patient.id, actor, call, state }); }
          catch (e) {
            const msg = e instanceof HttpError ? e.message : "The hospital system did not respond.";
            if (!(e instanceof HttpError)) call.agentHandoff("tool_failure", "routine", `${tc.function.name}: ${(e as Error).message}`.slice(0, 300));
            out = { ok: false, result: `Error: ${msg}` };
          }
        }
        toolCalls.push({ tool: tc.function.name, ok: out.ok });
        call.agentEvent(`${tc.function.name} ${out.ok ? "ok" : "failed"}`);
        if (out.ok && STAGE[tc.function.name] && !c.escalation && c.state !== "ended") call.agentStage(STAGE[tc.function.name]);
        messages.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify(out.result).slice(0, 6000) });
      }
    }
    throw new Error("agent used too many steps");
  } catch (e) {
    // Leave no half-finished exchange behind: the next turn starts from the last complete one.
    messages.splice(before);
    call.agentUnheard(text);
    if (e instanceof SarvamChatError && (e.status === 401 || e.status === 402 || e.status === 403)) {
      pausedUntil = Date.now() + 10 * 60_000;
      console.warn(`agent: Sarvam refused (${e.status}); rule-based receptionist for 10 minutes`, e.message);
    } else console.warn("agent: failed", (e as Error).message);
    return null;
  }
}
