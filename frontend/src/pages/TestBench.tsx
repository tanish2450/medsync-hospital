import { Fragment, useEffect, useState } from "react";
import { get, post } from "../api";
import { ErrorBox, fmtDateTime } from "../components";
import { Icon } from "../brand";
import { PageBanner, DoctorReviews } from "../illustrations";
import "../reception.css";

interface Result {
  id: string; title: string; category: string; lang: string; passed: boolean; failures: string[]; expectedEscalation: boolean; escalated: boolean;
  escalationSource?: string; redFlag?: string; trigger?: string; detectedAtWord?: number; utteranceWords?: number; finalState: string; language: string;
  tools: { tool: string; ok: boolean }[]; turnLatenciesMs: number[]; transcript: { role: string; text: string }[]; note?: string;
}
interface Run {
  id: string; startedAt: string; durationMs: number; by?: string;
  summary: {
    total: number; passed: number; passRate: number;
    escalation: { tp: number; fp: number; fn: number; tn: number; precision: number; recall: number };
    latencyMs: { p50: number; p95: number; turns: number };
    detection: { medianWords: number; p95Words: number; midSentence: number; ruleHits: number };
    byCategory: { category: string; total: number; passed: number }[]; byLanguage: { lang: string; total: number; passed: number }[];
    missedRedFlags: string[]; falseAlarms: string[]; ruleCount?: number;
  };
  results: Result[];
}

const pct = (n: number) => `${(n * 100).toFixed(n === 1 ? 0 : 1)}%`;
const LANG: Record<string, string> = { en: "English", hi: "Hindi", kn: "Kannada", mixed: "Mixed" };
const nice = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export function TestBench() {
  const [run, setRun] = useState<Run | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [filter, setFilter] = useState<"all" | "failed" | "escalations">("all");
  const [open, setOpen] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(0);

  useEffect(() => { get<{ run: Run | null }>("/reception/bench/latest").then(({ run: r }) => { if (r) { setRun(r); setRevealed(r.results.length); } }).catch(setErr); }, []);

  const runAll = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await post<Run>("/reception/bench/run");
      setRun(r); setRevealed(0);
      // Tick the rows in one by one so the audience can watch the run land.
      for (let i = 1; i <= r.results.length; i++) { await new Promise((res) => setTimeout(res, 28)); setRevealed(i); }
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  const s = run?.summary;
  const rows = (run?.results ?? []).slice(0, revealed).filter((r) => filter === "all" || (filter === "failed" ? !r.passed : r.expectedEscalation || r.escalated));
  const done = run && revealed >= run.results.length;

  return (
    <div>
      <PageBanner title="Test bench" sub="Scripted callers (routine, confused, angry, red flags, tool failures, Hindi and Kannada) run through the real receptionist pipeline at the press of a button."
        art={<DoctorReviews />}
        action={<button className="primary" onClick={runAll} disabled={busy}><Icon n="play" />{busy ? "Running…" : `Run all${run ? ` ${run.summary.total}` : ""} scenarios`}</button>} />
      <ErrorBox e={err} />
      {!run && !busy && <div className="card empty">No runs yet. Press “Run all scenarios”.</div>}
      {s && <>
        <div className="kpis bench">
          <div className={`kpi ${s.passRate >= 0.95 ? "k-mint" : "k-sun"}`}><span className="lbl">Scenarios passed</span><span className="n">{done ? pct(s.passRate) : "…"}</span><small>{done ? `${s.passed} of ${s.total}` : `${revealed} of ${s.total}`}</small></div>
          <div className={`kpi ${s.escalation.recall === 1 ? "k-mint" : "k-coral"}`}><span className="lbl">Red flags caught (recall)</span><span className="n">{done ? pct(s.escalation.recall) : "…"}</span><small>{s.escalation.tp} of {s.escalation.tp + s.escalation.fn}{s.missedRedFlags.length ? `, missed ${s.missedRedFlags.join(", ")}` : ", none missed"}</small></div>
          <div className="kpi k-lilac"><span className="lbl">Escalation precision</span><span className="n">{done ? pct(s.escalation.precision) : "…"}</span><small>{s.escalation.fp} false alarm{s.escalation.fp === 1 ? "" : "s"}{s.falseAlarms.length ? ` (${s.falseAlarms.join(", ")})` : ""}</small></div>
          <div className="kpi k-sky"><span className="lbl">Turn latency p50 / p95</span><span className="n">{s.latencyMs.p50.toFixed(1)} / {s.latencyMs.p95.toFixed(1)}<small> ms</small></span><small>{s.latencyMs.turns} turns, text mode (no audio)</small></div>
          <div className="kpi k-coral"><span className="lbl">Caught mid-sentence</span><span className="n">{s.detection.midSentence}<small> / {s.detection.ruleHits}</small></span><small>median at word {s.detection.medianWords}, p95 word {s.detection.p95Words}</small></div>
        </div>
        <div className="grid">
          <div className="card"><h2>By category</h2>{s.byCategory.map((c) => <Bar key={c.category} label={nice(c.category)} passed={c.passed} total={c.total} />)}</div>
          <div className="card"><h2>By caller language</h2>{s.byLanguage.map((l) => <Bar key={l.lang} label={LANG[l.lang] ?? l.lang} passed={l.passed} total={l.total} />)}
            <p className="muted gap">Run {run.id} · {fmtDateTime(run.startedAt)}{run.by ? ` by ${run.by}` : ""} · {run.durationMs} ms for the whole suite{s.ruleCount ? ` · ${s.ruleCount} red-flag patterns` : ""}</p></div>
        </div>
        <div className="card">
          <div className="row"><h2 className="grow">Scenarios</h2>
            <div className="seg" role="group" aria-label="Filter">{(["all", "failed", "escalations"] as const).map((f) => <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>{nice(f)}</button>)}</div></div>
          <table className="bench-table"><thead><tr><th>ID</th><th>Scenario</th><th>Language</th><th>Escalation</th><th>Final state</th><th>Result</th></tr></thead><tbody>
            {rows.map((r) => <Fragment key={r.id}>
              <tr className={`${r.passed ? "" : "failrow"} clickable`} onClick={() => setOpen(open === r.id ? null : r.id)}>
                <td><code>{r.id}</code></td><td>{r.title}<div className="muted small">{nice(r.category)}</div></td><td>{LANG[r.lang] ?? r.lang}</td>
                <td>{r.escalated ? <span className="esc">{r.escalationSource === "agent" ? "agent" : r.redFlag?.replace(/_/g, " ")}{r.detectedAtWord ? ` · word ${r.detectedAtWord}` : ""}</span> : <span className="muted">none</span>}</td>
                <td className="muted">{r.finalState}</td><td>{r.passed ? <span className="pass">Pass</span> : <span className="fail">Fail</span>}</td></tr>
              {open === r.id && <tr className="detail"><td colSpan={6}>
                {r.failures.length > 0 && <div className="error">{r.failures.join(". ")}.</div>}
                {r.note && <div className="warn">{r.note}</div>}
                <div className="mini-transcript">{r.transcript.map((t, i) => <p key={i} className={t.role}><b>{t.role === "caller" ? "Caller" : "Receptionist"}</b>{t.text}</p>)}</div>
                {r.tools.length > 0 && <p className="muted small">Tools: {r.tools.map((t, i) => <code key={i} className={t.ok ? "" : "bad"}>{t.tool}{t.ok ? "" : " ✕"}</code>)}</p>}
              </td></tr>}
            </Fragment>)}
          </tbody></table>
        </div>
      </>}
    </div>
  );
}

function Bar({ label, passed, total }: { label: string; passed: number; total: number }) {
  const ok = passed === total;
  return <div className="bbar"><span>{label}</span><div className="track"><div className={ok ? "fill" : "fill part"} style={{ width: `${(passed / total) * 100}%` }} /></div><b>{passed}/{total}</b></div>;
}
