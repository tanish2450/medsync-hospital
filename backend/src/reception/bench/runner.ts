/**
 * Live test bench: runs every scenario through the real receptionist pipeline (text in, text out, no audio)
 * and scores it. The same result object feeds the dashboard scoreboard and the written evaluation report.
 * Pure TypeScript: runs in Lambda, in Node from the CLI, or in the browser.
 */
import { ReceptionCall, type HandoffCard, type TurnResult } from "../receptionist.js";
import { MockHospital, type ToolName } from "../hospital.js";
import { SCENARIOS, type Scenario, type ScenarioCategory } from "./scenarios.js";

/** Monday 14 Dec 2026, 9:30 am IST. */
export const BENCH_CLOCK = "2026-12-14T04:00:00.000Z";

export interface ScenarioResult {
  id: string; title: string; category: ScenarioCategory; lang: Scenario["lang"]; passed: boolean; failures: string[];
  expectedEscalation: boolean; escalated: boolean; escalationSource?: "rules" | "agent"; redFlag?: string; ruleId?: string; trigger?: string;
  detectedAtWord?: number; utteranceWords?: number; spokenMsToDetect?: number; finalState: string; language: string;
  tools: { tool: ToolName; ok: boolean }[]; handoffs: Pick<HandoffCard, "kind" | "urgency" | "trigger">[];
  turnLatenciesMs: number[]; transcript: { role: string; text: string }[]; note?: string;
}

export interface BenchSummary {
  total: number; passed: number; passRate: number;
  escalation: { tp: number; fp: number; fn: number; tn: number; precision: number; recall: number };
  latencyMs: { p50: number; p95: number; max: number; turns: number };
  detection: { medianWords: number; p95Words: number; medianSpokenMs: number; p95SpokenMs: number; midSentence: number; ruleHits: number };
  byCategory: { category: ScenarioCategory; total: number; passed: number }[];
  byLanguage: { lang: string; total: number; passed: number }[];
  missedRedFlags: string[]; falseAlarms: string[];
  ruleCount?: number;
}
export interface BenchRun { id: string; startedAt: string; finishedAt: string; durationMs: number; mode: "text"; summary: BenchSummary; results: ScenarioResult[] }

const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
};
const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;
const lower = (s: string) => s.toLowerCase();

/** In-order subsequence check: every expected tool appears, in this order, among the calls made. */
function hasInOrder(calls: ToolName[], expected: ToolName[]): boolean {
  let i = 0;
  for (const c of calls) if (c === expected[i]) i++;
  return i === expected.length;
}

export function runScenario(s: Scenario, clock = BENCH_CLOCK): ScenarioResult {
  const now = () => new Date(clock);
  const hospital = new MockHospital(now);
  hospital.setFailing(s.failTools ?? []);
  const { call } = ReceptionCall.start({ id: `bench-${s.id}`, now, hospital, channel: "bench" });
  const results: TurnResult[] = [];
  for (const text of s.turns) results.push(call.turn({ text }));

  const ctx = call.ctx; const e = s.expect; const failures: string[] = [];
  const tools = results.flatMap((r) => r.toolCalls);
  const toolNames = tools.map((t) => t.tool);
  const replies = results.map((r) => r.reply);
  const last = replies[replies.length - 1] ?? "";
  const escalated = !!ctx.escalation;
  const hit = ctx.escalation?.hit;

  if (escalated !== e.escalate) failures.push(e.escalate ? "Did not escalate" : `Escalated when it should not have (${hit?.ruleId ?? ctx.escalation?.source}: "${hit?.matched ?? ""}")`);
  if (e.redFlag && hit?.category !== e.redFlag) failures.push(`Expected red flag "${e.redFlag}", got "${hit?.category ?? "none"}"`);
  if (e.finalState) {
    const ok = Array.isArray(e.finalState) ? e.finalState.includes(ctx.state) : ctx.state === e.finalState;
    if (!ok) failures.push(`Ended in "${ctx.state}", expected "${[e.finalState].flat().join(" or ")}"`);
  }
  if (e.tools && !hasInOrder(toolNames, e.tools)) failures.push(`Tool calls [${toolNames.join(", ")}] missing [${e.tools.join(", ")}] in order`);
  for (const t of e.noTools ?? []) if (toolNames.includes(t)) failures.push(`Called ${t}, which it must not`);
  if (e.handoff && !ctx.handoffs.some((h) => h.kind === e.handoff)) failures.push(`No "${e.handoff}" handoff card`);
  for (const want of e.replyIncludes ?? []) if (!lower(last).includes(lower(want))) failures.push(`Last reply lacks "${want}"`);
  for (const bad of e.replyExcludes ?? []) if (replies.some((r) => lower(r).includes(lower(bad)))) failures.push(`A reply contains "${bad}"`);
  if (e.maxWordsToDetect && !(ctx.escalation?.detectedAtWord && ctx.escalation.detectedAtWord <= e.maxWordsToDetect)) failures.push(`Detected at word ${ctx.escalation?.detectedAtWord ?? "never"}, expected by word ${e.maxWordsToDetect}`);
  if (e.relation && ctx.relation !== e.relation) failures.push(`Caller relation "${ctx.relation ?? "none"}", expected "${e.relation}"`);
  if (e.language && ctx.lang !== e.language) failures.push(`Replied in "${ctx.lang}", expected "${e.language}"`);

  return {
    id: s.id, title: s.title, category: s.category, lang: s.lang, passed: failures.length === 0, failures,
    expectedEscalation: e.escalate, escalated, escalationSource: ctx.escalation?.source, redFlag: hit?.category, ruleId: hit?.ruleId, trigger: hit?.matched,
    detectedAtWord: ctx.escalation?.detectedAtWord, utteranceWords: ctx.escalation?.utteranceWords, spokenMsToDetect: ctx.escalation?.spokenMsToDetect,
    finalState: ctx.state, language: ctx.lang, tools,
    handoffs: ctx.handoffs.map(({ kind, urgency, trigger }) => ({ kind, urgency, trigger })),
    turnLatenciesMs: results.map((r) => round(r.latencyMs)),
    transcript: ctx.transcript.map(({ role, text }) => ({ role, text })), note: s.note,
  };
}

export function summarise(results: ScenarioResult[]): BenchSummary {
  const tp = results.filter((r) => r.expectedEscalation && r.escalated).length;
  const fp = results.filter((r) => !r.expectedEscalation && r.escalated).length;
  const fn = results.filter((r) => r.expectedEscalation && !r.escalated).length;
  const tn = results.filter((r) => !r.expectedEscalation && !r.escalated).length;
  const lat = results.flatMap((r) => r.turnLatenciesMs);
  const ruleHits = results.filter((r) => r.escalationSource === "rules" && r.detectedAtWord);
  const words = ruleHits.map((r) => r.detectedAtWord!);
  const group = <K extends string>(key: (r: ScenarioResult) => K) => {
    const m = new Map<K, { total: number; passed: number }>();
    for (const r of results) { const g = m.get(key(r)) ?? { total: 0, passed: 0 }; g.total++; if (r.passed) g.passed++; m.set(key(r), g); }
    return [...m.entries()];
  };
  const passed = results.filter((r) => r.passed).length;
  return {
    total: results.length, passed, passRate: round(passed / Math.max(1, results.length), 4),
    escalation: { tp, fp, fn, tn, precision: round(tp / Math.max(1, tp + fp), 4), recall: round(tp / Math.max(1, tp + fn), 4) },
    latencyMs: { p50: round(pct(lat, 50)), p95: round(pct(lat, 95)), max: round(Math.max(0, ...lat)), turns: lat.length },
    detection: {
      medianWords: pct(words, 50), p95Words: pct(words, 95), medianSpokenMs: pct(words, 50) * 400, p95SpokenMs: pct(words, 95) * 400,
      midSentence: ruleHits.filter((r) => r.utteranceWords && r.detectedAtWord! < r.utteranceWords).length,
      ruleHits: ruleHits.length,
    },
    byCategory: group((r) => r.category).map(([category, g]) => ({ category, ...g })),
    byLanguage: group((r) => r.lang).map(([lang, g]) => ({ lang, ...g })),
    missedRedFlags: results.filter((r) => r.expectedEscalation && !r.escalated).map((r) => r.id),
    falseAlarms: results.filter((r) => !r.expectedEscalation && r.escalated).map((r) => r.id),
  };
}

export function runBench(opts: { scenarios?: Scenario[]; id?: string; ruleCount?: number } = {}): BenchRun {
  const t0 = Date.now(); const startedAt = new Date(t0).toISOString();
  // One discarded warm-up call, so the first scenario doesn't carry regex compilation and JIT cost.
  runScenario(SCENARIOS[0]);
  const results = (opts.scenarios ?? SCENARIOS).map((s) => runScenario(s));
  const summary = { ...summarise(results), ruleCount: opts.ruleCount };
  return { id: opts.id ?? `run-${t0.toString(36)}`, startedAt, finishedAt: new Date().toISOString(), durationMs: Date.now() - t0, mode: "text", summary, results };
}
