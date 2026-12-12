/**
 * Documented mock hospital systems the receptionist calls as tools: patient records, scheduling, OPD queue and lab
 * reports, plus the approved knowledge base it is allowed to quote. Deterministic for a given clock, so the test
 * bench gives the same result every run. State round-trips through snapshot() so a live call survives across
 * stateless API requests. Pure TypeScript (browser- and Lambda-safe).
 *
 * Every tool can be switched to fail (the failure switch) to show graceful recovery.
 */

export const TOOL_NAMES = ["findPatient", "registerPatient", "searchSlots", "bookAppointment", "listAppointments", "rescheduleAppointment", "queueStatus", "labReportStatus"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export class ToolError extends Error {
  constructor(public tool: ToolName, message: string) { super(message); }
}

export interface MockPatient { id: string; name: string; phone: string; language?: string; noShows?: number }
export interface MockDoctor { id: string; name: string; specialty: string; days: number[]; hours: [number, number]; room: string; languages: string[] }
export interface Slot { doctorId: string; doctorName: string; specialty: string; start: string; room: string }
export interface MockAppointment extends Slot { id: string; patientId: string; status: "Booked" | "Rescheduled" | "Cancelled"; token: number }
export interface LabReport { patientId: string; test: string; status: "Sample pending" | "Processing" | "Ready"; readyBy?: string }
export interface QueueEntry { patientId: string; token: number; doctorId: string; nowServing: number }

export interface HospitalSnapshot { patients: MockPatient[]; appointments: MockAppointment[]; failing: ToolName[]; seq: number }

export const DOCTORS: MockDoctor[] = [
  { id: "d-gen-1", name: "Dr. Kavya Rao", specialty: "General Medicine", days: [1, 2, 3, 4, 5, 6], hours: [9, 13], room: "OPD 3", languages: ["en", "hi", "kn"] },
  { id: "d-car-1", name: "Dr. Arjun Shetty", specialty: "Cardiology", days: [1, 3, 5], hours: [10, 14], room: "Heart Centre 1", languages: ["en", "kn"] },
  { id: "d-der-1", name: "Dr. Meera Iyer", specialty: "Dermatology", days: [2, 4, 6], hours: [11, 15], room: "OPD 7", languages: ["en", "hi"] },
  { id: "d-ort-1", name: "Dr. Rahul Verma", specialty: "Orthopaedics", days: [1, 2, 4, 5], hours: [9, 12], room: "OPD 5", languages: ["en", "hi"] },
  { id: "d-ped-1", name: "Dr. Sneha Gowda", specialty: "Paediatrics", days: [1, 2, 3, 4, 5, 6], hours: [9, 12], room: "Child OPD", languages: ["en", "kn"] },
  { id: "d-ent-1", name: "Dr. Imran Khan", specialty: "ENT", days: [2, 3, 5], hours: [14, 17], room: "OPD 9", languages: ["en", "hi"] },
  { id: "d-gyn-1", name: "Dr. Lakshmi Nair", specialty: "Gynaecology", days: [1, 3, 4, 6], hours: [10, 13], room: "Women's OPD", languages: ["en", "hi", "kn"] },
  { id: "d-eye-1", name: "Dr. Farah Ali", specialty: "Ophthalmology", days: [1, 2, 3, 5], hours: [9, 12], room: "Eye OPD", languages: ["en", "hi"] },
];

const SEED_PATIENTS: MockPatient[] = [
  { id: "p-1001", name: "Ramesh Kumar", phone: "9845012345", language: "kn" },
  { id: "p-1002", name: "Anita Sharma", phone: "9900112233", language: "hi" },
  { id: "p-1003", name: "John Mathew", phone: "9123456780", language: "en" },
  { id: "p-1004", name: "Fatima Begum", phone: "9988776655", language: "hi", noShows: 2 },
];

/** Approved hospital knowledge. The agent may only answer questions from these entries. */
export const KNOWLEDGE: { id: string; keywords: string[]; answer: string }[] = [
  { id: "hours", keywords: ["timing", "timings", "hours", "open", "close", "opd time", "kab khulta", "samay"], answer: "The outpatient department is open Monday to Saturday, 9 am to 5 pm. Emergency is open 24 hours, every day." },
  { id: "emergency", keywords: ["emergency department", "emergency ward", "casualty", "trauma centre", "er open", "where is your emergency"], answer: "Our emergency department is open 24 hours, every day. For an ambulance, call 108." },
  { id: "parking", keywords: ["parking", "park"], answer: "Visitor parking is available at the hospital; the security staff at the entrance will guide you." },
  { id: "visiting", keywords: ["visiting", "visit a patient", "visitor", "milne ka time"], answer: "Ward visiting hours are 4 pm to 7 pm. One visitor at a time per patient; ICU visits are 15 minutes at 5 pm." },
  { id: "fasting", keywords: ["fasting", "khali pet", "empty stomach", "before blood test", "sugar test", "lipid"], answer: "For fasting blood sugar or lipid tests, don't eat for 10 to 12 hours before. Water is fine. Bring your old reports." },
  { id: "bring", keywords: ["what to bring", "documents", "kya laana", "bring"], answer: "Please bring a photo ID, any old prescriptions and reports, and your insurance card if you have one. Arrive 15 minutes early." },
  { id: "fees", keywords: ["fee", "fees", "charges", "cost", "kitna paisa", "price"], answer: "Consultation fees depend on the doctor, and a follow-up within 7 days is free. Tell me the doctor or department and I'll check." },
  { id: "insurance", keywords: ["insurance", "cashless", "tpa", "mediclaim"], answer: "We accept cashless treatment with most major insurers and TPAs. The insurance desk near the main lobby can confirm your policy." },
];

const SPECIALTY_PREP: Record<string, string> = {
  Cardiology: "Bring any ECG or echo reports, and your current medicines.",
  Dermatology: "Please don't apply creams on the affected area on the day of the visit.",
  Orthopaedics: "Bring any X-ray or MRI films and reports.",
  Ophthalmology: "Your pupils may be dilated, so please don't drive yourself home.",
  Paediatrics: "Bring the child's vaccination card.",
};
export const prepFor = (specialty: string) => SPECIALTY_PREP[specialty] ?? "Please bring a photo ID and any old reports, and arrive 15 minutes early.";

// IST helpers. The clock is passed in so tests are deterministic.
const IST = 5.5 * 3600_000;
const istParts = (d: Date) => { const x = new Date(d.getTime() + IST); return { y: x.getUTCFullYear(), m: x.getUTCMonth(), day: x.getUTCDate(), dow: x.getUTCDay(), h: x.getUTCHours() }; };
const istDate = (y: number, m: number, day: number, h: number, min = 0) => new Date(Date.UTC(y, m, day, h, min) - IST);

export function describeSlot(iso: string, locale = "en-IN"): string {
  return new Date(iso).toLocaleString(locale, { weekday: "long", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
}

export class MockHospital {
  patients: MockPatient[]; appointments: MockAppointment[]; failing: Set<ToolName>; private seq: number;
  readonly calls: { tool: ToolName; ok: boolean }[] = [];

  constructor(public now: () => Date, snap?: HospitalSnapshot) {
    this.patients = snap?.patients ?? SEED_PATIENTS.map((p) => ({ ...p }));
    this.failing = new Set(snap?.failing ?? []);
    this.seq = snap?.seq ?? 0;
    this.appointments = snap?.appointments ?? this.seedAppointments();
  }

  snapshot(): HospitalSnapshot { return { patients: this.patients, appointments: this.appointments, failing: [...this.failing], seq: this.seq }; }
  setFailing(tools: ToolName[]) { this.failing = new Set(tools); }

  private seedAppointments(): MockAppointment[] {
    // Anita has a dermatology visit in two days; John has a cardiology visit later this week.
    const anita = this.slotsFor(DOCTORS[2], 2)[0]; const john = this.slotsFor(DOCTORS[1], 3)[1];
    const seeded: MockAppointment[] = [];
    if (anita) seeded.push({ ...anita, id: "a-5001", patientId: "p-1002", status: "Booked", token: 12 });
    if (john) seeded.push({ ...john, id: "a-5002", patientId: "p-1003", status: "Booked", token: 7 });
    return seeded;
  }

  private guard(tool: ToolName) {
    const ok = !this.failing.has(tool);
    this.calls.push({ tool, ok });
    if (!ok) throw new ToolError(tool, `${tool} is not responding`);
  }

  /** Free 15-minute slots for one doctor, starting `fromDays` days ahead (0 = today, only future times), after `after` if given. */
  private slotsFor(doc: MockDoctor, fromDays: number, maxDays = 7, after?: string): Slot[] {
    const n = this.now(); const p = istParts(n); const out: Slot[] = [];
    for (let d = fromDays; d < fromDays + maxDays && out.length < 4; d++) {
      const base = istDate(p.y, p.m, p.day + d, 0);
      const dow = istParts(base).dow;
      if (!doc.days.includes(dow)) continue;
      const bp = istParts(base);
      for (let h = doc.hours[0]; h < doc.hours[1] && out.length < 4; h++) {
        for (const min of [0, 30]) {
          const start = istDate(bp.y, bp.m, bp.day, h, min);
          if (start.getTime() <= n.getTime() + 30 * 60_000) continue;
          const iso = start.toISOString();
          if (after && iso <= after) continue;
          if (this.appointments?.some((a) => a.doctorId === doc.id && a.start === iso && a.status !== "Cancelled")) continue;
          out.push({ doctorId: doc.id, doctorName: doc.name, specialty: doc.specialty, start: iso, room: doc.room });
          break; // spread offers across the morning: one per hour
        }
      }
    }
    return out;
  }

  // ---------- tools ----------
  findPatient(phone: string): MockPatient | null {
    this.guard("findPatient");
    return this.patients.find((p) => p.phone === phone) ?? null;
  }
  registerPatient(name: string, phone: string, language?: string): MockPatient {
    this.guard("registerPatient");
    const p = { id: `p-${2000 + ++this.seq}`, name, phone, language };
    this.patients.push(p);
    return p;
  }
  /** Up to three free slots; `after` (an ISO start) skips past slots already offered, for "any other slots?". */
  searchSlots(specialty: string, fromDays = 0, after?: string): Slot[] {
    this.guard("searchSlots");
    return DOCTORS.filter((d) => d.specialty === specialty).flatMap((d) => this.slotsFor(d, fromDays, after ? 14 : 7, after))
      .sort((a, b) => a.start.localeCompare(b.start)).slice(0, 3);
  }
  bookAppointment(patientId: string, slot: Slot): MockAppointment {
    this.guard("bookAppointment");
    if (this.appointments.some((a) => a.doctorId === slot.doctorId && a.start === slot.start && a.status !== "Cancelled")) throw new ToolError("bookAppointment", "Slot already taken");
    const sameDay = this.appointments.filter((a) => a.doctorId === slot.doctorId && a.start.slice(0, 10) === slot.start.slice(0, 10)).length;
    const appt: MockAppointment = { ...slot, id: `a-${6000 + ++this.seq}`, patientId, status: "Booked", token: 8 + sameDay };
    this.appointments.push(appt);
    return appt;
  }
  listAppointments(patientId: string): MockAppointment[] {
    this.guard("listAppointments");
    const now = this.now().toISOString();
    return this.appointments.filter((a) => a.patientId === patientId && a.status === "Booked" && a.start > now).sort((a, b) => a.start.localeCompare(b.start));
  }
  rescheduleAppointment(appointmentId: string, slot: Slot): MockAppointment {
    this.guard("rescheduleAppointment");
    const old = this.appointments.find((a) => a.id === appointmentId);
    if (!old) throw new ToolError("rescheduleAppointment", "Appointment not found");
    old.status = "Rescheduled";
    const appt: MockAppointment = { ...slot, id: `a-${6000 + ++this.seq}`, patientId: old.patientId, status: "Booked", token: old.token };
    this.appointments.push(appt);
    return appt;
  }
  queueStatus(patientId: string): QueueEntry | null {
    this.guard("queueStatus");
    const todayIst = istParts(this.now());
    const todays = this.appointments.find((a) => { const p = istParts(new Date(a.start)); return a.patientId === patientId && a.status === "Booked" && p.day === todayIst.day && p.m === todayIst.m; });
    if (todays) return { patientId, token: todays.token, doctorId: todays.doctorId, nowServing: Math.max(1, todays.token - 4) };
    // Ramesh is in today's general OPD queue in the seed data
    return patientId === "p-1001" ? { patientId, token: 23, doctorId: "d-gen-1", nowServing: 18 } : null;
  }
  labReportStatus(patientId: string): LabReport[] {
    this.guard("labReportStatus");
    const reports: Record<string, LabReport[]> = {
      "p-1001": [{ patientId: "p-1001", test: "HbA1c", status: "Ready" }, { patientId: "p-1001", test: "Lipid profile", status: "Processing", readyBy: "6 pm today" }],
      "p-1002": [{ patientId: "p-1002", test: "Thyroid profile", status: "Ready" }],
      "p-1003": [{ patientId: "p-1003", test: "Complete blood count", status: "Sample pending" }],
    };
    return reports[patientId] ?? [];
  }
}
