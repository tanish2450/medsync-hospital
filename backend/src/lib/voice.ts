import { Sha256 } from "@aws-crypto/sha256-js";
import { HttpRequest } from "@smithy/protocol-http";
import { SignatureV4 } from "@smithy/signature-v4";
import { PollyClient, SynthesizeSpeechCommand, type Engine, type LanguageCode, type VoiceId } from "@aws-sdk/client-polly";
import { sarvamSpeak } from "./sarvam.js";

/**
 * AWS voice for the receptionist call:
 * - Speech-to-text: Amazon Transcribe streaming. The browser streams microphone audio straight to Transcribe over a
 *   WebSocket; the API only hands out a SigV4-presigned URL (valid 5 minutes to connect), so no AWS keys reach the browser.
 * - Text-to-speech: Amazon Polly, Indian English and Hindi voices, generative engine first and neural as the fallback.
 *
 * Kannada has no live AWS option (Transcribe streams no kn-IN, Polly has no Kannada voice): these return null and the
 * browser falls back to its own speech recognition and voices.
 */

export type CallLang = "en" | "hi" | "kn";
const region = () => process.env.AWS_REGION ?? "us-east-1";

/** Transcribe streaming locales for the caller's language. */
export const STT_LOCALE: Partial<Record<CallLang, string>> = { en: "en-IN", hi: "hi-IN" };

export async function transcribeUrl(lang: CallLang): Promise<string | null> {
  const locale = STT_LOCALE[lang];
  if (!locale) return null;
  const host = `transcribestreaming.${region()}.amazonaws.com`;
  const signer = new SignatureV4({
    service: "transcribe", region: region(), sha256: Sha256,
    credentials: { accessKeyId: process.env.AWS_ACCESS_KEY_ID!, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!, sessionToken: process.env.AWS_SESSION_TOKEN },
  });
  const req = new HttpRequest({
    method: "GET", protocol: "wss:", hostname: host, port: 8443, path: "/stream-transcription-websocket",
    headers: { host: `${host}:8443` },
    query: { "language-code": locale, "media-encoding": "pcm", "sample-rate": "16000" },
  });
  const signed = await signer.presign(req, { expiresIn: 300 });
  const qs = Object.entries(signed.query ?? {}).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
  return `wss://${host}:8443${signed.path}?${qs}`;
}

let polly: PollyClient | null = null;

/** Voices to try, best first. Romanised Hindi is read by the bilingual Hindi voice too. */
function voicesFor(lang: CallLang): { voice: VoiceId; code: LanguageCode; engine: Engine }[] {
  if (lang === "hi") return [
    { voice: "Kajal", code: "hi-IN", engine: "generative" },
    { voice: "Kajal", code: "hi-IN", engine: "neural" },
  ];
  if (lang === "en") return [
    { voice: "Kajal", code: "en-IN", engine: "generative" },
    { voice: "Kajal", code: "en-IN", engine: "neural" },
  ];
  return [];
}

/** Base64 MP3 of the reply: Sarvam Bulbul first (all three languages), then Polly; null if neither can speak it. */
export async function synthesize(text: string, lang: CallLang): Promise<{ audio: string; voice: string } | null> {
  const sarvam = await sarvamSpeak(text, lang);
  if (sarvam) return sarvam;
  polly ??= new PollyClient({ region: region() });
  for (const v of voicesFor(lang)) {
    try {
      const out = await polly.send(new SynthesizeSpeechCommand({ Text: text, VoiceId: v.voice, LanguageCode: v.code, Engine: v.engine, OutputFormat: "mp3", SampleRate: "24000" }));
      const bytes = await out.AudioStream?.transformToByteArray();
      if (bytes?.length) return { audio: Buffer.from(bytes).toString("base64"), voice: `${v.voice} (${v.engine}, ${v.code})` };
    } catch (e) {
      console.warn("polly voice failed", v.voice, v.engine, v.code, (e as Error).name);
    }
  }
  return null;
}
