/**
 * Amazon Transcribe streaming in the browser, over the presigned WebSocket URL the API hands out.
 * Microphone audio (16 kHz 16-bit PCM from mic.ts) is sent as AWS event-stream
 * "AudioEvent" messages; "TranscriptEvent" messages come back with partial and final results.
 * No SDK and no AWS keys in the browser: the URL is signed by the API and only lets us open this one stream.
 */

import { Mic } from "./mic";

// ---------- AWS event-stream framing: prelude (lengths + CRC), headers, payload, message CRC ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const enc = new TextEncoder();
const dec = new TextDecoder();

export function encodeMessage(headers: Record<string, string>, payload: Uint8Array): Uint8Array {
  const hs = Object.entries(headers).map(([k, v]) => [enc.encode(k), enc.encode(v)] as const);
  const headersLen = hs.reduce((n, [k, v]) => n + 1 + k.length + 1 + 2 + v.length, 0);
  const total = 12 + headersLen + payload.length + 4;
  const out = new Uint8Array(total); const dv = new DataView(out.buffer);
  dv.setUint32(0, total); dv.setUint32(4, headersLen); dv.setUint32(8, crc32(out, 0, 8));
  let o = 12;
  for (const [k, v] of hs) {
    out[o++] = k.length; out.set(k, o); o += k.length;
    out[o++] = 7; dv.setUint16(o, v.length); o += 2; out.set(v, o); o += v.length; // type 7 = string
  }
  out.set(payload, o); o += payload.length;
  dv.setUint32(o, crc32(out, 0, o));
  return out;
}

export function decodeMessage(buf: ArrayBuffer): { headers: Record<string, string>; payload: Uint8Array } {
  const bytes = new Uint8Array(buf); const dv = new DataView(buf);
  const total = dv.getUint32(0); const headersLen = dv.getUint32(4);
  const headers: Record<string, string> = {};
  let o = 12; const end = 12 + headersLen;
  while (o < end) {
    const nameLen = bytes[o++]; const name = dec.decode(bytes.subarray(o, o + nameLen)); o += nameLen;
    const type = bytes[o++];
    if (type === 6 || type === 7) { const len = dv.getUint16(o); o += 2; headers[name] = type === 7 ? dec.decode(bytes.subarray(o, o + len)) : ""; o += len; }
    else o += ({ 0: 0, 1: 0, 2: 1, 3: 2, 4: 4, 5: 8, 8: 8, 9: 16 } as Record<number, number>)[type] ?? 0;
  }
  return { headers, payload: bytes.subarray(end, total - 4) };
}

const AUDIO_HEADERS = { ":message-type": "event", ":event-type": "AudioEvent", ":content-type": "application/octet-stream" };

export interface TranscribeHandlers {
  /** Text of the segment being spoken now; `final` when Transcribe has settled it. */
  onText: (text: string, final: boolean) => void;
  onError: (message: string) => void;
}

export class TranscribeStream {
  private ws: WebSocket | null = null;
  private mic: Mic | null = null;
  private closing = false;

  constructor(private url: string, private h: TranscribeHandlers) {}

  /** Opens the mic and the stream; rejects if either fails, so the caller can fall back to browser recognition. */
  async start(): Promise<void> {
    const ws = new WebSocket(this.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("Could not connect to Amazon Transcribe"));
    });
    ws.onmessage = (e) => this.onMessage(e.data as ArrayBuffer);
    ws.onerror = () => { if (!this.closing) this.h.onError("Amazon Transcribe connection error"); };
    ws.onclose = (e) => { if (!this.closing) this.h.onError(`Amazon Transcribe closed the stream${e.reason ? `: ${e.reason}` : ""}`); };
    this.mic = new Mic((pcm) => this.send(pcm));
    await this.mic.start();
  }

  private send(pcm: Int16Array) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const bytes = new Uint8Array(pcm.length * 2); const dv = new DataView(bytes.buffer);
    pcm.forEach((v, i) => dv.setInt16(i * 2, v, true)); // little-endian PCM
    this.ws.send(encodeMessage(AUDIO_HEADERS, bytes));
  }

  private onMessage(data: ArrayBuffer) {
    const { headers, payload } = decodeMessage(data);
    const body = payload.length ? JSON.parse(dec.decode(payload)) : {};
    if (headers[":message-type"] === "exception") { this.h.onError(`Amazon Transcribe: ${body.Message ?? headers[":exception-type"]}`); return; }
    if (headers[":event-type"] !== "TranscriptEvent") return;
    for (const r of body.Transcript?.Results ?? []) {
      const text = (r.Alternatives?.[0]?.Transcript ?? "").trim();
      if (text) this.h.onText(text, !r.IsPartial);
    }
  }

  stop() {
    this.closing = true;
    this.mic?.stop();
    try {
      // An empty audio event tells Transcribe the stream is over.
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(encodeMessage(AUDIO_HEADERS, new Uint8Array(0)));
      this.ws?.close();
    } catch { /* already closed */ }
    this.ws = null; this.mic = null;
  }
}
