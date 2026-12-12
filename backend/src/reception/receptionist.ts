/**
 * The receptionist call pipeline, in text mode (the browser voice loop feeds it transcripts):
 *
 *   speech-to-text partials ──► red-flag rules ──hit──► ESCALATED: fixed line + handoff card (AI never runs)
 *                                     │ no hit
 *                                     ▼
 *                              agent (journey state machine + hospital tools)
 *
 * Rules decide when to escalate, the agent decides how to help with everything else, and staff own clinical
 * judgement. The agent may request an escalation; nothing can cancel one. Pure TypeScript: no Node or AWS imports.
 */
import { RedFlagScanner, defaultScanner, escalationLine, wordPartials, type RedFlagHit, type Urgency } from "./redflags.js";
import { KNOWLEDGE, MockHospital, ToolError, describeSlot, prepFor, type HospitalSnapshot, type Slot, type ToolName } from "./hospital.js";
import {
  detectChoice, detectDay, detectIntent, detectLanguage, detectRelation, detectSpecialty, digitsIn, extractName, extractPhone,
  isNo, isQuestion, isYes, say, wantsOther, worsening, type Intent, type Lang, type Script,
} from "./language.js";
import { toIntent, type Understanding } from "./understanding.js";

export type JourneyState =
  | "greeting" | "identify" | "register" | "intent"
  | "booking.specialty" | "booking.choose" | "booking.confirm" | "booked"
  | "reschedule.choose" | "reschedule.confirm" | "rescheduled"
  | "report_status" | "token_status" | "info" | "callback" | "handoff" | "escalated" | "ended";

export const JOURNEY_STAGES: { key: string; label: string; states: JourneyState[] }[] = [
  { key: "greet", label: "Greeting", states: ["greeting"] },
  { key: "identify", label: "Identify", states: ["identify", "register"] },
  { key: "intent", label: "Understand", states: ["intent", "info", "report_status", "token_status"] },
  { key: "schedule", label: "Schedule", states: ["booking.specialty", "booking.choose", "booking.confirm", "reschedule.choose", "reschedule.confirm"] },
  { key: "confirm", label: "Confirmed", states: ["booked", "rescheduled"] },
  { key: "close", label: "Closed", states: ["ended"] },
];

export type HandoffKind = "red_flag" | "agent_escalation" | "caller_request" | "tool_failure" | "identity_failure" | "no_slots";
export interface HandoffCard {
  id: string; callId: string; createdAt: string; kind: HandoffKind; urgency: Urgency | "routine";
  category?: string; ruleId?: string; pattern?: string;
  /** The caller's exact words that triggered it. */
  trigger?: string;
  callerPhone?: string; patientId?: string; patientName?: string; relation?: string; newPatient?: boolean;
  language: Lang; stateBefore: JourneyState; collected: string[]; transcriptTail: { role: string; text: string }[];
  status: "open" | "acknowledged"; acknowledgedBy?: string; acknowledgedAt?: string;
}

export interface CallEvent { at: string; type: "state" | "tool" | "red_flag" | "handoff" | "language"; detail: string }
export interface TranscriptLine { role: "caller" | "agent"; text: string; at: string; lang: Lang; interrupted?: boolean }

export interface CallContext {
  id: string; startedAt: string; state: JourneyState; lang: Lang; script: Script; channel: "voice" | "text" | "bench";
  callerPhone?: string; relation?: string;
  patient?: { id: string; name: string; phone: string; isNew: boolean };
  pendingIntent?: Intent;
  booking: { specialty?: string; fromDays?: number; offers?: Slot[]; chosen?: Slot; rescheduleOf?: string; rescheduleSpecialty?: string };
  attempts: number;
  /** Digits of a phone number the caller is giving in pieces ("98450", then "12345"). */
  phoneBuffer?: string;
  escalation?: { source: "rules" | "agent"; hit?: RedFlagHit; at: string; stateBefore: JourneyState; detectedAtWord?: number; utteranceWords?: number; spokenMsToDetect?: number };
  handoffs: HandoffCard[]; transcript: TranscriptLine[]; events: CallEvent[]; completed: string[];
  /**
   * The AI agent's side of the call (lib/agent.ts): its message history, replayed exactly as returned, and what its
   * tools returned this call, which is all it may book or state. Absent when the call runs on the rules.
   */
  agent?: { messages: unknown[]; offered: { doctorId: string; doctorName: string; start: string }[]; facts: string[]; turns: number };
}

export interface TurnInput {
  text: string;
  /** Cumulative partial transcripts from streaming speech-to-text. Defaults to word-by-word partials of `text`. */
  partials?: string[];
  /**
   * The language model's reading of this turn, when available. It only replaces the keyword rules' interpretation;
   * the red-flag rules still run first and every reply is still a fixed line or approved knowledge.
   */
  understood?: Understanding;
}
export interface TurnResult {
  reply: string; state: JourneyState; lang: Lang; script: Script;
  escalated: boolean; redFlag?: RedFlagHit; detectedAtWord?: number;
  /** True when the rules cut the turn off: the AI agent never saw it. */
  agentSkipped: boolean;
  toolCalls: { tool: ToolName; ok: boolean }[]; handoff?: HandoffCard; latencyMs: number;
}

const echoWords = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

/**
 * True when a "caller" line is really the receptionist's own voice picked up by the microphone: three or more words,
 * nearly all of them from one of its recent lines. The red-flag rules run before this is consulted.
 */
export function looksLikeEcho(text: string, recentAgentLines: string[]): boolean {
  const heard = echoWords(text);
  if (heard.length < 3) return false;
  return recentAgentLines.some((line) => {
    const said = new Set(echoWords(line));
    return heard.filter((w) => said.has(w)).length / heard.length >= 0.75;
  });
}

/** Average conversational speech is about 150 words a minute: 400 ms a word. */
export const MS_PER_WORD = 400;
const uid = () => Math.random().toString(36).slice(2, 10);
const perfNow = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export class ReceptionCall {
  readonly ctx: CallContext;
  private pending: { tool: ToolName; ok: boolean }[] = [];
  /** The model's reading of the current turn, or null to use the keyword rules. */
  private u: Understanding | null = null;

  constructor(ctx: CallContext, readonly hospital: MockHospital, private scanner: RedFlagScanner = defaultScanner, private now: () => Date = () => new Date()) {
    this.ctx = ctx;
  }

  /**
   * `caller` is a signed-in patient calling from the app: they are already identified, so the call skips asking for
   * a phone number and they are added to the hospital records for this call if they are not there yet.
   */
  static start(opts: {
    id?: string; now?: () => Date; hospital?: MockHospital; channel?: CallContext["channel"]; scanner?: RedFlagScanner;
    caller?: { id: string; name: string; phone?: string };
  }): { call: ReceptionCall; greeting: string } {
    const now = opts.now ?? (() => new Date());
    const ctx: CallContext = {
      id: opts.id ?? `call-${uid()}`, startedAt: now().toISOString(), state: "greeting", lang: "en", script: "latin", channel: opts.channel ?? "text",
      booking: {}, attempts: 0, handoffs: [], transcript: [], events: [], completed: [],
    };
    const call = new ReceptionCall(ctx, opts.hospital ?? new MockHospital(now), opts.scanner, now);
    if (opts.caller) {
      const phone = (opts.caller.phone ?? "").replace(/\D/g, "").slice(-10);
      const known = phone ? call.hospital.patients.find((p) => p.phone === phone) : undefined;
      const record = known ?? { id: opts.caller.id, name: opts.caller.name, phone };
      if (!known) call.hospital.patients.push(record);
      ctx.patient = { id: record.id, name: record.name, phone, isNew: false };
      if (phone) ctx.callerPhone = phone;
    }
    const first = opts.caller?.name.split(" ")[0];
    const greeting = first ? `Namaste ${first}! ${say("greeting", "en", "latin").replace(/^Namaste, (\w)/, (_, c: string) => c.toUpperCase())}` : say("greeting", "en", "latin");
    call.log("agent", greeting);
    call.event("state", "greeting");
    return { call, greeting };
  }

  static restore(ctx: CallContext, snap: HospitalSnapshot, now: () => Date = () => new Date()): ReceptionCall {
    return new ReceptionCall(ctx, new MockHospital(now, snap), defaultScanner, now);
  }

  // ---------- bookkeeping ----------
  private iso() { return this.now().toISOString(); }
  private log(role: TranscriptLine["role"], text: string, interrupted?: boolean) {
    this.ctx.transcript.push({ role, text, at: this.iso(), lang: this.ctx.lang, ...(interrupted ? { interrupted } : {}) });
  }
  private event(type: CallEvent["type"], detail: string) { this.ctx.events.push({ at: this.iso(), type, detail }); }
  private go(state: JourneyState) {
    if (this.ctx.state !== state) { this.ctx.state = state; this.event("state", state); }
  }
  private t(key: string, vars: Record<string, string | number> = {}) { return say(key, this.ctx.lang, this.ctx.script, vars); }

  /** Runs a hospital tool, recording the call for the audit log and the test bench. */
  private tool<T>(name: ToolName, fn: () => T): T {
    try {
      const r = fn();
      this.pending.push({ tool: name, ok: true }); this.event("tool", `${name} ok`);
      return r;
    } catch (e) {
      this.pending.push({ tool: name, ok: false }); this.event("tool", `${name} failed`);
      throw e;
    }
  }

  private summary(): string[] {
    const c = this.ctx; const out: string[] = [];
    if (c.patient) out.push(`Patient: ${c.patient.name} (${c.patient.isNew ? "new, registered on this call" : `returning, ${c.patient.id}`})`);
    if (c.callerPhone) out.push(`Phone: ${c.callerPhone}`);
    if (c.relation) out.push(`Caller is the patient's ${c.relation}`);
    if (c.pendingIntent) out.push(`Wanted: ${c.pendingIntent.replace("_", " ")}`);
    if (c.booking.specialty) out.push(`Department: ${c.booking.specialty}`);
    if (c.booking.chosen) out.push(`Slot discussed: ${c.booking.chosen.doctorName}, ${this.when(c.booking.chosen.start)}`);
    if (c.completed.length) out.push(`Done on this call: ${c.completed.join(", ")}`);
    return out;
  }

  private handoff(kind: HandoffKind, urgency: HandoffCard["urgency"], extra: Partial<HandoffCard> = {}): HandoffCard {
    const c = this.ctx;
    const card: HandoffCard = {
      id: `ho-${uid()}`, callId: c.id, createdAt: this.iso(), kind, urgency,
      callerPhone: c.callerPhone, patientId: c.patient?.id, patientName: c.patient?.name, relation: c.relation, newPatient: c.patient?.isNew,
      language: c.lang, stateBefore: c.state, collected: this.summary(),
      transcriptTail: c.transcript.slice(-6).map(({ role, text }) => ({ role, text })), status: "open", ...extra,
    };
    c.handoffs.push(card);
    this.event("handoff", `${kind} (${urgency})`);
    return card;
  }

  private result(reply: string, t0: number, extra: Partial<TurnResult> = {}): TurnResult {
    this.log("agent", reply);
    const toolCalls = this.pending; this.pending = [];
    return {
      reply, state: this.ctx.state, lang: this.ctx.lang, script: this.ctx.script,
      escalated: !!this.ctx.escalation, agentSkipped: false, toolCalls, latencyMs: perfNow() - t0, ...extra,
    };
  }

  // ---------- hooks for the AI agent (lib/agent.ts), which runs the conversation when it is available ----------
  /** Records what the caller said this turn (after the red-flag check found nothing) and adopts their language. */
  agentHeard(text: string) { this.adoptLanguage(text); this.log("caller", text); }
  /** Records the agent's reply and returns it as a normal turn result, so the API and the call screen treat it alike. */
  agentSaid(reply: string, toolCalls: { tool: string; ok: boolean }[], latencyMs: number): TurnResult {
    this.log("agent", reply);
    // The agent's tools have their own names; the call screen only displays them.
    return { reply, state: this.ctx.state, lang: this.ctx.lang, script: this.ctx.script, escalated: !!this.ctx.escalation, agentSkipped: false, toolCalls: toolCalls as TurnResult["toolCalls"], latencyMs };
  }
  agentStage(state: JourneyState) { this.go(state); }
  /** The agent failed mid-turn: take back the caller line it recorded, so the rules can record it themselves. */
  agentUnheard(text: string) { const last = this.ctx.transcript.at(-1); if (last?.role === "caller" && last.text === text) this.ctx.transcript.pop(); }
  agentEvent(detail: string) { this.event("tool", detail); }
  agentDone(item: string) { if (!this.ctx.completed.includes(item)) this.ctx.completed.push(item); }
  /** The agent asked for a person, or a hospital system failed: a staff card, and the call waits for staff. */
  agentHandoff(kind: HandoffKind, urgency: HandoffCard["urgency"], trigger: string): HandoffCard {
    const card = this.handoff(kind, urgency, { trigger });
    if (kind !== "tool_failure") this.go("handoff");
    return card;
  }
  /** The agent judged the caller's condition urgent although no fixed rule fired. Sticky, like a rules escalation. */
  agentEscalate(reason: string): HandoffCard {
    this.ctx.escalation = { source: "agent", at: this.iso(), stateBefore: this.ctx.state };
    const card = this.handoff("agent_escalation", "urgent", { trigger: reason });
    this.go("escalated");
    return card;
  }
  /** The fixed escalation line in the caller's language. */
  escalationLine() { return escalationLine({ category: "agent" }, this.ctx.lang, this.ctx.script); }

  // ---------- the fast lane ----------
  /** Escalates on a red flag: state ESCALATED, one fixed line, a handoff card. The agent does not run. */
  private escalate(hit: RedFlagHit, words: number | undefined, t0: number, utteranceWords?: number): TurnResult {
    const stateBefore = this.ctx.state;
    this.ctx.escalation = { source: "rules", hit, at: this.iso(), stateBefore, detectedAtWord: words, utteranceWords, spokenMsToDetect: words ? words * MS_PER_WORD : undefined };
    this.event("red_flag", `${hit.ruleId} matched "${hit.matched}" (pattern ${hit.pattern})`);
    const card = this.handoff("red_flag", hit.urgency, { category: hit.category, ruleId: hit.ruleId, pattern: hit.pattern, trigger: hit.matched, stateBefore });
    this.go("escalated");
    const line = escalationLine(hit, this.ctx.lang, this.ctx.script);
    return this.result(line, t0, { escalated: true, redFlag: hit, detectedAtWord: words, agentSkipped: true, handoff: card });
  }

  /**
   * For the live voice loop: check one partial transcript the moment it arrives. Returns the escalation if it fires,
   * otherwise null (wait for the final transcript and call turn()).
   */
  partial(text: string): TurnResult | null {
    if (this.ctx.escalation || this.ctx.state === "ended") return null;
    const hit = this.scanner.scan(text);
    if (!hit) return null;
    const t0 = perfNow();
    this.adoptLanguage(text);
    this.log("caller", text, true);
    return this.escalate(hit, text.trim().split(/\s+/).length, t0);
  }

  private adoptLanguage(text: string) {
    const g = detectLanguage(text);
    if (g.confident && (g.lang !== this.ctx.lang || g.script !== this.ctx.script)) {
      this.ctx.lang = g.lang; this.ctx.script = g.script; this.event("language", `${g.lang}/${g.script}`);
    }
  }

  /** One caller turn: rules first on every partial, then the agent. */
  turn(input: TurnInput): TurnResult {
    const t0 = perfNow();
    const text = input.text.trim();
    this.u = input.understood ?? null;
    this.adoptLanguage(text);

    // After an escalation the call belongs to staff: the agent never runs again on this call.
    if (this.ctx.escalation) { this.log("caller", text); return this.result(this.t("stillEscalated"), t0, { agentSkipped: true }); }
    if (this.ctx.state === "ended") { this.log("caller", text); return this.result(this.t("ended"), t0, { agentSkipped: true }); }

    const partials = input.partials?.length ? input.partials : wordPartials(text);
    const fired = this.scanner.scanPartials([...partials, text]);
    if (fired) {
      const words = fired.partialIndex < partials.length ? partials[fired.partialIndex].trim().split(/\s+/).length : text.split(/\s+/).length;
      this.log("caller", fired.partialIndex < partials.length ? partials[fired.partialIndex] : text, fired.partialIndex < partials.length - 1);
      return this.escalate(fired.hit, words, t0, text.split(/\s+/).length);
    }

    this.log("caller", text);
    if (this.ctx.state === "handoff") return this.result(this.t("stillHandoff"), t0);
    try {
      return this.agent(text, t0);
    } catch (e) {
      if (e instanceof ToolError) return this.toolDown(e, t0);
      throw e;
    }
  }

  // ---------- the agent (deterministic, for now) ----------
  private toolDown(e: ToolError, t0: number): TurnResult {
    const system = /Slot|Appointment/.test(e.tool) ? "scheduling system" : /Patient/.test(e.tool) ? "patient records system" : e.tool === "queueStatus" ? "OPD queue system" : "lab system";
    const card = this.handoff("tool_failure", "routine", { trigger: `${e.tool}: ${e.message}` });
    this.go("callback");
    const phone = this.ctx.callerPhone ? ` (${this.ctx.callerPhone.replace(/(\d{5})(\d{5})/, "$1 $2")})` : "";
    return this.result(this.t("toolDown", { system, phone }), t0, { handoff: card });
  }

  private agent(text: string, t0: number): TurnResult {
    const c = this.ctx;
    const relation = this.u?.relation ?? detectRelation(text); if (relation && !c.relation) c.relation = relation;
    const phone = this.phoneOf(text); if (phone) c.callerPhone = phone;

    // The agent's own escalation request: worsening symptoms the fixed rules don't name.
    if (worsening(text) || this.u?.worsening) {
      c.escalation = { source: "agent", at: this.iso(), stateBefore: c.state };
      const card = this.handoff("agent_escalation", "urgent", { trigger: text });
      this.go("escalated");
      return this.result(escalationLine({ category: "agent" }, c.lang, c.script), t0, { escalated: true, handoff: card });
    }

    let intent = this.intentOf(text);
    // "How much is the consultation fee?" is a question for the knowledge base, not a booking request.
    if (!this.u && (intent === "book" || intent === null) && isQuestion(text) && this.lookup(text) && !detectSpecialty(text)) intent = null;
    if (intent === "human") {
      const card = this.handoff("caller_request", "routine", { trigger: text });
      this.go("handoff");
      return this.result(this.t("handoff"), t0, { handoff: card });
    }
    if (intent === "medical_advice") { this.go("intent"); return this.result(this.t("noAdvice"), t0); }

    // Mid-flow states consume their expected answer before anything else.
    switch (c.state) {
      case "identify": return this.identify(text, t0);
      case "register": return this.register(text, t0);
      case "booking.specialty": case "booking.choose": if (!intent || intent === "book") return this.booking(text, t0); break;
      case "booking.confirm": if (!intent) return this.confirmBooking(text, t0); break;
      case "reschedule.choose": if (!intent || intent === "reschedule") return this.reschedule(text, t0); break;
      case "reschedule.confirm": if (!intent) return this.confirmReschedule(text, t0); break;
    }

    if (intent === "bye") { this.go("ended"); return this.result(this.t("bye"), t0); }

    // Approved knowledge only: questions are answered from KNOWLEDGE or not at all.
    if (!intent) {
      const kb = this.lookup(text);
      if (kb) { this.go("info"); return this.result(`${kb} ${c.lang === "en" ? "Anything else?" : ""}`.trim(), t0); }
      const asks = this.u ? this.u.intent === "question" : /\?|(what|when|where|how|why|do you|can i|is there|kya|kab|kahan|kaise|yenu|elli)\b/i.test(text) && !detectSpecialty(text);
      if (asks) { this.go("intent"); return this.result(this.t("unknownInfo"), t0); }
      // "Yes" to "would you like to book one?" after no appointments / no token
      if (this.yes(text) && ["reschedule.choose", "token_status", "intent"].includes(c.state) && c.pendingIntent && c.pendingIntent !== "book") return this.startIntent("book", text, t0);
      if (this.specialty(text)) return this.startIntent("book", text, t0);
      this.go("intent");
      return this.result(this.t("askIntent"), t0);
    }
    return this.startIntent(intent, text, t0);
  }

  /** The caller changed topic mid-flow: answer from approved knowledge, then return to where we were. */
  private aside(text: string): string {
    const kb = this.lookup(text);
    if (kb) { this.event("state", `${this.ctx.state} (answered aside)`); return `${kb} `; }
    return "";
  }

  private lookup(text: string): string | null {
    if (this.u) return KNOWLEDGE.find((k) => k.id === this.u!.kbTopic)?.answer ?? null;
    const t = text.toLowerCase();
    // The longest matching keyword wins, so "visiting hours" beats "hours".
    let best: { answer: string; len: number } | null = null;
    for (const k of KNOWLEDGE) for (const w of k.keywords) if (t.includes(w) && w.length > (best?.len ?? 0)) best = { answer: k.answer, len: w.length };
    return best?.answer ?? null;
  }

  // ---------- understanding: the model's reading when there is one, otherwise the keyword rules ----------
  private intentOf(text: string): Intent | null {
    const rules = detectIntent(text);
    if (!this.u) return rules;
    const model = toIntent(this.u);
    // Safety first: if the rules hear a request for medicine advice or for a person, honour it.
    if ((rules === "medical_advice" || rules === "human") && model !== "human") return rules;
    return model;
  }
  private specialty(text: string): string | null { return this.u ? this.u.specialty : detectSpecialty(text); }
  private yes(text: string) { return this.u?.answer ? this.u.answer === "yes" : isYes(text); }
  private no(text: string) { return this.u?.answer ? this.u.answer === "no" : isNo(text); }
  private nameOf(text: string) { return this.u ? this.u.name : extractName(text); }
  private other(text: string) { return this.u ? this.u.wantsOtherSlots : wantsOther(text); }
  private choice(text: string, offers: Slot[]): number | null {
    if (this.u?.slotChoice) return this.u.slotChoice - 1;
    if (this.other(text)) return null;
    return detectChoice(text, this.hours(offers));
  }
  /** A full mobile number from this turn, or from the pieces given over the last few turns. */
  private phoneOf(text: string): string | null {
    const direct = extractPhone(text) ?? (this.u?.phoneDigits ? extractPhone(this.u.phoneDigits) : null);
    if (direct) { this.ctx.phoneBuffer = undefined; return direct; }
    return null;
  }

  private startIntent(intent: Intent, text: string, t0: number): TurnResult {
    const c = this.ctx;
    c.pendingIntent = intent;
    if (intent === "book") {
      c.booking = { specialty: this.specialty(text) ?? undefined, fromDays: this.day(text) ?? undefined };
    } else if (intent === "reschedule") {
      c.booking = { fromDays: this.day(text) ?? undefined };
    }
    if (!c.patient) {
      if (c.callerPhone) return this.identify(c.callerPhone, t0);
      this.go("identify");
      return this.result(this.t("askPhone"), t0);
    }
    return this.continueIntent("", t0);
  }

  private day(text: string) { return this.u ? this.u.dayOffset : detectDay(text, new Date(this.now().getTime() + 5.5 * 3600_000).getUTCDay()); }

  private continueIntent(prefix: string, t0: number): TurnResult {
    const c = this.ctx; const p = prefix ? `${prefix} ` : "";
    switch (c.pendingIntent) {
      case "book": return this.offerSlots(p, t0);
      case "reschedule": return this.startReschedule(p, t0);
      case "report": {
        const reports = this.tool("labReportStatus", () => this.hospital.labReportStatus(c.patient!.id));
        this.go("report_status"); c.completed.push("report status");
        if (!reports.length) return this.result(p + this.t("noReports"), t0);
        const list = reports.map((r) => `${r.test}: ${r.status}${r.readyBy ? `, ready by ${r.readyBy}` : ""}`).join("; ");
        return this.result(p + this.t("reports", { list }), t0);
      }
      case "token": {
        const q = this.tool("queueStatus", () => this.hospital.queueStatus(c.patient!.id));
        this.go("token_status");
        if (!q) return this.result(p + this.t("noToken"), t0);
        c.completed.push("token status");
        const ahead = Math.max(0, q.token - q.nowServing - 1);
        return this.result(p + this.t("token", { token: q.token, serving: q.nowServing, ahead, mins: Math.max(5, ahead * 8) }), t0);
      }
      default: this.go("intent"); return this.result(p + this.t("askIntent"), t0);
    }
  }

  private identify(text: string, t0: number): TurnResult {
    const c = this.ctx;
    let phone = this.phoneOf(text);
    if (!phone) {
      // Speech recognition often splits a number across turns ("98450", "12345"): collect the pieces.
      const piece = this.u?.phoneDigits ?? digitsIn(text);
      if (piece) {
        const joined = (c.phoneBuffer ?? "") + piece;
        phone = extractPhone(joined);
        if (!phone && joined.length < 10) {
          c.phoneBuffer = joined;
          this.go("identify");
          return this.result(this.t("phoneMore", { digits: joined.replace(/(\d{5})(?=\d)/, "$1 ") }), t0);
        }
        c.phoneBuffer = undefined;
      }
    }
    if (!phone) {
      c.attempts++;
      if (c.attempts >= 3) { const card = this.handoff("identity_failure", "routine", { trigger: text }); this.go("handoff"); return this.result(this.t("handoff"), t0, { handoff: card }); }
      this.go("identify"); return this.result(this.t("phoneAgain"), t0);
    }
    c.callerPhone = phone;
    const found = this.tool("findPatient", () => this.hospital.findPatient(phone));
    if (found) {
      c.attempts = 0;
      c.patient = { id: found.id, name: found.name, phone, isNew: false };
      return this.continueIntent(this.t("welcomeBack", { name: found.name.split(" ")[0] }), t0);
    }
    if (c.pendingIntent === "book") { this.go("register"); return this.result(this.t("askName"), t0); }
    c.attempts++;
    if (c.attempts >= 2) { const card = this.handoff("identity_failure", "routine", { trigger: `No record for ${phone}` }); this.go("handoff"); return this.result(this.t("handoff"), t0, { handoff: card }); }
    this.go("identify");
    return this.result(this.t("notFound"), t0);
  }

  private register(text: string, t0: number): TurnResult {
    const c = this.ctx;
    const name = this.nameOf(text);
    if (!name) return this.result(this.t("askName"), t0);
    const p = this.tool("registerPatient", () => this.hospital.registerPatient(name, c.callerPhone!, c.lang));
    c.patient = { id: p.id, name: p.name, phone: p.phone, isNew: true };
    c.completed.push("registered");
    return this.continueIntent(this.t("registered", { name: p.name }), t0);
  }

  private offerSlots(prefix: string, t0: number, after?: string): TurnResult {
    const c = this.ctx; const b = c.booking;
    if (!b.specialty) { this.go("booking.specialty"); return this.result(prefix + this.t("askSpecialty"), t0); }
    const offers = this.tool("searchSlots", () => this.hospital.searchSlots(b.specialty!, b.fromDays ?? 0, after));
    if (!offers.length && after && b.offers?.length) { this.go("booking.choose"); return this.result(prefix + this.t("noMoreSlots"), t0); }
    if (!offers.length) {
      const card = this.handoff("no_slots", "routine", { trigger: `No ${b.specialty} slots` });
      this.go("callback");
      return this.result(prefix + this.t("noSlots", { specialty: b.specialty }), t0, { handoff: card });
    }
    b.offers = offers;
    this.go("booking.choose");
    const options = offers.map((s, i) => `${i + 1}, ${s.doctorName} on ${this.when(s.start)}`).join("; ");
    return this.result(prefix + this.t("offer", { specialty: b.specialty, options }), t0);
  }

  private booking(text: string, t0: number): TurnResult {
    const c = this.ctx; const b = c.booking;
    const spec = this.specialty(text); const day = this.day(text);
    if (spec && spec !== b.specialty) { b.specialty = spec; b.fromDays = day ?? b.fromDays; return this.offerSlots("", t0); }
    if (day !== null && day !== b.fromDays && !(b.offers && this.choice(text, b.offers) !== null)) { b.fromDays = day; return this.offerSlots("", t0); }
    if (c.state === "booking.specialty" || !b.offers) { if (!b.specialty) return this.result(this.t("askSpecialty"), t0); return this.offerSlots("", t0); }
    if (this.other(text)) return this.offerSlots("", t0, b.offers[b.offers.length - 1].start);
    const i = this.choice(text, b.offers);
    if (i === null || !b.offers[i]) return this.result(this.aside(text) + this.t("pickAgain"), t0);
    b.chosen = b.offers[i];
    this.go("booking.confirm");
    return this.result(this.t("confirm", { doctor: b.chosen.doctorName, when: this.when(b.chosen.start), room: b.chosen.room }), t0);
  }

  /** Slot times in the caller's script, so text-to-speech reads them naturally. */
  private when(iso: string) { return describeSlot(iso, this.ctx.script === "native" ? (this.ctx.lang === "hi" ? "hi-IN" : "kn-IN") : "en-IN"); }

  private hours(offers: Slot[]) { return offers.map((s) => new Date(new Date(s.start).getTime() + 5.5 * 3600_000).getUTCHours()); }

  private confirmBooking(text: string, t0: number): TurnResult {
    const c = this.ctx; const b = c.booking;
    if (this.other(text) && b.offers?.length) return this.offerSlots("", t0, b.offers[b.offers.length - 1].start);
    if (this.no(text)) { this.go("booking.choose"); return this.result(this.t("pickAgain"), t0); }
    if (!this.yes(text)) return this.result(this.aside(text) + this.t("confirm", { doctor: b.chosen!.doctorName, when: this.when(b.chosen!.start), room: b.chosen!.room }), t0);
    const appt = this.tool("bookAppointment", () => this.hospital.bookAppointment(c.patient!.id, b.chosen!));
    this.go("booked"); c.completed.push("booked"); c.pendingIntent = undefined;
    return this.result(this.t("booked", { doctor: appt.doctorName, when: this.when(appt.start), room: appt.room, token: appt.token, prep: prepFor(appt.specialty) }), t0);
  }

  private startReschedule(prefix: string, t0: number): TurnResult {
    const c = this.ctx; const b = c.booking;
    const appts = this.tool("listAppointments", () => this.hospital.listAppointments(c.patient!.id));
    if (!appts.length) { this.go("reschedule.choose"); return this.result(prefix + this.t("noAppointments"), t0); }
    const current = appts[0];
    b.rescheduleOf = current.id; b.rescheduleSpecialty = current.specialty; b.specialty = current.specialty;
    const cur = this.t("currentAppt", { specialty: current.specialty, when: this.when(current.start) });
    const offers = this.tool("searchSlots", () => this.hospital.searchSlots(current.specialty, b.fromDays ?? 0)).filter((s) => s.start !== current.start);
    if (!offers.length) {
      const card = this.handoff("no_slots", "routine", { trigger: `No ${current.specialty} slots to move to` });
      this.go("callback");
      return this.result(`${prefix}${cur} ${this.t("noSlots", { specialty: current.specialty })}`, t0, { handoff: card });
    }
    b.offers = offers;
    this.go("reschedule.choose");
    const options = offers.map((s, i) => `${i + 1}, ${this.when(s.start)}`).join("; ");
    return this.result(`${prefix}${cur} ${this.t("offer", { specialty: current.specialty, options })}`, t0);
  }

  private reschedule(text: string, t0: number): TurnResult {
    const c = this.ctx; const b = c.booking;
    if (!b.rescheduleOf) {
      // "Would you like to book one?" after no upcoming appointment
      if (this.yes(text)) return this.startIntent("book", text, t0);
      this.go("intent"); return this.result(this.t("askIntent"), t0);
    }
    const day = this.day(text);
    if (day !== null && day !== b.fromDays && !(b.offers && this.choice(text, b.offers) !== null)) { b.fromDays = day; return this.startReschedule("", t0); }
    const i = b.offers ? this.choice(text, b.offers) : null;
    if (i === null || !b.offers?.[i]) return this.result(this.aside(text) + this.t("pickAgain"), t0);
    b.chosen = b.offers[i];
    this.go("reschedule.confirm");
    return this.result(this.t("confirmMove", { specialty: b.rescheduleSpecialty!, when: this.when(b.chosen.start), doctor: b.chosen.doctorName }), t0);
  }

  private confirmReschedule(text: string, t0: number): TurnResult {
    const c = this.ctx; const b = c.booking;
    if (this.no(text)) { this.go("reschedule.choose"); return this.result(this.t("pickAgain"), t0); }
    if (!this.yes(text)) return this.result(this.aside(text) + this.t("confirmMove", { specialty: b.rescheduleSpecialty!, when: this.when(b.chosen!.start), doctor: b.chosen!.doctorName }), t0);
    const appt = this.tool("rescheduleAppointment", () => this.hospital.rescheduleAppointment(b.rescheduleOf!, b.chosen!));
    this.go("rescheduled"); c.completed.push("rescheduled"); c.pendingIntent = undefined;
    return this.result(this.t("rescheduled", { when: this.when(appt.start), doctor: appt.doctorName, room: appt.room, token: appt.token, prep: prepFor(appt.specialty) }), t0);
  }
}
