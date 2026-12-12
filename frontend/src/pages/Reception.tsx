import { useEffect, useRef, useState } from "react";
import { get, post } from "../api";
import { Badge, ErrorBox, fmtTime, useLoad } from "../components";
import { Icon } from "../brand";
import { PageBanner, NursePhone } from "../illustrations";
import { alarm } from "../voice";
import "../reception.css";

interface Line { role: "caller" | "agent"; text: string; at: string; lang: string; interrupted?: boolean }
interface Card {
  id: string; callId: string; createdAt: string; kind: string; urgency: "emergency" | "urgent" | "routine"; category?: string; ruleId?: string; trigger?: string;
  callerPhone?: string; patientName?: string; patientId?: string; relation?: string; newPatient?: boolean; language: string; stateBefore: string;
  collected: string[]; transcriptTail: { role: string; text: string }[]; status: string; acknowledgedBy?: string;
}
interface CallView {
  id: string; startedAt: string; state: string; lang: string; channel: string; escalated: boolean; patientName?: string; failing: string[];
  transcript: Line[]; handoffs: Card[]; completed: string[]; relation?: string; callerPhone?: string;
  escalation?: { source: string; hit?: { category: string; matched: string; ruleId: string }; detectedAtWord?: number; utteranceWords?: number; spokenMsToDetect?: number };
  stages: { key: string; label: string; states: string[] }[];
}

const SYSTEMS: { label: string; tools: string[] }[] = [
  { label: "Scheduling", tools: ["searchSlots", "bookAppointment", "listAppointments", "rescheduleAppointment"] },
  { label: "Patient records", tools: ["findPatient", "registerPatient"] },
  { label: "OPD queue", tools: ["queueStatus"] },
  { label: "Lab reports", tools: ["labReportStatus"] },
];
const KIND: Record<string, string> = {
  red_flag: "Red flag", agent_escalation: "Agent escalation", caller_request: "Caller asked for staff", tool_failure: "System down: call back",
  identity_failure: "Couldn't identify caller", no_slots: "No slots: call back",
};

export function ReceptionDesk() {
  const [selected, setSelected] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const cards = useLoad(() => get<Card[]>("/reception/handoffs"), [], 4000);
  const calls = useLoad(() => get<any[]>("/reception/calls"), [], 5000);
  const call = useLoad(() => (selected ? get<CallView>(`/reception/calls/${selected}`) : Promise.resolve(null)), [selected], 2500);
  const c = call.data;

  // Follow the newest call automatically until the nurse picks one.
  useEffect(() => { if (!selected && calls.data?.length) setSelected(calls.data[0].id); }, [calls.data, selected]);
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!cards.data) return;
    if (seen.current) {
      const fresh = cards.data.find((x) => x.urgency !== "routine" && !seen.current!.has(x.id));
      if (fresh) { alarm(); setSelected(fresh.callId); }
    }
    seen.current = new Set(cards.data.map((x) => x.id));
  }, [cards.data]);
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); }, [c?.transcript.length]);

  const toggleSystem = async (tools: string[]) => {
    if (!c) return;
    const on = tools.every((t) => c.failing.includes(t));
    const failing = on ? c.failing.filter((t) => !tools.includes(t)) : [...new Set([...c.failing, ...tools])];
    try { await post(`/reception/calls/${c.id}/failures`, { tools: failing }); call.reload(); } catch (e) { setErr(e); }
  };
  const ack = async (id: string) => { try { await post(`/reception/handoffs/${id}/ack`); cards.reload(); } catch (e) { setErr(e); } };

  const stageIndex = c ? c.stages.findIndex((s) => s.states.includes(c.state)) : -1;

  return (
    <div>
      <PageBanner title="Reception calls" sub="Patients call the hospital from their app and the AI receptionist answers. Red-flag rules check every word, stop the AI, and hand the call to you here with a summary."
        art={<NursePhone />} />
      <ErrorBox e={err} />
      <div className="desk">
        <section className="card callpanel" aria-label="Selected call">
          {!c ? (
            <div className="convo-empty"><span className="ic"><Icon n="phone" /></span><b>No call selected</b>
              <span>When a patient taps "Call the hospital" in their app, the call shows up here live. Pick one from today's calls below.</span></div>
          ) : (<>
            <div className="callhead">
              <div className="grow"><b>{c.patientName ?? (c.callerPhone ? `Caller ${c.callerPhone}` : "Unknown caller")}</b>
                <span className="muted"> · {c.channel === "voice" ? "voice" : "text"} call · started {fmtTime(c.startedAt)}{c.relation ? ` · caller is the patient's ${c.relation}` : ""}</span></div>
              <span className="micpill listening" title="Refreshes every few seconds"><span className="dot" />Live</span>
            </div>

            {c.escalated ? (
              <div className="escbar" role="alert"><span className="sosdot" />
                <div><b>Escalated to staff{c.escalation?.hit ? `: ${c.escalation.hit.category.replace(/_/g, " ")}` : " by the AI agent"}</b>
                  {c.escalation?.hit && <span> · heard “{c.escalation.hit.matched}”{c.escalation.detectedAtWord ? ` at word ${c.escalation.detectedAtWord}${c.escalation.utteranceWords && c.escalation.detectedAtWord < c.escalation.utteranceWords ? ` of ${c.escalation.utteranceWords}, before the caller finished` : ""}` : ""}. The AI is off this call.</span>}</div></div>
            ) : (
              <ol className="stages" aria-label="Patient journey">
                {c.stages.map((s, i) => <li key={s.key} className={i < stageIndex ? "done" : i === stageIndex ? "on" : ""}>{s.label}</li>)}
                {["handoff", "callback"].includes(c.state) && <li className="on alt">{c.state === "handoff" ? "With staff" : "Callback promised"}</li>}
              </ol>
            )}

            <div className="msgs" ref={scroller}>
              {c.transcript.map((l, i) => (
                <div key={i} className={`bubble ${l.role === "caller" ? "mine" : ""} ${l.interrupted ? "cut" : ""}`} lang={l.lang}>
                  <span className="who">{l.role === "caller" ? "Caller" : "Receptionist"}</span>{l.text}
                  {l.interrupted && <span className="cuttag">cut off by red-flag rules</span>}
                  <small>{fmtTime(l.at)}</small></div>))}
            </div>

            <div className="failswitch"><b>Failure switch</b><span className="muted">Break a hospital system on this call to show graceful recovery: the receptionist promises a callback and files a card.</span>
              <div className="row">{SYSTEMS.map((s) => { const on = s.tools.every((t) => c.failing.includes(t)); return (
                <label key={s.label} className={`switch ${on ? "on" : ""}`}><input type="checkbox" checked={on} onChange={() => toggleSystem(s.tools)} />{s.label}{on ? " down" : ""}</label>); })}</div></div>
          </>)}
        </section>

        <aside className="handoffs" aria-label="Staff handoff cards">
          <h2>Handoff cards {cards.data?.length ? <span className="count">{cards.data.length}</span> : null}</h2>
          {cards.data && !cards.data.length && <div className="empty">No calls waiting for staff.</div>}
          {cards.data?.map((h) => (
            <article key={h.id} className={`hcard ${h.urgency}`}>
              <header><Badge v={h.urgency === "emergency" ? "Emergency" : h.urgency === "urgent" ? "Urgent" : "Routine"} /><b>{KIND[h.kind] ?? h.kind}</b><small>{fmtTime(h.createdAt)}</small></header>
              {h.trigger && <blockquote>“{h.trigger}”</blockquote>}
              <dl>
                <dt>Patient</dt><dd>{h.patientName ? `${h.patientName}${h.newPatient ? " (new)" : ""}` : "Not identified yet"}</dd>
                {h.callerPhone && <><dt>Phone</dt><dd><a href={`tel:${h.callerPhone}`}>{h.callerPhone}</a></dd></>}
                {h.relation && <><dt>Caller</dt><dd>Patient's {h.relation}</dd></>}
                {h.category && <><dt>Rule</dt><dd>{h.category.replace(/_/g, " ")} <code>{h.ruleId}</code></dd></>}
                <dt>Language</dt><dd>{({ en: "English", hi: "Hindi", kn: "Kannada" } as Record<string, string>)[h.language] ?? h.language}</dd>
              </dl>
              {h.collected.length > 0 && <ul className="collected">{h.collected.map((x) => <li key={x}>{x}</li>)}</ul>}
              <details><summary>Last lines of the call</summary>{h.transcriptTail.map((t, i) => <p key={i}><b>{t.role === "caller" ? "Caller" : "AI"}:</b> {t.text}</p>)}</details>
              <div className="row" style={{ gap: 6 }}>
                <button className={h.urgency === "routine" ? "sm" : "sm primary"} onClick={() => ack(h.id)}>{h.urgency === "routine" ? "Mark handled" : "I'm taking this call"}</button>
                <button className="sm" onClick={() => setSelected(h.callId)}>Open call</button>
              </div>
            </article>
          ))}
        </aside>
      </div>

      <div className="card"><h2>Today's calls</h2>
        {calls.data?.length ? <table><thead><tr><th>Started</th><th>Caller</th><th>Channel</th><th>State</th><th>Last line</th></tr></thead><tbody>
          {calls.data.map((x) => <tr key={x.id} className={`clickable ${x.id === selected ? "picked" : ""}`} onClick={() => setSelected(x.id)}><td>{fmtTime(x.startedAt)}</td><td>{x.patientName ?? "Unknown"}</td><td>{x.channel}</td>
            <td>{x.escalated ? <Badge v="Emergency" /> : <span className="muted">{x.state}</span>}</td><td className="muted ellip">{x.lastText}</td></tr>)}</tbody></table>
          : <span className="muted">No calls yet today. Sign in as a patient and use "Call the hospital" to place one.</span>}
      </div>
    </div>
  );
}
