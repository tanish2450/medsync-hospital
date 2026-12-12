/**
 * What the language model is allowed to tell the receptionist about one caller turn. Every field is a closed choice
 * or a value the code checks (digits, a name), so the model can only interpret the caller: it never writes what the
 * receptionist says. Replies stay the fixed lines in language.ts and the approved knowledge in hospital.ts.
 *
 * Pure TypeScript: no AWS imports. The Bedrock call that fills this in lives in lib/nlu.ts.
 */
import { KNOWLEDGE } from "./hospital.js";
import type { Intent } from "./language.js";

export const SPECIALTIES = ["General Medicine", "Cardiology", "Dermatology", "Orthopaedics", "Paediatrics", "ENT", "Gynaecology", "Ophthalmology"] as const;
export const KB_TOPICS = KNOWLEDGE.map((k) => k.id);
export const NLU_INTENTS = ["book", "reschedule", "report", "token", "human", "bye", "medical_advice", "question", "none"] as const;

export interface Understanding {
  /** The caller's request this turn. "question" = asks something the approved knowledge may answer; "none" = no new request (an answer, a yes/no, chit-chat). */
  intent: (typeof NLU_INTENTS)[number];
  /** Department the caller needs, from what they say is wrong or who they want to see. */
  specialty: (typeof SPECIALTIES)[number] | null;
  /** Days from today the caller wants (0 today, 1 tomorrow...), only if they said a day. */
  dayOffset: number | null;
  /** 1-based number of the offered slot the caller picked, only if they picked one. */
  slotChoice: number | null;
  /** The caller wants to hear different or later slots than the ones offered. */
  wantsOtherSlots: boolean;
  /** A yes or no answer to the receptionist's last question. */
  answer: "yes" | "no" | null;
  /** Every digit of a phone number the caller said this turn, in order (may be part of a number). */
  phoneDigits: string | null;
  /** The caller's or patient's name, only if they gave it this turn. */
  name: string | null;
  /** Who the patient is to the caller ("father", "mother"...), if the caller is calling for someone else. */
  relation: string | null;
  /** The approved knowledge entry that answers the caller's question, if any. */
  kbTopic: string | null;
  /** The caller says their condition is getting worse (the rules check named emergencies separately). */
  worsening: boolean;
}

/** The receptionist's intent from the model's, in the names receptionist.ts uses. */
export function toIntent(u: Understanding): Intent | null {
  return u.intent === "question" || u.intent === "none" ? null : u.intent;
}

/** Keeps only values the code can trust: known enums, sane numbers, digits only, a plausible name. */
export function sanitise(raw: Understanding): Understanding {
  const digits = (raw.phoneDigits ?? "").replace(/\D/g, "");
  const name = (raw.name ?? "").trim();
  return {
    intent: (NLU_INTENTS as readonly string[]).includes(raw.intent) ? raw.intent : "none",
    specialty: raw.specialty && (SPECIALTIES as readonly string[]).includes(raw.specialty) ? raw.specialty : null,
    dayOffset: Number.isInteger(raw.dayOffset) && raw.dayOffset! >= 0 && raw.dayOffset! <= 30 ? raw.dayOffset : null,
    slotChoice: Number.isInteger(raw.slotChoice) && raw.slotChoice! >= 1 && raw.slotChoice! <= 3 ? raw.slotChoice : null,
    wantsOtherSlots: raw.wantsOtherSlots === true,
    answer: raw.answer === "yes" || raw.answer === "no" ? raw.answer : null,
    phoneDigits: digits.length ? digits.slice(0, 13) : null,
    name: name && name.length <= 40 && /^[\p{L}\p{M} .'-]+$/u.test(name) ? name : null,
    relation: raw.relation && /^[\p{L} -]{2,20}$/u.test(raw.relation) ? raw.relation.toLowerCase() : null,
    kbTopic: raw.kbTopic && KB_TOPICS.includes(raw.kbTopic) ? raw.kbTopic : null,
    worsening: raw.worsening === true,
  };
}
