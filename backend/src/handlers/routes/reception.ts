import type { Route } from "../router.js";
import { HttpError, badRequest, forbidden, notFound, type Caller } from "../../lib/http.js";
import { getItem, putItem, query, updateItem } from "../../lib/db.js";
import { audit } from "../../lib/audit.js";
import { notify } from "../../lib/notify.js";
import { nowIso, today } from "../../lib/services.js";
import { ReceptionCall, JOURNEY_STAGES, looksLikeEcho, type CallContext, type HandoffCard, type TurnResult } from "../../reception/receptionist.js";
import { TOOL_NAMES, type HospitalSnapshot, type ToolName } from "../../reception/hospital.js";
import { defaultScanner } from "../../reception/redflags.js";
import { runBench, type BenchRun } from "../../reception/bench/runner.js";
import { SCENARIOS } from "../../reception/bench/scenarios.js";
import { synthesize, transcribeUrl, type CallLang } from "../../lib/voice.js";
import { understand } from "../../lib/nlu.js";
import { agentTurn } from "../../lib/agent.js";
import { detectIntent } from "../../reception/language.js";
import { sarvamConfigured, sarvamHear } from "../../lib/sarvam.js";
import type { Patient } from "../../lib/types.js";

/** Nurses monitor every call, answer handoffs and run the test bench. Patients call the hospital from their app. */
const DESK = ["admin_nurse"] as const;
const CALLERS = ["patient", "admin_nurse"] as const;
const MAX_TEXT = 600;

interface CallRecord {
  id: string; day: string; startedAt: string; updatedAt: string; state: string; lang: string; channel: string;
  escalated: boolean; patientName?: string; lastText?: string; openHandoffs: number;
  ctx: CallContext; hospital: HospitalSnapshot; startedBy: string;
}

const view = (r: CallRecord) => ({
  id: r.id, startedAt: r.startedAt, updatedAt: r.updatedAt, state: r.state, lang: r.lang, channel: r.channel, escalated: r.escalated,
  patientName: r.patientName, failing: r.hospital.failing, transcript: r.ctx.transcript, events: r.ctx.events, handoffs: r.ctx.handoffs,
  escalation: r.ctx.escalation, completed: r.ctx.completed, relation: r.ctx.relation, callerPhone: r.ctx.callerPhone, stages: JOURNEY_STAGES,
});

/** What a patient sees of their own call: the conversation and where it stands, not staff cards or audit events. */
const patientView = (r: CallRecord) => ({
  id: r.id, startedAt: r.startedAt, state: r.state, lang: r.lang, channel: r.channel, escalated: r.escalated,
  patientName: r.patientName, transcript: r.ctx.transcript, completed: r.ctx.completed, stages: JOURNEY_STAGES,
});
const viewFor = (caller: Caller, r: CallRecord) => (caller.role === "patient" ? patientView(r) : view(r));
const turnFor = (caller: Caller, t: TurnResult | null) => {
  if (!t || caller.role !== "patient") return t;
  const { reply, state, lang, script, escalated, agentSkipped, latencyMs } = t;
  return { reply, state, lang, script, escalated, agentSkipped, latencyMs, toolCalls: [] };
};

/** Loads a call; a patient may only open a call they placed. */
async function load(id: string, caller?: Caller): Promise<CallRecord> {
  const r = await getItem<CallRecord>("ReceptionCalls", { id });
  if (!r) throw notFound("Call not found");
  if (caller?.role === "patient" && r.startedBy !== caller.sub) throw forbidden("Not your call");
  return r;
}

/** Saves the call, files any new handoff cards, audits red flags and alerts the desk. */
async function save(call: ReceptionCall, prev: CallRecord | null, by: Caller, turn?: TurnResult): Promise<CallRecord> {
  const c = call.ctx; const at = nowIso();
  const known = new Set(prev?.ctx.handoffs.map((h) => h.id) ?? []);
  const fresh = c.handoffs.filter((h) => !known.has(h.id));
  const rec: CallRecord = {
    id: c.id, day: prev?.day ?? today(), startedAt: c.startedAt, updatedAt: at, state: c.state, lang: c.lang, channel: c.channel,
    escalated: !!c.escalation, patientName: c.patient?.name, lastText: c.transcript[c.transcript.length - 1]?.text.slice(0, 140),
    openHandoffs: (prev?.openHandoffs ?? 0) + fresh.length, ctx: c, hospital: call.hospital.snapshot(), startedBy: prev?.startedBy ?? by.sub,
  };
  await putItem("ReceptionCalls", rec as any);
  for (const card of fresh) await fileHandoff(card, by);
  if (turn?.redFlag) {
    await audit({ actor: by.sub, actorRole: by.role, action: "reception.red_flag", entity: `call#${c.id}`, after: { ruleId: turn.redFlag.ruleId, pattern: turn.redFlag.pattern, matched: turn.redFlag.matched, detectedAtWord: turn.detectedAtWord } });
  }
  return rec;
}

async function fileHandoff(card: HandoffCard, by: Caller) {
  await putItem("ReceptionHandoffs", card as any);
  await audit({ actor: by.sub, actorRole: by.role, action: `reception.handoff.${card.kind}`, entity: `call#${card.callId}`, after: { id: card.id, urgency: card.urgency, ruleId: card.ruleId ?? null } });
  const nurses = (await query<{ id: string }>("Users", { index: "byRole", pk: "role", pkValue: "admin_nurse" })).map((u) => u.id);
  const urgent = card.urgency !== "routine";
  const who = card.patientName ?? (card.callerPhone ? `caller ${card.callerPhone}` : "a caller");
  for (const userId of nurses) {
    await notify({
      userId, type: urgent ? "reception.emergency" : "reception.handoff",
      title: urgent ? `🚨 Red flag on a call: ${who}` : `Call needs staff: ${who}`,
      body: card.trigger ? `"${card.trigger}"` : card.kind.replace(/_/g, " "),
      sms: urgent ? "MedSync: a caller needs a nurse now. Open the reception desk." : undefined,
      payload: { link: "/reception", callId: card.callId, handoffId: card.id }, dedupeKey: `${card.id}#${userId}`,
    });
  }
}

/** Restores from a copy, so the stored record stays the "before" picture that save() compares against. */
const restore = (prev: CallRecord) => ReceptionCall.restore(structuredClone(prev.ctx), structuredClone(prev.hospital));

const cleanTools = (v: unknown): ToolName[] => (Array.isArray(v) ? v.filter((t): t is ToolName => (TOOL_NAMES as readonly string[]).includes(t)) : []);

export const receptionRoutes: Route[] = [
  {
    method: "POST", path: "/reception/calls", roles: [...CALLERS], status: 201,
    async handler({ caller, body }) {
      const channel = body.channel === "voice" ? "voice" : "text";
      // A signed-in patient is already identified: the receptionist greets them by name and skips the phone number.
      let who: { id: string; name: string; phone?: string } | undefined;
      if (caller.role === "patient") {
        const p = await getItem<Patient>("Patients", { id: caller.sub });
        who = { id: caller.sub, name: p?.name ?? caller.name, phone: p?.phone };
      }
      const { call, greeting } = ReceptionCall.start({ channel, caller: who });
      if (caller.role !== "patient") call.hospital.setFailing(cleanTools(body.failTools));
      const rec = await save(call, null, caller);
      return { call: viewFor(caller, rec), greeting };
    },
  },
  {
    method: "GET", path: "/reception/calls", roles: [...DESK],
    async handler({ query: q }) {
      const rows = await query<CallRecord>("ReceptionCalls", { index: "byDay", pk: "day", pkValue: q.day || today(), forward: false, limit: 50 });
      return rows.map(({ id, startedAt, updatedAt, state, lang, channel, escalated, patientName, lastText, openHandoffs }) => ({ id, startedAt, updatedAt, state, lang, channel, escalated, patientName, lastText, openHandoffs }));
    },
  },
  {
    method: "GET", path: "/reception/calls/:id", roles: [...CALLERS],
    async handler({ caller, params }) { return viewFor(caller, await load(params.id, caller)); },
  },
  {
    // One caller turn. `partials` are the streaming speech-to-text partials, so the rules see what the voice loop saw.
    method: "POST", path: "/reception/calls/:id/turns", roles: [...CALLERS],
    async handler({ caller, params, body }) {
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text || text.length > MAX_TEXT) throw badRequest(`Say something (1–${MAX_TEXT} characters)`);
      const partials = Array.isArray(body.partials) ? body.partials.filter((p: unknown) => typeof p === "string" && p.length <= MAX_TEXT).slice(0, 200) : undefined;
      const prev = await load(params.id, caller);
      const call = restore(prev);
      // Red flags come first, always: the model is never consulted on a turn the rules escalate.
      const flagged = defaultScanner.scanPartials([...(partials ?? []), text]);
      // The microphone heard the receptionist's own reply: drop it instead of answering itself.
      const recent = prev.ctx.transcript.filter((l) => l.role === "agent").slice(-2).map((l) => l.text);
      if (!flagged && looksLikeEcho(text, recent)) return { turn: null, ignored: "echo", call: viewFor(caller, prev) };
      const busy = flagged || prev.ctx.escalation || ["ended", "handoff"].includes(prev.ctx.state);
      // The AI agent runs the conversation for a signed-in patient. Medicine-advice requests keep the fixed refusal.
      let turn: TurnResult | null = null;
      if (!busy && caller.role === "patient" && call.ctx.patient && detectIntent(text) !== "medical_advice") {
        const p = await getItem<Patient>("Patients", { id: caller.sub });
        turn = await agentTurn(call, text, { id: caller.sub, name: p?.name ?? call.ctx.patient.name, language: p?.language });
      }
      if (!turn && !busy && caller.role === "patient" && call.ctx.patient && detectIntent(text) !== "medical_advice") {
        // The AI agent is unavailable. The rule-based receptionist only knows the demo hospital, so for a real patient
        // it must not pretend to book: staff call back instead, with what the patient said.
        call.agentHeard(text);
        if (call.ctx.state !== "callback") call.agentHandoff("tool_failure", "routine", `AI receptionist unavailable. Patient said: "${text.slice(0, 200)}"`);
        call.agentStage("callback");
        turn = call.agentSaid("Sorry, I can't do that over the phone right now. A member of our staff will call you back shortly with your request.", [], 0);
      }
      if (!turn) {
        // The rule-based receptionist (red flags, refusals, staff test calls), with the model's reading when available.
        if (call.ctx.agent && !busy) call.agentStage("intent");
        const understood = busy ? null : await understand(text, call.ctx);
        turn = call.turn({ text, partials, understood: understood ?? undefined });
      }
      const rec = await save(call, prev, caller, turn);
      return { turn: turnFor(caller, turn), call: viewFor(caller, rec) };
    },
  },
  {
    // The voice loop sends a partial the moment the browser's copy of the rules fires; the server re-checks it.
    method: "POST", path: "/reception/calls/:id/partial", roles: [...CALLERS],
    async handler({ caller, params, body }) {
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text || text.length > MAX_TEXT) throw badRequest("Invalid partial");
      const prev = await load(params.id, caller);
      const call = restore(prev);
      const turn = call.partial(text);
      if (!turn) return { turn: null, call: viewFor(caller, prev) };
      const rec = await save(call, prev, caller, turn);
      return { turn: turnFor(caller, turn), call: viewFor(caller, rec) };
    },
  },
  {
    // The failure switch: break hospital systems mid-call to show graceful recovery.
    method: "POST", path: "/reception/calls/:id/failures", roles: [...DESK],
    async handler({ caller, params, body }) {
      const prev = await load(params.id);
      const tools = cleanTools(body.tools);
      const rec = { ...prev, hospital: { ...prev.hospital, failing: tools }, updatedAt: nowIso() };
      await putItem("ReceptionCalls", rec as any);
      await audit({ actor: caller.sub, actorRole: caller.role, action: "reception.failure_switch", entity: `call#${prev.id}`, before: prev.hospital.failing, after: tools });
      return view(rec);
    },
  },
  {
    // Amazon Polly reads a receptionist reply aloud. Null audio means no AWS voice for the language: the browser speaks.
    method: "POST", path: "/reception/speak", roles: [...CALLERS],
    async handler({ body }) {
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text || text.length > MAX_TEXT) throw badRequest(`Text must be 1–${MAX_TEXT} characters`);
      const lang: CallLang = body.lang === "hi" || body.lang === "kn" ? body.lang : "en";
      const out = await synthesize(text, lang);
      return { audio: out?.audio ?? null, voice: out?.voice ?? null, format: "mp3" };
    },
  },
  {
    // A presigned Amazon Transcribe streaming URL: the browser streams the microphone straight to AWS for 5 minutes' connect window.
    method: "POST", path: "/reception/stt-url", roles: [...CALLERS],
    async handler({ body }) {
      const lang: CallLang = body.lang === "hi" || body.lang === "kn" ? body.lang : "en";
      // Sarvam (when its key is set) is preferred: the browser then sends each spoken sentence to /reception/hear.
      const sarvam = await sarvamConfigured();
      return { url: sarvam ? null : await transcribeUrl(lang), sarvam, sampleRate: 16000 };
    },
  },
  {
    // One spoken sentence (16 kHz mono WAV, base64, at most 30 s) to text with Sarvam Saaras. The key stays server-side.
    method: "POST", path: "/reception/hear", roles: [...CALLERS],
    async handler({ body }) {
      const b64 = typeof body.audio === "string" ? body.audio : "";
      if (!b64 || b64.length > 1_400_000) throw badRequest("Send one sentence of audio, at most 30 seconds");
      const out = await sarvamHear(Buffer.from(b64, "base64"));
      if (!out) throw new HttpError(503, "Speech recognition is unavailable");
      return out;
    },
  },
  {
    method: "GET", path: "/reception/handoffs", roles: [...DESK],
    async handler({ query: q }) {
      const status = q.status === "acknowledged" ? "acknowledged" : "open";
      const rows = await query<HandoffCard>("ReceptionHandoffs", { index: "byStatus", pk: "status", pkValue: status, forward: false, limit: 50 });
      const rank = { emergency: 0, urgent: 1, routine: 2 } as const;
      return rows.sort((a, b) => rank[a.urgency] - rank[b.urgency] || b.createdAt.localeCompare(a.createdAt));
    },
  },
  {
    method: "POST", path: "/reception/handoffs/:id/ack", roles: [...DESK],
    async handler({ caller, params }) {
      const card = await getItem<HandoffCard>("ReceptionHandoffs", { id: params.id });
      if (!card) throw notFound("Handoff card not found");
      if (card.status === "acknowledged") return card;
      const patch = { status: "acknowledged" as const, acknowledgedBy: caller.name, acknowledgedAt: nowIso() };
      await updateItem("ReceptionHandoffs", { id: card.id }, patch);
      await audit({ actor: caller.sub, actorRole: caller.role, action: "reception.handoff.ack", entity: `call#${card.callId}`, after: { id: card.id } });
      return { ...card, ...patch };
    },
  },
  {
    method: "GET", path: "/reception/bench/scenarios", roles: [...DESK],
    async handler() { return SCENARIOS.map(({ id, title, category, lang, turns, failTools, expect, note }) => ({ id, title, category, lang, turns, failTools, expect, note })); },
  },
  {
    // "Run all": every scenario through the real pipeline, scored, stored for the scoreboard and the report.
    method: "POST", path: "/reception/bench/run", roles: [...DESK], status: 201,
    async handler({ caller }) {
      const run = runBench({ ruleCount: defaultScanner.ruleCount });
      await putItem("BenchRuns", { ...run, kind: "run", by: caller.name } as any);
      await audit({ actor: caller.sub, actorRole: caller.role, action: "reception.bench.run", entity: `bench#${run.id}`, after: { passed: run.summary.passed, total: run.summary.total, recall: run.summary.escalation.recall } });
      return run;
    },
  },
  {
    method: "GET", path: "/reception/bench/latest", roles: [...DESK],
    async handler() {
      const [latest] = await query<BenchRun>("BenchRuns", { index: "byKind", pk: "kind", pkValue: "run", forward: false, limit: 1 });
      return { run: latest ?? null }; // wrapped: the API turns a bare null into {ok: true}
    },
  },
];
