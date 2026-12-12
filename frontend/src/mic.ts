/**
 * Microphone capture for the receptionist call: 16 kHz mono 16-bit PCM in ~100 ms frames, with the browser's echo
 * cancellation on so the receptionist's own voice is mostly removed before anything hears it.
 */

// The worklet copies each 128-sample render quantum of the mic to the main thread.
const TAP = `class Tap extends AudioWorkletProcessor { process(i) { const c = i[0] && i[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; } } registerProcessor("pcm-tap", Tap);`;

export const micCapable = () => !!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== "undefined";

export class Mic {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private pending: number[] = [];

  /** `onFrame` gets about 100 ms of 16 kHz PCM at a time. */
  constructor(private onFrame: (pcm: Int16Array) => void, readonly rate = 16000) {}

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    const ctx = new AudioContext();
    this.ctx = ctx;
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([TAP], { type: "application/javascript" })));
    const src = ctx.createMediaStreamSource(this.stream);
    const tap = new AudioWorkletNode(ctx, "pcm-tap");
    const ratio = ctx.sampleRate / this.rate;
    let rest = new Float32Array(0);
    tap.port.onmessage = (e) => {
      // Downsample by averaging each window of `ratio` input samples into one output sample; leftovers wait for the next chunk.
      const chunk = e.data as Float32Array;
      const input = new Float32Array(rest.length + chunk.length); input.set(rest); input.set(chunk, rest.length);
      let pos = 0;
      while (pos + ratio <= input.length) {
        let sum = 0; let n = 0;
        for (let i = Math.floor(pos); i < Math.floor(pos + ratio); i++) { sum += input[i]; n++; }
        const s = Math.max(-1, Math.min(1, n ? sum / n : 0));
        this.pending.push(s < 0 ? s * 0x8000 : s * 0x7fff);
        pos += ratio;
      }
      rest = input.slice(Math.floor(pos));
      if (this.pending.length >= this.rate / 10) { const f = new Int16Array(this.pending); this.pending = []; this.onFrame(f); }
    };
    src.connect(tap);
    // A muted sink keeps the graph pulling audio without playing the mic back.
    const mute = ctx.createGain(); mute.gain.value = 0; tap.connect(mute).connect(ctx.destination);
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null; this.stream = null; this.pending = [];
  }
}

/** 16-bit mono PCM to a WAV file. */
export function toWav(pcm: Int16Array, rate = 16000): Uint8Array {
  const out = new Uint8Array(44 + pcm.length * 2); const dv = new DataView(out.buffer);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  str(0, "RIFF"); dv.setUint32(4, 36 + pcm.length * 2, true); str(8, "WAVE");
  str(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  str(36, "data"); dv.setUint32(40, pcm.length * 2, true);
  pcm.forEach((v, i) => dv.setInt16(44 + i * 2, v, true));
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
