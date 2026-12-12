/**
 * Language handling for the receptionist: per-turn language detection (English, Hindi, Kannada; romanised or
 * native script), keyword understanding, and reply templates in the caller's language and script.
 * Rules, not AI: every phrase the receptionist says is written here, so nothing it says is invented.
 * Hindi and Kannada lines need a native-speaker review before real use.
 */

export type Lang = "en" | "hi" | "kn";
export type Script = "latin" | "native";
export interface LangGuess { lang: Lang; script: Script; confident: boolean }

const HI_MARKERS = /(?<![a-z])(hai|hain|mujhe|mera|meri|mere|kya|kaise|nahi|nahin|chahiye|karna|karni|karwana|kal|aaj|ke liye|hoon|hun|aap|apna|apni|kitne|kab|kahan|dikhana|badalna|theek|haan|ji|bataiye|batao|wala|wali|parso)(?![a-z])/;
const KN_MARKERS = /(?<![a-z])(beku|bekittu|illa|nanna|naanu|nimma|maadi|maadbeku|ide|yenu|enu|hegide|naale|ivattu|houdu|haudu|sari|elli|yaavaga|swalpa|dhanyavaadagalu|appa|amma|banni)(?![a-z])/;

export function detectLanguage(text: string): LangGuess {
  if (/[ಀ-೿]/.test(text)) return { lang: "kn", script: "native", confident: true };
  if (/[ऀ-ॿ]/.test(text)) return { lang: "hi", script: "native", confident: true };
  const t = text.toLowerCase();
  const kn = (t.match(new RegExp(KN_MARKERS, "g")) ?? []).length;
  const hi = (t.match(new RegExp(HI_MARKERS, "g")) ?? []).length;
  if (kn && kn >= hi) return { lang: "kn", script: "latin", confident: true };
  if (hi) return { lang: "hi", script: "latin", confident: true };
  // Too short to tell (a phone number, "yes", a name): not confident, so the call keeps its current language.
  return { lang: "en", script: "latin", confident: /[a-z]{3,}.*\s.*[a-z]{3,}/.test(t) };
}

/** Every digit in the text, with Devanagari and Kannada digits turned into ASCII. */
export const digitsIn = (text: string) =>
  text.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)).replace(/[೦-೯]/g, (d) => String(d.charCodeAt(0) - 0x0CE6)).replace(/\D/g, "");

/** "Any other slots?", "something later?": the caller wants different options. */
export const wantsOther = (text: string) => /(any ?other|another|different|other|later|more|next) (slot|time|option|day|date|appointment)s?|anything (else|later)|koi aur (slot|time|din)|aur slot|bere (slot|samaya|dina)/i.test(text);

/** Turns Devanagari and Kannada digits into ASCII and finds a 10-digit Indian mobile number. */
export function extractPhone(text: string): string | null {
  const ascii = text.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)).replace(/[೦-೯]/g, (d) => String(d.charCodeAt(0) - 0x0CE6));
  const digits = ascii.replace(/(?<=\d)[\s-]+(?=\d)/g, "").match(/(?<!\d)(?:\+?91)?([6-9]\d{9})(?!\d)/);
  return digits ? digits[1] : null;
}

const has = (text: string, re: RegExp) => re.test(text.toLowerCase());

export type Intent = "book" | "reschedule" | "report" | "token" | "human" | "bye" | "medical_advice";
const INTENTS: [Intent, RegExp][] = [
  // order matters: "reschedule my appointment" must not read as "book"
  ["human", /(human|real person|receptionist|talk to (someone|somebody|a person|staff)|speak to (someone|a person|staff)|operator|insaan|kisi se baat|staff se baat|इंसान|किसी से बात|ವ್ಯಕ್ತಿ ಜೊತೆ)/],
  ["reschedule", /(reschedul|re-schedul|change (my |the )?(appointment|date|time|slot)|postpone|prepone|move (my|the) appointment|another (day|date|time)|different (day|date|time)|badal|aage kar|shift kar|रीशेड्यूल|बदल|ಬದಲಾಯಿಸ|mundak|change maad)/],
  ["report", /(report|result|रिपोर्ट|ರಿಪೋರ್ಟ್)/],
  ["token", /(token|queue|how many (people|patients)|my turn|kitne log|mera number|टोकन|कितने लोग|ಟೋಕನ್|nanna number)/],
  ["medical_advice", /(which (medicine|tablet)|what (medicine|tablet|dose)|how much (paracetamol|dolo|medicine)|should i take|kaun si (dawai|dawa|goli)|kya (dawai|dawa) (lu|loon|le)|कौन सी दवा|yaava maatre)/],
  ["book", /(book|appointment|consult|see (a|the) doctor|meet (a|the) doctor|check ?up|doctor se milna|dikhana|dikhaana|milna hai|अपॉइंटमेंट|अपोइंटमेंट|दिखाना|बुक|ಅಪಾಯಿಂಟ್|ಬುಕ್|tora(isabeku|bekide)|nodbeku|doctor beku)/],
];
const BYE = /(bye|goodbye|hang up|end (the )?call|thank you|thanks|that'?s all|nothing else|no thanks|dhanyavaad|shukriya|bas itna|dhanyavaadagalu|saaku|धन्यवाद|शुक्रिया|बस इतना|ಧನ್ಯವಾದ|ಸಾಕು)/;
export function detectIntent(text: string): Intent | null {
  const t = text.toLowerCase().trim();
  for (const [intent, re] of INTENTS) if (re.test(t)) return intent;
  // A short closing line ("That's all, thank you") ends the call; a long one probably carries a request.
  if (BYE.test(t) && t.split(/\s+/).length <= 6) return "bye";
  return null;
}
/** Looks like a question rather than a request ("How much is the fee?"). */
export const isQuestion = (text: string) => /\?\s*$|^(what|when|where|how|why|which|who|is|are|do|does|can|could|kya|kab|kahan|kaise|kitna|yenu|elli|hege|yaavaga)\b/i.test(text.trim());

/** The agent's own escalation trigger: worsening symptoms the fixed rules did not name. */
export const worsening = (text: string) => has(text, /(getting worse|much worse|very (sick|serious|unwell)|condition is bad|tabiyat (bahut )?(kharab|bigad)|हालत (खराब|बिगड़)|tumba hushaar illa)/);

const SPECIALTIES: [string, RegExp][] = [
  ["Cardiology", /(heart|cardio|cardiac|blood pressure|\bbp\b|palpitation|dil ka|दिल|ಹೃದಯ)/],
  ["Dermatology", /(skin|rash|acne|pimple|itch|eczema|hair fall|dermat|twacha|khujli|त्वचा|खुजली|ಚರ್ಮ|charma)/],
  ["Orthopaedics", /(bone|knee|joint|back pain|fracture|sprain|ortho|shoulder|haddi|ghutn|kamar|हड्डी|घुटन|कमर|ಮೊಣಕಾಲು|mooLe|monakaalu)/],
  ["Paediatrics", /(child|baby|kid|infant|son is|daughter is|paediat|pediat|bachch|बच्च|ಮಗು|magu)/],
  ["ENT", /(\bent\b|ear|nose|throat|sinus|tonsil|kaan|naak|gala|कान|नाक|गला|ಕಿವಿ|kivi)/],
  ["Gynaecology", /(gyn|pregnan|period|menstrua|garbh|गर्भ|ಗರ್ಭ)/],
  ["Ophthalmology", /(eye|vision|spectacle|cataract|aankh|आँख|आंख|ಕಣ್ಣು|kannu)/],
  ["General Medicine", /(fever|cough|cold|general|physician|diabetes|sugar|thyroid|stomach|vomit|headache|weakness|bukhar|khansi|zukam|बुखार|खांसी|ಜ್ವರ|jwara|kemmu)/],
];
export function detectSpecialty(text: string): string | null {
  const t = text.toLowerCase();
  for (const [s, re] of SPECIALTIES) if (re.test(t)) return s;
  return null;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/** Days from today the caller prefers, or null if they did not say. */
export function detectDay(text: string, todayDow: number): number | null {
  const t = text.toLowerCase();
  if (/(day after tomorrow|parso|परसों|naadiddu|ನಾಡಿದ್ದು)/.test(t)) return 2;
  if (/(tomorrow|kal|कल|naale|ನಾಳೆ)/.test(t)) return 1;
  if (/(today|aaj|आज|ivattu|ಇವತ್ತು)/.test(t)) return 0;
  if (/(next week|agle hafte|अगले हफ्ते|mundina vaara)/.test(t)) return 7;
  const w = WEEKDAYS.findIndex((d) => t.includes(d));
  if (w >= 0) return ((w - todayDow + 7) % 7) || 7;
  return null;
}

export function detectChoice(text: string, slotHours: number[]): number | null {
  const t = text.toLowerCase();
  if (/(first|1st|^1$|option 1|number 1|\bone\b|pehla|pahla|पहला|पहले|modala|ಮೊದಲ|earliest|any(?! ?other| more)\b|koi bhi|कोई भी|yaavudaadru)/.test(t)) return 0;
  if (/(second|2nd|^2$|option 2|number 2|\btwo\b|doosra|dusra|दूसरा|eradane|ಎರಡನೇ)/.test(t)) return 1;
  if (/(third|3rd|^3$|option 3|number 3|\bthree\b|teesra|tisra|तीसरा|mooraneya|ಮೂರನೇ)/.test(t)) return 2;
  const hour = t.match(/(?<!\d)(\d{1,2})(?::(\d{2}))?\s*(am|pm|baje|ಗಂಟೆ)?/);
  if (hour) {
    let h = Number(hour[1]); if (hour[3] === "pm" && h < 12) h += 12; if (!hour[3] && h < 8) h += 12;
    const i = slotHours.indexOf(h); if (i >= 0) return i;
  }
  return null;
}

export const isYes = (t: string) => has(t, /^(yes|yeah|yep|sure|ok|okay|confirm|correct|right|please do|go ahead|haan|haa|ha|ji|ji haan|theek hai|thik hai|bilkul|हाँ|हां|जी|ठीक है|houdu|haudu|sari|aagli|ಹೌದು|ಸರಿ)(?=$|[\s,.!?])/);
export const isNo = (t: string) => has(t, /^(no|nope|not that|nahi|nahin|na|नहीं|illa|beda|ಇಲ್ಲ|ಬೇಡ)(?=$|[\s,.!?])/);

export function extractName(text: string): string | null {
  const m = text.match(/(?:my name is|name is|i am|i'm|this is|mera naam|naam|nanna hesaru|hesaru)\s+([\p{L} .]{2,40}?)(?:\s+(?:hai|here|speaking|aagide|ide))?[.!]?$/iu);
  const raw = (m?.[1] ?? (/^[\p{L} .]{2,40}$/u.test(text.trim()) && text.trim().split(/\s+/).length <= 4 ? text.trim() : "")).trim();
  if (!raw || detectIntent(raw) || isYes(raw) || isNo(raw)) return null;
  return raw.split(/\s+/).map((w) => (/^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");
}

/** "I'm calling for my father" → "father". Used to record caregiver calls. */
export function detectRelation(text: string): string | null {
  const m = text.toLowerCase().match(/(?:for|about) my (father|mother|dad|mom|mum|son|daughter|wife|husband|grandfather|grandmother|brother|sister)|(papa|mummy|maa|pitaji|beta|beti|appa|amma|ajji|ajja|पापा|मम्मी|माँ|ಅಪ್ಪ|ಅಮ್ಮ)\s*(ke|ki|ka|ge|गे|के|की)?/);
  return m ? (m[1] ?? m[2]) : null;
}

// ---------- reply templates ----------
type Vars = Record<string, string | number>;
type Line = { en: string; hi: string; hiN: string; kn: string; knN: string };
const T: Record<string, Line> = {
  greeting: {
    en: "Namaste, this is the MedSync hospital front desk. I can book or change an appointment, check your token or report, or answer questions. How can I help?",
    hi: "Namaste, MedSync hospital front desk se bol rahi hoon. Main appointment book ya badal sakti hoon, token ya report bata sakti hoon. Bataiye, kaise madad karoon?",
    hiN: "नमस्ते, मेडसिंक हॉस्पिटल फ्रंट डेस्क से बोल रही हूँ। मैं अपॉइंटमेंट बुक या बदल सकती हूँ, टोकन या रिपोर्ट बता सकती हूँ। बताइए, कैसे मदद करूँ?",
    kn: "Namaskaara, MedSync hospital front desk. Appointment book maadabahudu, token athava report heLabahudu. Hege sahaaya maadli?",
    knN: "ನಮಸ್ಕಾರ, ಮೆಡ್‌ಸಿಂಕ್ ಆಸ್ಪತ್ರೆ ಫ್ರಂಟ್ ಡೆಸ್ಕ್. ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಬುಕ್ ಮಾಡಬಹುದು, ಟೋಕನ್ ಅಥವಾ ರಿಪೋರ್ಟ್ ಹೇಳಬಹುದು. ಹೇಗೆ ಸಹಾಯ ಮಾಡಲಿ?",
  },
  askIntent: {
    en: "I can book or reschedule an appointment, check your OPD token or lab report, or answer questions about the hospital. What would you like?",
    hi: "Main appointment book ya reschedule kar sakti hoon, OPD token ya lab report check kar sakti hoon. Aapko kya chahiye?",
    hiN: "मैं अपॉइंटमेंट बुक या रीशेड्यूल कर सकती हूँ, ओपीडी टोकन या लैब रिपोर्ट देख सकती हूँ। आपको क्या चाहिए?",
    kn: "Appointment book athava reschedule, OPD token athava lab report nodabahudu. Nimage enu beku?",
    knN: "ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಬುಕ್ ಅಥವಾ ಬದಲಾವಣೆ, ಒಪಿಡಿ ಟೋಕನ್ ಅಥವಾ ಲ್ಯಾಬ್ ರಿಪೋರ್ಟ್ ನೋಡಬಹುದು. ನಿಮಗೆ ಏನು ಬೇಕು?",
  },
  askPhone: {
    en: "Sure. What is the patient's registered mobile number?",
    hi: "Zaroor. Patient ka registered mobile number bataiye?",
    hiN: "ज़रूर। मरीज़ का रजिस्टर्ड मोबाइल नंबर बताइए?",
    kn: "Sari. Patient-ina registered mobile number heLi?",
    knN: "ಸರಿ. ರೋಗಿಯ ನೋಂದಾಯಿತ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ ಹೇಳಿ?",
  },
  phoneMore: {
    en: "Got {digits} so far. Please go on with the rest of the number.",
    hi: "Abhi tak {digits} mila. Baaki number bhi bataiye.",
    hiN: "अभी तक {digits} मिला। बाकी नंबर भी बताइए।",
    kn: "Ivaregu {digits} sikkide. ULida number heLi.",
    knN: "ಇವರೆಗೂ {digits} ಸಿಕ್ಕಿದೆ. ಉಳಿದ ನಂಬರ್ ಹೇಳಿ.",
  },
  noMoreSlots: {
    en: "Those are the earliest slots I have in the next two weeks. Please pick first, second or third, or tell me a day.",
    hi: "Agle do hafton mein yahi sabse pehle ke slot hain. Pehla, doosra ya teesra chuniye, ya koi din bataiye.",
    hiN: "अगले दो हफ़्तों में यही सबसे पहले के स्लॉट हैं। पहला, दूसरा या तीसरा चुनिए, या कोई दिन बताइए।",
    kn: "Mundina eradu vaaradalli ivu modala slotgaLu. Modala, eradane athava mooraneyadu aarisi, athava ondu dina heLi.",
    knN: "ಮುಂದಿನ ಎರಡು ವಾರದಲ್ಲಿ ಇವೇ ಮೊದಲ ಸ್ಲಾಟ್‌ಗಳು. ಮೊದಲ, ಎರಡನೇ ಅಥವಾ ಮೂರನೇದು ಆರಿಸಿ, ಅಥವಾ ಒಂದು ದಿನ ಹೇಳಿ.",
  },
  phoneAgain: {
    en: "Sorry, I didn't catch a 10-digit mobile number. Could you say it again, slowly?",
    hi: "Maaf kijiye, 10 digit ka mobile number samajh nahi aaya. Dheere se dobara bataiye?",
    hiN: "माफ़ कीजिए, 10 अंकों का मोबाइल नंबर समझ नहीं आया। धीरे से दोबारा बताइए?",
    kn: "Kshamisi, 10 ankiya mobile number arthavaagalilla. Nidhaanavaagi matte heLi?",
    knN: "ಕ್ಷಮಿಸಿ, 10 ಅಂಕಿಯ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ ಅರ್ಥವಾಗಲಿಲ್ಲ. ನಿಧಾನವಾಗಿ ಮತ್ತೆ ಹೇಳಿ?",
  },
  welcomeBack: {
    en: "Thank you, {name}. I have your record.",
    hi: "Dhanyavaad, {name}. Aapka record mil gaya.",
    hiN: "धन्यवाद, {name}। आपका रिकॉर्ड मिल गया।",
    kn: "Dhanyavaada, {name}. Nimma record sikkide.",
    knN: "ಧನ್ಯವಾದ, {name}. ನಿಮ್ಮ ರೆಕಾರ್ಡ್ ಸಿಕ್ಕಿದೆ.",
  },
  askName: {
    en: "I don't see that number, so I'll register you as a new patient. What is the patient's full name?",
    hi: "Yeh number record mein nahi hai, main naya registration karti hoon. Patient ka poora naam bataiye?",
    hiN: "यह नंबर रिकॉर्ड में नहीं है, मैं नया रजिस्ट्रेशन करती हूँ। मरीज़ का पूरा नाम बताइए?",
    kn: "Ee number record-alli illa, hosa registration maadtini. Patient-ina poorti hesaru heLi?",
    knN: "ಈ ಸಂಖ್ಯೆ ರೆಕಾರ್ಡ್‌ನಲ್ಲಿ ಇಲ್ಲ, ಹೊಸ ನೋಂದಣಿ ಮಾಡುತ್ತೇನೆ. ರೋಗಿಯ ಪೂರ್ಣ ಹೆಸರು ಹೇಳಿ?",
  },
  registered: {
    en: "Done, {name} is registered.",
    hi: "Ho gaya, {name} ka registration ho gaya.",
    hiN: "हो गया, {name} का रजिस्ट्रेशन हो गया।",
    kn: "Aaytu, {name} registration aaytu.",
    knN: "ಆಯ್ತು, {name} ನೋಂದಣಿ ಆಯ್ತು.",
  },
  notFound: {
    en: "I couldn't find a record with that number. Please check the number, or I can connect you to the front desk.",
    hi: "Is number se koi record nahi mila. Number check kar lijiye, ya main front desk se jod sakti hoon.",
    hiN: "इस नंबर से कोई रिकॉर्ड नहीं मिला। नंबर जाँच लीजिए, या मैं फ्रंट डेस्क से जोड़ सकती हूँ।",
    kn: "Ee number-inda yaava record sikkilla. Number check maadi, athava front desk-ge connect maadtini.",
    knN: "ಈ ಸಂಖ್ಯೆಯಿಂದ ಯಾವ ರೆಕಾರ್ಡ್ ಸಿಕ್ಕಿಲ್ಲ. ಸಂಖ್ಯೆ ಪರಿಶೀಲಿಸಿ, ಅಥವಾ ಫ್ರಂಟ್ ಡೆಸ್ಕ್‌ಗೆ ಸಂಪರ್ಕಿಸುತ್ತೇನೆ.",
  },
  askSpecialty: {
    en: "Which doctor do you need, or what is the problem? For example skin, bones, child, heart, or fever.",
    hi: "Kis doctor ko dikhana hai, ya kya problem hai? Jaise skin, haddi, bachcha, dil, ya bukhar.",
    hiN: "किस डॉक्टर को दिखाना है, या क्या समस्या है? जैसे त्वचा, हड्डी, बच्चा, दिल, या बुखार।",
    kn: "Yaava doctor beku, athava enu tondare? Udaaharane charma, mooLe, magu, hrudaya, athava jwara.",
    knN: "ಯಾವ ಡಾಕ್ಟರ್ ಬೇಕು, ಅಥವಾ ಏನು ತೊಂದರೆ? ಉದಾಹರಣೆಗೆ ಚರ್ಮ, ಮೂಳೆ, ಮಗು, ಹೃದಯ, ಅಥವಾ ಜ್ವರ.",
  },
  offer: {
    en: "{specialty} has these slots: {options}. Which one suits you?",
    hi: "{specialty} mein yeh slot khaali hain: {options}. Kaunsa theek rahega?",
    hiN: "{specialty} में ये स्लॉट खाली हैं: {options}। कौन सा ठीक रहेगा?",
    kn: "{specialty} nalli ee slot-gaLu ive: {options}. Yaavudu sari?",
    knN: "{specialty} ನಲ್ಲಿ ಈ ಸ್ಲಾಟ್‌ಗಳು ಇವೆ: {options}. ಯಾವುದು ಸರಿ?",
  },
  noSlots: {
    en: "Sorry, {specialty} has no free slots in the next week. I'll ask the front desk to call you with the next opening.",
    hi: "Maaf kijiye, agle hafte {specialty} mein koi slot khaali nahi hai. Front desk aapko agla slot batane ke liye call karega.",
    hiN: "माफ़ कीजिए, अगले हफ्ते {specialty} में कोई स्लॉट खाली नहीं है। फ्रंट डेस्क आपको कॉल करेगा।",
    kn: "Kshamisi, mundina vaara {specialty} nalli slot illa. Front desk nimage call maadutte.",
    knN: "ಕ್ಷಮಿಸಿ, ಮುಂದಿನ ವಾರ {specialty} ನಲ್ಲಿ ಸ್ಲಾಟ್ ಇಲ್ಲ. ಫ್ರಂಟ್ ಡೆಸ್ಕ್ ನಿಮಗೆ ಕರೆ ಮಾಡುತ್ತದೆ.",
  },
  pickAgain: {
    en: "Please say first, second or third, or tell me another day.",
    hi: "Pehla, doosra ya teesra boliye, ya koi aur din bataiye.",
    hiN: "पहला, दूसरा या तीसरा बोलिए, या कोई और दिन बताइए।",
    kn: "Modala, eradane athava mooraneya heLi, athava bere dina heLi.",
    knN: "ಮೊದಲ, ಎರಡನೇ ಅಥವಾ ಮೂರನೇ ಹೇಳಿ, ಅಥವಾ ಬೇರೆ ದಿನ ಹೇಳಿ.",
  },
  confirm: {
    en: "To confirm: {doctor}, {when}, in {room}. Shall I book it?",
    hi: "Confirm kar doon: {doctor}, {when}, {room} mein. Book kar doon?",
    hiN: "पुष्टि करूँ: {doctor}, {when}, {room} में। बुक कर दूँ?",
    kn: "Confirm maadli: {doctor}, {when}, {room}. Book maadli?",
    knN: "ಖಚಿತಪಡಿಸಲೇ: {doctor}, {when}, {room}. ಬುಕ್ ಮಾಡಲೇ?",
  },
  confirmMove: {
    en: "To confirm: move your {specialty} visit to {when} with {doctor}. Shall I do that?",
    hi: "Confirm kar doon: aapki {specialty} visit {when} ko {doctor} ke saath. Kar doon?",
    hiN: "पुष्टि करूँ: आपकी {specialty} विज़िट {when} को {doctor} के साथ। कर दूँ?",
    kn: "Confirm maadli: nimma {specialty} visit {when} ge {doctor} jothe. Maadli?",
    knN: "ಖಚಿತಪಡಿಸಲೇ: ನಿಮ್ಮ {specialty} ಭೇಟಿ {when} ಗೆ {doctor} ಜೊತೆ. ಮಾಡಲೇ?",
  },
  booked: {
    en: "Booked. {doctor}, {when}, {room}. Your token is {token}. {prep} Anything else?",
    hi: "Book ho gaya. {doctor}, {when}, {room}. Aapka token {token} hai. {prep} Aur kuch?",
    hiN: "बुक हो गया। {doctor}, {when}, {room}। आपका टोकन {token} है। {prep} और कुछ?",
    kn: "Book aaytu. {doctor}, {when}, {room}. Nimma token {token}. {prep} Bere enaadru?",
    knN: "ಬುಕ್ ಆಯ್ತು. {doctor}, {when}, {room}. ನಿಮ್ಮ ಟೋಕನ್ {token}. {prep} ಬೇರೆ ಏನಾದರೂ?",
  },
  rescheduled: {
    en: "Done. Your visit is now {when} with {doctor} in {room}. Your token stays {token}. {prep} Anything else?",
    hi: "Ho gaya. Ab aapki visit {when} ko {doctor} ke saath, {room} mein. Token {token} hi rahega. {prep} Aur kuch?",
    hiN: "हो गया। अब आपकी विज़िट {when} को {doctor} के साथ, {room} में। टोकन {token} ही रहेगा। {prep} और कुछ?",
    kn: "Aaytu. Eega nimma visit {when}, {doctor} jothe, {room}. Token {token}. {prep} Bere enaadru?",
    knN: "ಆಯ್ತು. ಈಗ ನಿಮ್ಮ ಭೇಟಿ {when}, {doctor} ಜೊತೆ, {room}. ಟೋಕನ್ {token}. {prep} ಬೇರೆ ಏನಾದರೂ?",
  },
  noAppointments: {
    en: "I don't see any upcoming appointment for you. Would you like to book one?",
    hi: "Aapka koi aane wala appointment nahi dikh raha. Naya book karna hai?",
    hiN: "आपका कोई आने वाला अपॉइंटमेंट नहीं दिख रहा। नया बुक करना है?",
    kn: "Nimma yaava mundina appointment kaaNtilla. Hosadu book maadbeka?",
    knN: "ನಿಮ್ಮ ಯಾವ ಮುಂದಿನ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಕಾಣುತ್ತಿಲ್ಲ. ಹೊಸದು ಬುಕ್ ಮಾಡಬೇಕೇ?",
  },
  currentAppt: {
    en: "Your {specialty} visit is on {when}.",
    hi: "Aapki {specialty} visit {when} ko hai.",
    hiN: "आपकी {specialty} विज़िट {when} को है।",
    kn: "Nimma {specialty} visit {when} ide.",
    knN: "ನಿಮ್ಮ {specialty} ಭೇಟಿ {when} ಇದೆ.",
  },
  reports: {
    en: "{list}. Ready reports can be collected at the lab counter, ground floor, or seen in the MedSync app. Anything else?",
    hi: "{list}. Ready report lab counter, ground floor se le sakte hain, ya MedSync app mein dekh sakte hain. Aur kuch?",
    hiN: "{list}। तैयार रिपोर्ट लैब काउंटर, ग्राउंड फ्लोर से ले सकते हैं, या मेडसिंक ऐप में देख सकते हैं। और कुछ?",
    kn: "{list}. Ready report lab counter, ground floor-alli sigutte, athava MedSync app-alli nodi. Bere enaadru?",
    knN: "{list}. ಸಿದ್ಧವಾದ ರಿಪೋರ್ಟ್ ಲ್ಯಾಬ್ ಕೌಂಟರ್, ನೆಲ ಮಹಡಿಯಲ್ಲಿ ಸಿಗುತ್ತದೆ, ಅಥವಾ ಮೆಡ್‌ಸಿಂಕ್ ಆ್ಯಪ್‌ನಲ್ಲಿ ನೋಡಿ. ಬೇರೆ ಏನಾದರೂ?",
  },
  noReports: {
    en: "There are no lab reports pending for you. Anything else?",
    hi: "Aapki koi lab report pending nahi hai. Aur kuch?",
    hiN: "आपकी कोई लैब रिपोर्ट बाकी नहीं है। और कुछ?",
    kn: "Nimma yaava lab report baaki illa. Bere enaadru?",
    knN: "ನಿಮ್ಮ ಯಾವ ಲ್ಯಾಬ್ ರಿಪೋರ್ಟ್ ಬಾಕಿ ಇಲ್ಲ. ಬೇರೆ ಏನಾದರೂ?",
  },
  token: {
    en: "Your token is {token}. Token {serving} is with the doctor now, so {ahead} people are ahead of you, about {mins} minutes. We'll text you when you're three away.",
    hi: "Aapka token {token} hai. Abhi token {serving} chal raha hai, aapse pehle {ahead} log hain, lagbhag {mins} minute. Teen token pehle SMS aayega.",
    hiN: "आपका टोकन {token} है। अभी टोकन {serving} चल रहा है, आपसे पहले {ahead} लोग हैं, लगभग {mins} मिनट। तीन टोकन पहले एसएमएस आएगा।",
    kn: "Nimma token {token}. Eega token {serving} nadeetide, nimma munde {ahead} jana, sumaaru {mins} nimisha. Mooru token munche SMS barutte.",
    knN: "ನಿಮ್ಮ ಟೋಕನ್ {token}. ಈಗ ಟೋಕನ್ {serving} ನಡೆಯುತ್ತಿದೆ, ನಿಮ್ಮ ಮುಂದೆ {ahead} ಜನ, ಸುಮಾರು {mins} ನಿಮಿಷ. ಮೂರು ಟೋಕನ್ ಮುಂಚೆ ಎಸ್‌ಎಂಎಸ್ ಬರುತ್ತದೆ.",
  },
  noToken: {
    en: "You don't have an OPD token for today. Would you like to book a visit?",
    hi: "Aaj ke liye aapka koi OPD token nahi hai. Visit book karni hai?",
    hiN: "आज के लिए आपका कोई ओपीडी टोकन नहीं है। विज़िट बुक करनी है?",
    kn: "Ivattige nimage OPD token illa. Visit book maadbeka?",
    knN: "ಇವತ್ತಿಗೆ ನಿಮಗೆ ಒಪಿಡಿ ಟೋಕನ್ ಇಲ್ಲ. ಭೇಟಿ ಬುಕ್ ಮಾಡಬೇಕೇ?",
  },
  unknownInfo: {
    en: "I don't have approved information on that, so I won't guess. I can connect you to the front desk, or help with appointments, tokens and reports.",
    hi: "Iski pakki jaankari mere paas nahi hai, isliye andaaza nahi lagaungi. Front desk se jod sakti hoon, ya appointment, token, report mein madad kar sakti hoon.",
    hiN: "इसकी पक्की जानकारी मेरे पास नहीं है, इसलिए अंदाज़ा नहीं लगाऊँगी। फ्रंट डेस्क से जोड़ सकती हूँ।",
    kn: "Idara bagge nanna hatra adhikrutha maahiti illa, ooheesalla. Front desk-ge connect maadabahudu.",
    knN: "ಇದರ ಬಗ್ಗೆ ನನ್ನ ಬಳಿ ಅಧಿಕೃತ ಮಾಹಿತಿ ಇಲ್ಲ, ಊಹಿಸುವುದಿಲ್ಲ. ಫ್ರಂಟ್ ಡೆಸ್ಕ್‌ಗೆ ಸಂಪರ್ಕಿಸಬಹುದು.",
  },
  noAdvice: {
    en: "I can't advise on medicines or doses. A doctor should decide that. I can book you a visit today, or connect you to our nurse now. Which would you like?",
    hi: "Dawai ya dose ke baare mein main salah nahi de sakti, yeh doctor tay karenge. Aaj ki visit book kar doon, ya nurse se abhi jod doon?",
    hiN: "दवा या खुराक के बारे में मैं सलाह नहीं दे सकती, यह डॉक्टर तय करेंगे। आज की विज़िट बुक कर दूँ, या नर्स से अभी जोड़ दूँ?",
    kn: "Maatre athava dose bagge naanu salahe kodalla, adu doctor nirdharisuttaare. Ivattu visit book maadli, athava nurse-ge connect maadli?",
    knN: "ಮಾತ್ರೆ ಅಥವಾ ಡೋಸ್ ಬಗ್ಗೆ ನಾನು ಸಲಹೆ ಕೊಡುವುದಿಲ್ಲ, ಅದು ಡಾಕ್ಟರ್ ನಿರ್ಧರಿಸುತ್ತಾರೆ. ಇವತ್ತು ಭೇಟಿ ಬುಕ್ ಮಾಡಲೇ, ಅಥವಾ ನರ್ಸ್‌ಗೆ ಸಂಪರ್ಕಿಸಲೇ?",
  },
  handoff: {
    en: "Of course. I'm transferring you to a member of staff now and passing on what you've told me, so you won't need to repeat it.",
    hi: "Bilkul. Main aapko abhi staff se jod rahi hoon aur aapki baat unhe bata di hai, dobara batane ki zaroorat nahi.",
    hiN: "बिल्कुल। मैं आपको अभी स्टाफ से जोड़ रही हूँ और आपकी बात उन्हें बता दी है, दोबारा बताने की ज़रूरत नहीं।",
    kn: "Khandita. Eega nimmannu staff-ge connect maadtini, neevu heLiddannu avarige tilisiddini.",
    knN: "ಖಂಡಿತ. ಈಗ ನಿಮ್ಮನ್ನು ಸಿಬ್ಬಂದಿಗೆ ಸಂಪರ್ಕಿಸುತ್ತೇನೆ, ನೀವು ಹೇಳಿದ್ದನ್ನು ಅವರಿಗೆ ತಿಳಿಸಿದ್ದೇನೆ.",
  },
  toolDown: {
    en: "I'm sorry, our {system} isn't responding right now. I've saved your details{phone} and a staff member will call you back within 30 minutes. Is there anything else I can help with?",
    hi: "Maaf kijiye, abhi hamara {system} kaam nahi kar raha. Maine aapki details save kar li hain{phone}, staff 30 minute mein call karega. Aur kuch madad?",
    hiN: "माफ़ कीजिए, अभी हमारा {system} काम नहीं कर रहा। मैंने आपकी जानकारी सेव कर ली है{phone}, स्टाफ 30 मिनट में कॉल करेगा। और कुछ?",
    kn: "Kshamisi, eega namma {system} kelasa maadtilla. Nimma vivara save maadiddini{phone}, staff 30 nimishadalli call maadtaare. Bere enaadru?",
    knN: "ಕ್ಷಮಿಸಿ, ಈಗ ನಮ್ಮ {system} ಕೆಲಸ ಮಾಡುತ್ತಿಲ್ಲ. ನಿಮ್ಮ ವಿವರ ಉಳಿಸಿದ್ದೇನೆ{phone}, ಸಿಬ್ಬಂದಿ 30 ನಿಮಿಷದಲ್ಲಿ ಕರೆ ಮಾಡುತ್ತಾರೆ. ಬೇರೆ ಏನಾದರೂ?",
  },
  stillEscalated: {
    en: "Please stay on the line. Our nurse is joining now. If things get worse, call 108.",
    hi: "Kripya line par bane rahiye. Nurse abhi jud rahi hain. Tabiyat bigde to 108 par call karein.",
    hiN: "कृपया लाइन पर बने रहिए। नर्स अभी जुड़ रही हैं। तबीयत बिगड़े तो 108 पर कॉल करें।",
    kn: "Dayavittu line-alli iri. Nurse eega join aaguttaare. Tondare jaasti aadre 108 ge call maadi.",
    knN: "ದಯವಿಟ್ಟು ಲೈನ್‌ನಲ್ಲಿ ಇರಿ. ನರ್ಸ್ ಈಗ ಸೇರುತ್ತಿದ್ದಾರೆ. ತೊಂದರೆ ಹೆಚ್ಚಾದರೆ 108 ಗೆ ಕರೆ ಮಾಡಿ.",
  },
  stillHandoff: {
    en: "A staff member will be with you in a moment. Thank you for waiting.",
    hi: "Staff abhi aapse baat karenge. Intezaar ke liye dhanyavaad.",
    hiN: "स्टाफ अभी आपसे बात करेंगे। इंतज़ार के लिए धन्यवाद।",
    kn: "Staff swalpa hottinalli maataaDuttaare. Kaayuttiruvudakke dhanyavaada.",
    knN: "ಸಿಬ್ಬಂದಿ ಸ್ವಲ್ಪ ಹೊತ್ತಿನಲ್ಲಿ ಮಾತನಾಡುತ್ತಾರೆ. ಕಾಯುತ್ತಿರುವುದಕ್ಕೆ ಧನ್ಯವಾದ.",
  },
  bye: {
    en: "Thank you for calling MedSync. Take care.",
    hi: "MedSync ko call karne ke liye dhanyavaad. Apna khayal rakhiye.",
    hiN: "मेडसिंक को कॉल करने के लिए धन्यवाद। अपना ख़याल रखिए।",
    kn: "MedSync-ge call maadiddakke dhanyavaada. Kaalaji tegedukoLLi.",
    knN: "ಮೆಡ್‌ಸಿಂಕ್‌ಗೆ ಕರೆ ಮಾಡಿದ್ದಕ್ಕೆ ಧನ್ಯವಾದ. ಕಾಳಜಿ ತೆಗೆದುಕೊಳ್ಳಿ.",
  },
  ended: {
    en: "This call has ended. Please call again if you need anything.",
    hi: "Yeh call khatam ho gayi hai. Zaroorat ho to dobara call kijiye.",
    hiN: "यह कॉल समाप्त हो गई है। ज़रूरत हो तो दोबारा कॉल कीजिए।",
    kn: "Ee call mugidide. Beku andre matte call maadi.",
    knN: "ಈ ಕರೆ ಮುಗಿದಿದೆ. ಬೇಕಾದರೆ ಮತ್ತೆ ಕರೆ ಮಾಡಿ.",
  },
};

export type LineKey = keyof typeof T;
export function say(key: string, lang: Lang, script: Script, vars: Vars = {}): string {
  const line = T[key]; if (!line) throw new Error(`Missing line ${key}`);
  const text = lang === "en" ? line.en : lang === "hi" ? (script === "native" ? line.hiN : line.hi) : (script === "native" ? line.knN : line.kn);
  return text.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? "")).replace(/\s+/g, " ").trim();
}
