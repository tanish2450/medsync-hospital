/**
 * Red-flag fast lane: a deterministic rule layer that scans every partial transcript for emergency phrases
 * (English, Hindi, Kannada; romanised and native script) before the AI agent sees the turn.
 *
 * Pure TypeScript with no Node or AWS imports, so the browser voice loop and the Lambda run the same rules.
 * The rules decide WHEN to escalate; nothing downstream can cancel an escalation they start.
 */
import phraseFile from "./redflag-phrases.json";

export type Urgency = "emergency" | "urgent";
export type RuleLang = "en" | "hi" | "kn" | "any";

export interface RedFlagRuleDef { id: string; category: string; urgency: Urgency; lang: RuleLang; patterns: string[] }
export interface PhraseFile { version: number; negators: string[]; rules: RedFlagRuleDef[] }

export interface RedFlagHit {
  ruleId: string; category: string; urgency: Urgency; lang: RuleLang;
  /** The exact words in the caller's transcript that matched. */
  matched: string;
  /** The regular expression that fired, for the audit log. */
  pattern: string;
}

interface CompiledRule extends RedFlagRuleDef { regexes: { source: string; re: RegExp }[] }

// JS \b only understands ASCII, so Devanagari and Kannada need explicit letter boundaries.
const L = "[\\p{L}\\p{M}\\p{N}]";
const wrap = (p: string) => new RegExp(`(?<!${L})(?:${p})(?!${L})`, "iu");

/** Lower-case, unify quotes, drop punctuation except apostrophes and slashes, collapse spaces. Keeps Indic marks. */
export function normalise(text: string): string {
  return text.normalize("NFC").toLowerCase()
    .replace(/[‘’ʼ`]/g, "'")
    .replace(/[^\p{L}\p{M}\p{N}'\/\s.,;?!]/gu, " ")
    .replace(/\s+/g, " ").trim();
}

export class RedFlagScanner {
  private rules: CompiledRule[];
  private negators: string[];

  constructor(file: PhraseFile = phraseFile as PhraseFile) {
    this.negators = file.negators.map((n) => normalise(n));
    this.rules = file.rules.map((r) => ({ ...r, regexes: r.patterns.map((source) => ({ source, re: wrap(source) })) }));
  }

  get ruleCount() { return this.rules.reduce((n, r) => n + r.regexes.length, 0); }

  /** English-style pre-negation ("no chest pain", "he is not unconscious") within the three words before a match. */
  private negated(text: string, index: number): boolean {
    const before = text.slice(0, index).split(/[.,;?!]/).pop()!.trim().split(" ").slice(-3).join(" ");
    return this.negators.some((n) => wrap(n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).test(before));
  }

  /** All red flags in one transcript (a partial or a final). Emergency hits sort before urgent ones. */
  scanAll(transcript: string): RedFlagHit[] {
    const text = normalise(transcript);
    const hits: RedFlagHit[] = [];
    for (const rule of this.rules) {
      for (const { source, re } of rule.regexes) {
        const g = new RegExp(re.source, "giu");
        for (const m of text.matchAll(g)) {
          if (this.negated(text, m.index!)) continue;
          hits.push({ ruleId: rule.id, category: rule.category, urgency: rule.urgency, lang: rule.lang, matched: m[0], pattern: source });
          break;
        }
      }
    }
    return hits.sort((a, b) => Number(a.urgency !== "emergency") - Number(b.urgency !== "emergency"));
  }

  scan(transcript: string): RedFlagHit | null { return this.scanAll(transcript)[0] ?? null; }

  /**
   * Streams cumulative partial transcripts (as speech-to-text delivers them) and returns the first hit with the
   * index of the partial it fired on. The caller stops the AI the moment this returns a hit.
   */
  scanPartials(partials: string[]): { hit: RedFlagHit; partialIndex: number } | null {
    for (let i = 0; i < partials.length; i++) {
      const hit = this.scan(partials[i]);
      if (hit) return { hit, partialIndex: i };
    }
    return null;
  }
}

/** Cumulative word-by-word partials, the way streaming speech-to-text grows a transcript. */
export function wordPartials(utterance: string): string[] {
  const words = utterance.trim().split(/\s+/).filter(Boolean);
  return words.map((_, i) => words.slice(0, i + 1).join(" "));
}

/** One calm, fixed line per language. Self-harm adds India's Tele-MANAS mental-health helpline. */
export function escalationLine(hit: Pick<RedFlagHit, "category">, lang: "en" | "hi" | "kn", script: "latin" | "native" = "latin"): string {
  const selfHarm = hit.category === "self_harm";
  const lines = {
    en: selfHarm
      ? "I'm connecting you to our nurse right now. You can also call Tele-MANAS on 14416, any time, free."
      : "I'm connecting you to our nurse right now. If you feel worse, call 108.",
    hi: script === "native"
      ? (selfHarm ? "मैं आपको अभी हमारी नर्स से जोड़ रही हूँ। आप कभी भी टेली-मानस 14416 पर मुफ़्त कॉल कर सकते हैं।" : "मैं आपको अभी हमारी नर्स से जोड़ रही हूँ। तबीयत और बिगड़े तो 108 पर कॉल करें।")
      : (selfHarm ? "Main aapko abhi hamari nurse se jod rahi hoon. Aap kabhi bhi Tele-MANAS 14416 par free call kar sakte hain." : "Main aapko abhi hamari nurse se jod rahi hoon. Tabiyat aur bigde to 108 par call karein."),
    kn: script === "native"
      ? (selfHarm ? "ನಾನು ನಿಮ್ಮನ್ನು ಈಗಲೇ ನಮ್ಮ ನರ್ಸ್‌ಗೆ ಸಂಪರ್ಕಿಸುತ್ತಿದ್ದೇನೆ. ಟೆಲಿ-ಮಾನಸ್ 14416 ಗೆ ಯಾವಾಗ ಬೇಕಾದರೂ ಉಚಿತವಾಗಿ ಕರೆ ಮಾಡಬಹುದು." : "ನಾನು ನಿಮ್ಮನ್ನು ಈಗಲೇ ನಮ್ಮ ನರ್ಸ್‌ಗೆ ಸಂಪರ್ಕಿಸುತ್ತಿದ್ದೇನೆ. ಹೆಚ್ಚು ತೊಂದರೆಯಾದರೆ 108 ಗೆ ಕರೆ ಮಾಡಿ.")
      : (selfHarm ? "Naanu nimmannu eegale namma nurse-ge connect maadtiddeeni. Tele-MANAS 14416 ge yaavaaga bekaadru free call maadi." : "Naanu nimmannu eegale namma nurse-ge connect maadtiddeeni. Jaasti tondare aadre 108 ge call maadi."),
  };
  return lines[lang];
}

export const defaultScanner = new RedFlagScanner();
