/**
 * Voice loop for the receptionist call.
 *
 * - Listening: Sarvam Saaras (Indian English, Hindi, Kannada) when the API has a Sarvam key: each spoken sentence is
 *   sent to the API, which transcribes it server-side. The browser's own recognition runs alongside only for instant
 *   partials (red flags, interruptions). Without Sarvam: Amazon Transcribe streaming, then the browser alone.
 * - Speaking: the API's voice (Sarvam Bulbul, else Amazon Polly), falling back to the browser's voices.
 * - Fast lane: the same red-flag rules file the server uses runs on every partial transcript right here; a hit cuts
 *   the receptionist off at once and sends that partial to the server, which re-checks it and escalates.
 * - Barge-in: when the caller talks over the receptionist, it stops speaking.
 */
import { RedFlagScanner, type RedFlagHit } from "../../backend/src/reception/redflags";
import { TranscribeStream } from "./transcribe";
import { SarvamListener } from "./sarvam";

export type RecLang = "en-IN" | "hi-IN" | "kn-IN";
export type VoiceStatus = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "unsupported" | "error";
export type Engine = "sarvam" | "aws" | "browser" | "cloud";

export interface VoiceHandlers {
  /** The growing transcript of what the caller is saying now. */
  onPartial: (text: string) => void;
  /** The caller finished a sentence: send it with every partial seen. */
  onFinal: (text: string, partials: string[]) => Promise<void>;
  /** The local rules fired on a partial: stop everything and escalate. */
  onRedFlag: (text: string, hit: RedFlagHit) => Promise<void>;
  onStatus: (s: VoiceStatus, detail?: string) => void;
  /** Which speech engines are in use, for the call screen. */
  onEngine?: (e: { listen: Engine; speak: Engine | null; voice?: string }) => void;
  /** The caller talked over the receptionist. */
  onBargeIn?: () => void;
}

export interface VoiceServices {
  /** Which cloud recognizer to use: Sarvam (send sentences to `hear`) or a presigned Amazon Transcribe URL. */
  sttUrl?: (lang: RecLang) => Promise<{ url: string | null; sarvam: boolean }>;
  /** One sentence of 16 kHz WAV (base64) to text, server-side. */
  hear?: (wavBase64: string) => Promise<string | null>;
  /** Base64 MP3 of a reply (Sarvam or Polly), or null if there is no cloud voice for the language. */
  tts?: (text: string, lang: string, script: string) => Promise<{ audio: string | null; voice?: string | null }>;
}

type SR = any;
const SRClass = (): (new () => SR) | null => (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition ?? null;
const awsCapable = () => !!navigator.mediaDevices?.getUserMedia && typeof WebSocket !== "undefined" && typeof AudioWorkletNode !== "undefined";
export const voiceSupported = () => !!SRClass() || awsCapable();

const scanner = new RedFlagScanner();
const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

/** Picks a browser voice for the reply: native-script Hindi or Kannada get that language, everything else Indian English. */
function pickVoice(lang: string, script: string): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  const want = script === "native" ? (lang === "hi" ? "hi" : lang === "kn" ? "kn" : "en") : lang === "kn" ? "kn" : "en";
  return voices.find((v) => v.lang.toLowerCase() === `${want}-in`) ?? voices.find((v) => v.lang.toLowerCase().startsWith(want)) ?? null;
}

export class VoiceLoop {
  private rec: SR | null = null;
  private aws: TranscribeStream | null = null;
  private sarvam: SarvamListener | null = null;
  /** With Sarvam on, the browser recognizer only feeds partials: Sarvam's sentence is the one that counts. */
  private browserPartialsOnly = false;
  private partials: string[] = [];
  private speakingText = "";
  /** The last reply and when its echo window closes: recognition delivers text a second or two after the audio ends. */
  private lastSpoken = { text: "", until: 0 };
  private audio: HTMLAudioElement | null = null;
  private stopAudio: (() => void) | null = null;
  private live = false;
  private escalated = false;
  private queue: Promise<void> = Promise.resolve();
  private listenEngine: Engine = "browser";

  constructor(private h: VoiceHandlers, public lang: RecLang = "en-IN", private svc: VoiceServices = {}) {}

  async start() {
    this.live = true; this.escalated = false;
    await this.listen();
  }

  /** Sarvam first, then Amazon Transcribe, then the browser's recognition alone. */
  private async listen() {
    if (this.svc.sttUrl && awsCapable()) {
      this.h.onStatus("connecting");
      try {
        const { url, sarvam } = await this.svc.sttUrl(this.lang);
        if (sarvam && this.svc.hear && this.live) {
          const s = new SarvamListener(this.svc.hear, {
            onSpeechStart: () => { if (this.speaking && !SRClass()) this.bargeIn(); },
            onText: (t) => void this.onText(t, true),
            onError: (m) => {
              if (this.sarvam !== s || !this.live) return;
              s.stop(); this.sarvam = null; this.browserPartialsOnly = false; this.listenEngine = "browser";
              this.h.onEngine?.({ listen: "browser", speak: null });
              this.h.onStatus("error", `${m}. Switched to the browser's speech recognition.`);
              if (!this.rec) this.listenBrowser();
            },
          });
          await s.start();
          if (!this.live) { s.stop(); return; }
          this.sarvam = s; this.listenEngine = "sarvam";
          // The browser recognizer, if there is one, gives instant partials for the red-flag rules and interruptions.
          this.browserPartialsOnly = true;
          if (SRClass()) this.listenBrowser(true);
          this.h.onEngine?.({ listen: "sarvam", speak: null });
          this.h.onStatus("listening");
          return;
        }
        if (url && this.live) {
          const s = new TranscribeStream(url, {
            onText: (t, final) => void this.onText(t, final),
            onError: (m) => { if (this.aws === s && this.live) { this.aws = null; this.h.onStatus("error", `${m}. Switched to the browser's speech recognition.`); this.listenBrowser(); } },
          });
          await s.start();
          if (!this.live) { s.stop(); return; }
          this.aws = s; this.listenEngine = "aws";
          this.h.onEngine?.({ listen: "aws", speak: null });
          this.h.onStatus("listening");
          return;
        }
      } catch (e) {
        const m = (e as Error).name === "NotAllowedError" ? "Microphone permission was blocked." : null;
        if (m) { this.h.onStatus("error", m); this.live = false; return; }
      }
    }
    this.listenBrowser();
  }

  private listenBrowser(partialsOnly = false) {
    const C = SRClass();
    if (!C) { this.h.onStatus("unsupported", "No speech recognition available here. Use Chrome or Edge, or type below."); return; }
    const rec = new C();
    rec.lang = this.lang; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 1;
    rec.onresult = (e: any) => {
      let interim = ""; let final = "";
      for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) final += r[0].transcript; else interim += r[0].transcript; }
      const current = (final || interim).trim();
      // In partials-only mode even the browser's "final" is just a partial: Sarvam's transcript is the final.
      if (current) void this.onText(current, this.browserPartialsOnly ? false : !!final);
    };
    rec.onerror = (e: any) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      if (this.browserPartialsOnly) return; // Sarvam is doing the real listening
      this.h.onStatus("error", e.error === "not-allowed" ? "Microphone permission was blocked." : `Speech recognition error: ${e.error}`);
      if (e.error === "not-allowed") this.live = false;
    };
    // Chrome ends continuous recognition after silence; keep the line open while the call is live.
    rec.onend = () => { if (this.live && this.rec === rec) { try { rec.start(); } catch { /* already started */ } } };
    this.rec = rec;
    rec.start();
    if (partialsOnly) return;
    this.listenEngine = "browser";
    this.h.onEngine?.({ listen: "browser", speak: null });
    this.h.onStatus("listening");
  }

  private stopListening() {
    this.aws?.stop(); this.aws = null;
    this.sarvam?.stop(); this.sarvam = null; this.browserPartialsOnly = false;
    if (this.rec) { const r = this.rec; this.rec = null; r.onend = null; try { r.abort(); } catch { /* not running */ } }
  }

  async setLang(lang: RecLang) {
    this.lang = lang;
    if (!this.live) return;
    this.stopListening();
    await this.listen();
  }

  stop() {
    this.live = false;
    this.stopListening();
    this.stopAudio?.();
    window.speechSynthesis?.cancel();
    this.h.onStatus("idle");
  }

  /** The mic can hear the speaker: ignore "speech" that is mostly the receptionist's own words, during or just after a reply. */
  private isEcho(text: string) {
    const spoken = this.speakingText || (Date.now() < this.lastSpoken.until ? this.lastSpoken.text : "");
    if (!spoken) return false;
    const said = new Set(words(spoken)); const heard = words(text);
    return heard.length > 0 && heard.filter((w) => said.has(w)).length / heard.length > 0.6;
  }

  /** Speaking, or fetching the audio to speak. */
  private get speaking() { return !!this.speakingText || !!this.stopAudio || !!window.speechSynthesis?.speaking; }

  private bargeIn() { this.stopAudio?.(); window.speechSynthesis?.cancel(); this.speakingText = ""; this.h.onBargeIn?.(); }

  private async onText(current: string, final: boolean) {
    if (!current || this.isEcho(current)) return;

    // Barge-in: the caller is talking, so the receptionist stops.
    if (this.speaking) this.bargeIn();

    if (this.escalated) { if (final) await this.h.onFinal(current, [...this.partials, current]); this.partials = []; return; }
    this.partials.push(current);
    this.h.onPartial(current);

    const hit = scanner.scan(current);
    if (hit) {
      this.escalated = true;
      this.partials = [];
      await this.h.onRedFlag(current, hit);
      return;
    }
    if (final) {
      // Finals are sent in order, one at a time, even if the caller keeps talking.
      const partials = this.partials; this.partials = [];
      this.queue = this.queue.then(async () => { this.h.onStatus("thinking"); await this.h.onFinal(current, partials); }).catch(() => undefined);
    }
  }

  /** Speaks a reply with Amazon Polly, or the browser's voice; resolves when done or interrupted. */
  async speak(text: string, lang: string, script: string): Promise<void> {
    if (!text) return;
    this.stopAudio?.(); window.speechSynthesis?.cancel();
    this.speakingText = text;
    this.h.onStatus("speaking");
    let audio: string | null = null; let voice: string | null | undefined;
    if (this.svc.tts) { try { ({ audio, voice } = await this.svc.tts(text, lang, script)); } catch { audio = null; } }
    if (!this.speakingText) { if (this.live) this.h.onStatus("listening"); return; } // the caller barged in while the audio was being made
    if (audio) { this.h.onEngine?.({ listen: this.listenEngine, speak: "cloud", voice: voice ?? undefined }); await this.playAudio(audio); }
    else { this.h.onEngine?.({ listen: this.listenEngine, speak: "browser" }); await this.speakBrowser(text, lang, script); }
    if (this.speakingText) this.lastSpoken = { text, until: Date.now() + 3500 };
    this.speakingText = "";
    if (this.live) this.h.onStatus("listening");
  }

  private playAudio(b64: string): Promise<void> {
    return new Promise((resolve) => {
      const a = new Audio(`data:audio/mpeg;base64,${b64}`);
      this.audio = a;
      const done = () => { if (this.audio === a) { this.audio = null; this.stopAudio = null; } resolve(); };
      this.stopAudio = () => { a.pause(); done(); };
      a.onended = done; a.onerror = done;
      a.play().catch(done);
    });
  }

  private speakBrowser(text: string, lang: string, script: string): Promise<void> {
    const synth = window.speechSynthesis;
    if (!synth) return Promise.resolve();
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      const v = pickVoice(lang, script);
      if (v) { u.voice = v; u.lang = v.lang; } else u.lang = script === "native" ? (lang === "kn" ? "kn-IN" : "hi-IN") : "en-IN";
      u.rate = 1.02;
      const done = () => { clearTimeout(guard); resolve(); };
      const guard = setTimeout(done, Math.min(30_000, 1500 + text.length * 90));
      u.onend = done; u.onerror = done;
      synth.speak(u);
    });
  }

  /** The call carries on after staff take over (the loop keeps transcribing for the record). */
  get isEscalated() { return this.escalated; }
}

/** Short two-tone alarm for a new red-flag card. Browsers allow it after any click on the page. */
export function alarm(times = 3) {
  try {
    const ctx = new (window.AudioContext ?? (window as any).webkitAudioContext)();
    for (let i = 0; i < times * 2; i++) {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = i % 2 ? 660 : 880; o.type = "sine";
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.22);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + i * 0.22 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.22 + 0.2);
      o.connect(g).connect(ctx.destination); o.start(ctx.currentTime + i * 0.22); o.stop(ctx.currentTime + i * 0.22 + 0.21);
    }
    setTimeout(() => ctx.close(), times * 500);
  } catch { /* audio unavailable */ }
}
