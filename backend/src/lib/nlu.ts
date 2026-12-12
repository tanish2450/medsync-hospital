import { z } from "zod";
import { sarvamChat, SarvamChatError } from "./sarvam.js";
import { KNOWLEDGE, describeSlot } from "../reception/hospital.js";
import { NLU_INTENTS, SPECIALTIES, sanitise, type Understanding } from "../reception/understanding.js";
import type { CallContext } from "../reception/receptionist.js";

/**
 * Sarvam's chat model reads each caller turn and fills in a fixed form (reception/understanding.ts). It never
 * writes what the receptionist says, so it cannot invent doctors, slots, fees or medical advice: the receptionist
 * still answers with its fixed lines and the approved knowledge. If the model is slow, refuses or fails, the call
 * carries on with the keyword rules.
 */

// Used by the rule-based receptionist (calls the AI agent doesn't run). Sarvam's voice-agent model: fast, no reasoning step.
const MODEL = process.env.RECEPTION_NLU_MODEL ?? "sarvam-105b-conversations";
const TIMEOUT_MS = Number(process.env.RECEPTION_NLU_TIMEOUT_MS ?? 5000);

const Form = z.object({
  intent: z.enum(NLU_INTENTS),
  specialty: z.enum(SPECIALTIES).nullable(),
  dayOffset: z.number().int().nullable(),
  slotChoice: z.number().int().nullable(),
  wantsOtherSlots: z.boolean(),
  answer: z.enum(["yes", "no"]).nullable(),
  phoneDigits: z.string().nullable(),
  name: z.string().nullable(),
  relation: z.string().nullable(),
  kbTopic: z.enum(KNOWLEDGE.map((k) => k.id) as [string, ...string[]]).nullable(),
  worsening: z.boolean(),
});

const SYSTEM = `You read one turn of a phone call to the front desk of the MedSync hospital and fill in a form describing what the caller means. You never reply to the caller; the receptionist software does that with its own fixed sentences.

Callers speak English, Hindi or Kannada, in Latin or native script, often mixed. The text comes from speech recognition, so expect misheard words, missing punctuation and numbers split oddly. Read it for meaning, the way a good receptionist would.

How to fill the form:
- intent: the caller's request this turn. book = a new appointment or to see a doctor; reschedule = change or move an existing appointment; report = lab or test report status; token = their queue or token number; human = they want a real person or staff; bye = they want to end the call (goodbye, hang up, that's all); medical_advice = they ask which medicine or dose to take, or for a diagnosis; question = they ask about the hospital (timings, address, parking, fees, visiting hours...); none = no new request (answering the receptionist's question, picking a slot, yes/no, a name, a number, or small talk). Use the receptionist's last line to decide whether the caller is answering it.
- specialty: only if the caller names a department or a problem that points to one (fever, cough or general check-up = General Medicine; skin = Dermatology; bones, joints, back = Orthopaedics; a child = Paediatrics; ear, nose, throat = ENT; pregnancy or periods = Gynaecology; eyes = Ophthalmology; heart or BP = Cardiology). Otherwise null.
- dayOffset: days from today for a day the caller asks for (today 0, tomorrow 1, a weekday = the next such day). Null if they name no day.
- slotChoice: 1, 2 or 3 when the caller picks one of the offered slots, by position, doctor or time ("the 10 o'clock one"). "Any" or "the earliest" = 1. Null otherwise, and null when they ask for other slots.
- wantsOtherSlots: true when they want different, later or more slots than the ones offered.
- answer: yes or no when the caller answers a yes/no question from the receptionist. Null otherwise.
- phoneDigits: every digit of a phone number the caller says this turn, as digits only, in order, even if it is only part of a number. Convert spoken number words in any language. Null if no number.
- name: the caller's or patient's name only when they give it this turn. Null otherwise. Never guess.
- relation: who the patient is to the caller (father, mother, son...) when the caller is calling for someone else. Null otherwise.
- kbTopic: when intent is question, the id of the approved entry that answers it, if one does. Null if none fits; never stretch an entry to fit.
- worsening: true only when the caller says their condition is getting worse.

When unsure about a field, use null or false. Never fill a field from guesswork.`;

const FORM_SCHEMA = z.toJSONSchema(Form);
/** After the account is refused the model, skip it for a while so callers don't wait on a call that can't succeed. */
let pausedUntil = 0;
const PAUSE_MS = 10 * 60_000;

/** The model's reading of the caller's words, or null to fall back to the keyword rules. */
export async function understand(text: string, ctx: CallContext, now = new Date()): Promise<Understanding | null> {
  if (process.env.RECEPTION_NLU === "off" || Date.now() < pausedUntil) return null;
  const lastAgent = [...ctx.transcript].reverse().find((l) => l.role === "agent")?.text ?? "";
  const offers = ctx.booking.offers?.map((s, i) => `${i + 1}. ${s.doctorName}, ${describeSlot(s.start)}`) ?? [];
  const context = [
    `Today: ${now.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" })}`,
    `Call stage: ${ctx.state}${ctx.pendingIntent ? ` (caller wants: ${ctx.pendingIntent})` : ""}`,
    `Receptionist's last line: "${lastAgent}"`,
    offers.length ? `Slots offered:\n${offers.join("\n")}` : "No slots offered yet.",
    ctx.phoneBuffer ? `Phone digits collected so far: ${ctx.phoneBuffer}` : "",
    `Approved knowledge entries (id: what it answers):\n${KNOWLEDGE.map((k) => `${k.id}: ${k.answer}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");

  try {
    const res = await sarvamChat({
      model: MODEL, max_tokens: 400, temperature: 0,
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: `${context}\n\nThe caller just said:\n"""${text}"""` }],
      response_format: { type: "json_schema", json_schema: { name: "caller_turn", schema: FORM_SCHEMA, strict: true } },
    }, TIMEOUT_MS);
    const parsed = Form.safeParse(JSON.parse(res.message.content ?? ""));
    if (!parsed.success) { console.warn("nlu: form did not match the schema"); return null; }
    return sanitise(parsed.data as Understanding);
  } catch (e) {
    if (e instanceof SarvamChatError && (e.status === 401 || e.status === 402 || e.status === 403)) {
      pausedUntil = Date.now() + PAUSE_MS;
      console.warn(`nlu: Sarvam refused (${e.status}); using the keyword rules for 10 minutes`, e.message);
    } else console.warn("nlu: failed", (e as Error).message);
    return null;
  }
}
