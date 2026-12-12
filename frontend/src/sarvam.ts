/**
 * Sarvam speech recognition for the call, without the Sarvam key ever reaching the browser: the microphone is split
 * into sentences by a simple loudness detector, and each sentence goes to the API (/reception/hear) as a WAV clip,
 * where the Lambda calls Sarvam Saaras with the key from SSM.
 */
import { Mic, toBase64, toWav } from "./mic";

export interface SarvamHandlers {
  /** The caller started talking (for interrupting the receptionist). */
  onSpeechStart?: () => void;
  /** A finished sentence, transcribed. */
  onText: (text: string) => void;
  onError: (message: string) => void;
}

const PREROLL = 3;            // keep 300 ms before speech starts, so the first syllable isn't cut
const START_FRAMES = 2;       // 200 ms above the threshold starts a sentence
const END_SILENCE = 8;        // 800 ms of quiet ends it
const MIN_VOICED = 3;         // ignore clicks and coughs shorter than 300 ms
const MAX_FRAMES = 250;       // 25 s per clip (Sarvam takes up to 30 s)

export class SarvamListener {
  private mic: Mic;
  private floor = 0.005;
  private ring: Int16Array[] = [];
  private seg: Int16Array[] | null = null;
  private loud = 0; private quiet = 0; private voiced = 0;
  private queue: Promise<void> = Promise.resolve();
  private failures = 0;
  private live = false;

  constructor(private hear: (wavBase64: string) => Promise<string | null>, private h: SarvamHandlers) {
    this.mic = new Mic((f) => this.frame(f));
  }

  async start() { this.live = true; await this.mic.start(); }
  stop() { this.live = false; this.mic.stop(); this.seg = null; this.ring = []; }

  private frame(f: Int16Array) {
    let sum = 0; for (let i = 0; i < f.length; i++) sum += (f[i] / 32768) ** 2;
    const rms = Math.sqrt(sum / f.length);
    const on = Math.max(0.012, this.floor * 3);

    if (!this.seg) {
      this.ring.push(f); if (this.ring.length > PREROLL) this.ring.shift();
      if (rms > on) this.loud++; else { this.loud = 0; this.floor = this.floor * 0.95 + rms * 0.05; }
      if (this.loud >= START_FRAMES) {
        this.seg = [...this.ring]; this.voiced = this.loud; this.quiet = 0; this.loud = 0;
        this.h.onSpeechStart?.();
      }
      return;
    }
    this.seg.push(f);
    if (rms > on * 0.6) { this.quiet = 0; this.voiced++; } else this.quiet++;
    if (this.quiet >= END_SILENCE || this.seg.length >= MAX_FRAMES) this.finish();
  }

  private finish() {
    const seg = this.seg!; this.seg = null; this.ring = [];
    if (this.voiced < MIN_VOICED) return;
    const pcm = new Int16Array(seg.reduce((n, f) => n + f.length, 0));
    let o = 0; for (const f of seg) { pcm.set(f, o); o += f.length; }
    const b64 = toBase64(toWav(pcm, this.mic.rate));
    // Sentences are transcribed and delivered in order, even when the caller keeps talking.
    this.queue = this.queue.then(async () => {
      if (!this.live) return;
      try {
        const text = await this.hear(b64);
        this.failures = 0;
        if (text && this.live) this.h.onText(text);
      } catch (e) {
        if (++this.failures >= 2 && this.live) this.h.onError(`Sarvam speech recognition failed (${(e as Error).message})`);
      }
    });
  }
}

