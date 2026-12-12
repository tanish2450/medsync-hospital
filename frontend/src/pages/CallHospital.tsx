import { useEffect, useRef, useState } from "react";
import { post } from "../api";
import { ErrorBox, fmtTime } from "../components";
import { Icon } from "../brand";
import { PageBanner, NursePhone } from "../illustrations";
import { VoiceLoop, voiceSupported, type Engine, type RecLang, type VoiceStatus } from "../voice";
import "../reception.css";

interface Line { role: "caller" | "agent"; text: string; at: string; lang: string; interrupted?: boolean }
interface CallView { id: string; startedAt: string; state: string; lang: string; channel: string; escalated: boolean; patientName?: string; transcript: Line[]; completed: string[]; stages: { key: string; label: string; states: string[] }[] }
interface Turn { reply: string; state: string; lang: string; script: string; escalated: boolean }

const LANGS: [RecLang, string][] = [["en-IN", "English"], ["hi-IN", "हिन्दी Hindi"], ["kn-IN", "ಕನ್ನಡ Kannada"]];
const STATUS: Record<VoiceStatus, string> = {
  idle: "Mic off", connecting: "Connecting…", listening: "Listening", thinking: "Thinking", speaking: "Speaking",
  unsupported: "No speech recognition", error: "Mic problem",
};
const TRY = ["Book a skin appointment for tomorrow", "Change my appointment", "Is my blood report ready?", "What's my token number?", "Where can I park?"];

const sttUrl = (lang: RecLang) => post<{ url: string | null; sarvam: boolean }>("/reception/stt-url", { lang: lang.slice(0, 2) });
const hear = async (audio: string) => (await post<{ text: string }>("/reception/hear", { audio })).text;
const tts = (text: string, lang: string) => post<{ audio: string | null; voice: string | null }>("/reception/speak", { text, lang });

/** The patient calls the hospital: an AI receptionist answers by voice (Amazon Transcribe + Polly) or text. */
export function CallHospital() {
  const [call, setCall] = useState<CallView | null>(null);
  const [voice, setVoice] = useState(false);
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [note, setNote] = useState("");
  const [engine, setEngine] = useState<{ listen: Engine; speak: Engine | null; voice?: string } | null>(null);
  const [partial, setPartial] = useState("");
  const [lang, setLang] = useState<RecLang>("en-IN");
  const [text, setText] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const loop = useRef<VoiceLoop | null>(null);
  const callRef = useRef<CallView | null>(null);
  callRef.current = call;
  const scroller = useRef<HTMLDivElement>(null);
  const live = !!call && call.state !== "ended";

  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); }, [call?.transcript.length, partial]);
  useEffect(() => () => loop.current?.stop(), []);
  useEffect(() => {
    if (!call || !live) return;
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - new Date(call.startedAt).getTime()) / 1000)), 1000);
    return () => clearInterval(t);
  }, [call?.id, live]);
  // The receptionist said goodbye: hang up the mic.
  useEffect(() => { if (call?.state === "ended" && loop.current) { loop.current.stop(); loop.current = null; setVoice(false); } }, [call?.state]);

  const applyTurn = async (res: { turn: Turn | null; call: CallView }) => {
    setCall(res.call); setPartial("");
    if (res.turn && loop.current) await loop.current.speak(res.turn.reply, res.turn.lang, res.turn.script);
  };
  const sendTurn = async (t: string, partials?: string[]) => {
    const id = callRef.current?.id; if (!id || !t.trim()) return;
    setErr(null);
    try { await applyTurn(await post(`/reception/calls/${id}/turns`, { text: t, partials })); } catch (e) { setErr(e); }
  };

  const start = async (withVoice: boolean) => {
    setErr(null); setNote(""); setEngine(null); setElapsed(0); loop.current?.stop(); loop.current = null; setBusy(true);
    try {
      const res = await post<{ call: CallView; greeting: string }>("/reception/calls", { channel: withVoice ? "voice" : "text" });
      setCall(res.call); setVoice(withVoice);
      if (withVoice) {
        const l = new VoiceLoop({
          onPartial: setPartial,
          onFinal: (t, partials) => sendTurn(t, partials),
          onRedFlag: async (t) => {
            const id = callRef.current?.id; if (!id) return;
            try {
              const r = await post<{ turn: Turn | null; call: CallView }>(`/reception/calls/${id}/partial`, { text: t });
              if (r.turn) await applyTurn(r); else await sendTurn(t);
            } catch (e) { setErr(e); }
          },
          onStatus: (s, d) => { setStatus(s); setNote(d ?? ""); },
          onEngine: setEngine,
        }, lang, { sttUrl, hear, tts });
        loop.current = l;
        await l.start();
        await l.speak(res.greeting, "en", "latin");
      }
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const end = () => { loop.current?.stop(); loop.current = null; setVoice(false); setStatus("idle"); setPartial(""); setCall(null); };
  const changeLang = (l: RecLang) => { setLang(l); void loop.current?.setLang(l); };

  const stageIndex = call ? call.stages.findIndex((s) => s.states.includes(call.state)) : -1;
  const mmss = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;
  const langPicker = (
    <select aria-label="Language you'll speak" value={lang} onChange={(e) => changeLang(e.target.value as RecLang)}>
      {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );

  return (
    <div>
      <PageBanner title="Call the hospital" sub="Talk to our AI receptionist to book or change an appointment, check your token or a report, or ask about the hospital. If you mention an emergency, a nurse joins straight away."
        art={<NursePhone />} />
      <ErrorBox e={err} />

      {!call ? (
        <section className="card dialer">
          <span className="dial-ic"><Icon n="phone" /></span>
          <h2>MedSync front desk</h2>
          <p className="muted">Open 24 hours. Speak in English, Hindi or Kannada. Use headphones if you can, so the receptionist doesn't hear itself.</p>
          <label className="dial-lang">I'll speak {langPicker}</label>
          <div className="row" style={{ gap: 10, justifyContent: "center" }}>
            {voiceSupported() && <button className="primary call-btn" disabled={busy} onClick={() => start(true)}><Icon n="phone" />{busy ? "Calling…" : "Call now"}</button>}
            <button disabled={busy} onClick={() => start(false)}><Icon n="chat" />Type instead</button>
          </div>
          <p className="muted small">In a medical emergency, don't wait: call <a href="tel:108"><b>108</b></a> for an ambulance.</p>
        </section>
      ) : (
        <section className="card callpanel patientcall" aria-label="Your call">
          <div className="callhead">
            <span className="dial-ic sm"><Icon n="phone" /></span>
            <div className="grow"><b>MedSync front desk</b>
              <span className="muted"> · {voice ? "voice call" : "text chat"}{live ? ` · ${mmss}` : " · ended"}</span></div>
            {voice && <span className={`micpill ${status}`} title={note}><span className="dot" />{STATUS[status]}</span>}
            {voice && langPicker}
            <button className={live ? "sm danger" : "sm"} onClick={end}>{live ? "Hang up" : "Close"}</button>
          </div>
          {voice && engine && <div className="engine muted">
            Listening: {({ sarvam: "Sarvam Saaras", aws: "Amazon Transcribe", browser: "browser speech recognition", cloud: "cloud" } as const)[engine.listen]}
            {engine.speak && <> · Voice: {engine.speak === "cloud" ? (engine.voice?.startsWith("Sarvam") ? engine.voice : `Amazon Polly ${engine.voice?.split(" ")[0] ?? ""}`) : "browser voice"}</>}
          </div>}
          {note && <div className="warn" style={{ margin: "8px 18px 0" }}>{note}</div>}

          {call.escalated ? (
            <div className="escbar patient" role="alert"><span className="sosdot" />
              <div><b>A nurse is joining your call now.</b> Stay on the line. If things get worse, call <a href="tel:108">108</a> for an ambulance.</div>
              <a className="callnow" href="tel:108">Call 108</a>
            </div>
          ) : (
            <ol className="stages" aria-label="Call progress">
              {call.stages.map((s, i) => <li key={s.key} className={i < stageIndex ? "done" : i === stageIndex ? "on" : ""}>{s.label}</li>)}
              {["handoff", "callback"].includes(call.state) && <li className="on alt">{call.state === "handoff" ? "Passing you to staff" : "We'll call you back"}</li>}
            </ol>
          )}

          <div className="msgs" ref={scroller}>
            {call.transcript.map((l, i) => (
              <div key={i} className={`bubble ${l.role === "caller" ? "mine" : ""}`} lang={l.lang}>
                <span className="who">{l.role === "caller" ? "You" : "Receptionist"}</span>{l.text}<small>{fmtTime(l.at)}</small></div>))}
            {partial && <div className="bubble mine live"><span className="who">You (speaking)</span>{partial}</div>}
          </div>

          {live && <>
            {call.transcript.length <= 2 && <div className="samples" aria-label="Things you can ask">{TRY.map((s) => <button key={s} className="chip" onClick={() => sendTurn(s)}>{s}</button>)}</div>}
            <form className="composer" onSubmit={(e) => { e.preventDefault(); const t = text; setText(""); void sendTurn(t); }}>
              <input aria-label="Type a message" placeholder={voice ? "Speak, or type here…" : "Type your message…"} value={text} onChange={(e) => setText(e.target.value)} />
              <button className="primary" disabled={!text.trim()}>Send</button>
            </form>
          </>}
        </section>
      )}
    </div>
  );
}
