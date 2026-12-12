import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";

/**
 * Sarvam AI voices and speech recognition for the receptionist call: Indian English, Hindi and Kannada.
 * The API key lives in SSM Parameter Store (SecureString) and never leaves the Lambda. Create it with:
 *   aws ssm put-parameter --name /medsync/sarvam-api-key --type SecureString --value <key>
 * Without the key both functions return null and the call falls back to Amazon Polly / browser recognition.
 */

const BASE = "https://api.sarvam.ai";
const PARAM = process.env.SARVAM_PARAM || "/medsync/sarvam-api-key";
const ssm = new SSMClient({});
let cachedKey: { v: string | null; at: number } | null = null;

async function key(): Promise<string | null> {
  if (cachedKey && Date.now() - cachedKey.at < 300_000) return cachedKey.v;
  let v: string | null = null;
  try {
    const r = await ssm.send(new GetParameterCommand({ Name: PARAM, WithDecryption: true }));
    v = r.Parameter?.Value?.trim() || null;
  } catch (e) {
    console.warn("sarvam: no API key in SSM", (e as Error).name);
  }
  cachedKey = { v, at: Date.now() };
  return v;
}

export type SarvamLang = "en" | "hi" | "kn";
const LOCALE: Record<SarvamLang, string> = { en: "en-IN", hi: "hi-IN", kn: "kn-IN" };
/** Bulbul v3 female voices Sarvam recommends per language. */
const SPEAKER: Record<SarvamLang, string> = { en: "ishita", hi: "priya", kn: "neha" };

/** Base64 MP3 of the reply in a Bulbul v3 voice, or null (no key, or Sarvam failed). */
export async function sarvamSpeak(text: string, lang: SarvamLang): Promise<{ audio: string; voice: string } | null> {
  const k = await key();
  if (!k) return null;
  try {
    const res = await fetch(`${BASE}/text-to-speech`, {
      method: "POST",
      headers: { "api-subscription-key": k, "Content-Type": "application/json" },
      body: JSON.stringify({
        text: text.slice(0, 2500), language_code: LOCALE[lang], model: "bulbul:v3", speaker: SPEAKER[lang],
        pace: 1.05, output_audio_codec: "mp3", speech_sample_rate: 24000,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) { console.warn("sarvam tts failed", res.status, (await res.text()).slice(0, 200)); return null; }
    const body = (await res.json()) as { audios?: string[] };
    const audio = body.audios?.[0];
    return audio ? { audio, voice: `Sarvam Bulbul v3 (${SPEAKER[lang]})` } : null;
  } catch (e) {
    console.warn("sarvam tts error", (e as Error).name, (e as Error).message);
    return null;
  }
}

/**
 * Transcribes one utterance (16 kHz mono WAV, at most 30 seconds) with Saaras v4, detecting the language itself so a
 * caller who switches between English, Hindi and Kannada is still understood. Null when unavailable.
 */
export async function sarvamHear(wav: Buffer): Promise<{ text: string; language: string | null } | null> {
  const k = await key();
  if (!k) return null;
  try {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "utterance.wav");
    form.append("model", "saaras:v4");
    form.append("mode", "transcribe");
    form.append("language_code", "unknown");
    const res = await fetch(`${BASE}/speech-to-text`, { method: "POST", headers: { "api-subscription-key": k }, body: form, signal: AbortSignal.timeout(10000) });
    if (!res.ok) { console.warn("sarvam stt failed", res.status, (await res.text()).slice(0, 200)); return null; }
    const body = (await res.json()) as { transcript?: string; language_code?: string | null };
    return { text: (body.transcript ?? "").trim(), language: body.language_code ?? null };
  } catch (e) {
    console.warn("sarvam stt error", (e as Error).name, (e as Error).message);
    return null;
  }
}

export const sarvamConfigured = async () => !!(await key());

// ---------- chat (the receptionist agent's model) ----------
export interface ToolCall { id: string; type: "function"; function: { name: string; arguments: string } }
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export interface ChatTool { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } }

export class SarvamChatError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** One chat completion on Sarvam's OpenAI-compatible v2 API. Throws SarvamChatError on HTTP errors. */
export async function sarvamChat(body: { model: string; messages: ChatMessage[]; tools?: ChatTool[]; max_tokens: number; temperature: number; response_format?: unknown }, timeoutMs = 9000): Promise<{ message: Extract<ChatMessage, { role: "assistant" }>; finish: string }> {
  const k = await key();
  if (!k) throw new SarvamChatError(401, "no Sarvam API key in SSM");
  const res = await fetch(`${BASE}/v2/chat/completions`, {
    method: "POST",
    headers: { "api-subscription-key": k, "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, ...(body.tools?.length ? { tool_choice: "auto" } : {}) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new SarvamChatError(res.status, (await res.text()).slice(0, 300));
  const b = (await res.json()) as { choices?: { message?: any; finish_reason?: string }[] };
  const choice = b.choices?.[0];
  if (!choice?.message) throw new SarvamChatError(502, "no message in Sarvam response");
  return { message: { role: "assistant", content: choice.message.content ?? null, tool_calls: choice.message.tool_calls }, finish: choice.finish_reason ?? "" };
}
