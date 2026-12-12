import { test } from "node:test";
import assert from "node:assert/strict";
import { RedFlagScanner, defaultScanner, escalationLine, normalise, wordPartials } from "../src/reception/redflags.js";
import { detectDay, detectIntent, detectLanguage, detectSpecialty, extractName, extractPhone, isNo, isYes } from "../src/reception/language.js";
import { MockHospital } from "../src/reception/hospital.js";
import { ReceptionCall } from "../src/reception/receptionist.js";
import { BENCH_CLOCK, runBench, runScenario } from "../src/reception/bench/runner.js";
import { SCENARIOS } from "../src/reception/bench/scenarios.js";

const now = () => new Date(BENCH_CLOCK);

test("red flags fire in English, Hindi and Kannada, in both scripts", () => {
  const cases: [string, string][] = [
    ["my father has chest pain", "cardiac"], ["seene mein dard ho raha hai", "cardiac"], ["सीने में दर्द है", "cardiac"],
    ["ede novu ide", "cardiac"], ["ಎದೆ ನೋವು", "cardiac"], ["saans nahi aa rahi", "breathing"], ["I can't breathe", "breathing"],
    ["ಉಸಿರಾಟದ ತೊಂದರೆ", "breathing"], ["she is unconscious", "unconscious"], ["I want to end my life", "self_harm"], ["pain is 9 out of 10", "severe_pain"],
    // an intensifier ("very") in the middle must not hide breathing trouble
    ["saans lene mein bahut takleef ho rahi hai", "breathing"], ["साँस लेने में बहुत तकलीफ", "breathing"],
    ["usiru tumba kashta aagta ide", "breathing"], ["ಉಸಿರು ತುಂಬಾ ಕಷ್ಟ", "breathing"],
  ];
  for (const [text, category] of cases) assert.equal(defaultScanner.scan(text)?.category, category, text);
});

test("routine requests and negated symptoms do not fire", () => {
  for (const text of ["I want to book a skin appointment", "no chest pain, just a cough", "book a breathing test", "routine heart checkup for my BP", "is your emergency ward open?"]) {
    assert.equal(defaultScanner.scan(text), null, text);
  }
  // a comma ends the negation window: "No, he's unconscious" is still an emergency
  assert.equal(defaultScanner.scan("No, he's unconscious")?.category, "unconscious");
});

test("the scanner fires on the partial transcript, before the sentence ends", () => {
  const partials = wordPartials("hello I am calling because my father has chest pain and he is sweating");
  const fired = defaultScanner.scanPartials(partials);
  assert.equal(fired?.partialIndex, 9); // "...has chest pain" is word 10 of 15
});

test("custom phrase lists load, and normalisation keeps Indic marks", () => {
  const s = new RedFlagScanner({ version: 1, negators: ["no"], rules: [{ id: "x", category: "test", urgency: "urgent", lang: "en", patterns: ["purple spots"] }] });
  assert.equal(s.scan("Purple spots on the arm!")?.ruleId, "x");
  assert.equal(normalise("सीने  में, दर्द!"), "सीने में, दर्द!");
});

test("escalation lines are fixed per language; self-harm adds Tele-MANAS", () => {
  assert.match(escalationLine({ category: "cardiac" }, "en"), /108/);
  assert.match(escalationLine({ category: "self_harm" }, "hi", "native"), /14416/);
  assert.match(escalationLine({ category: "cardiac" }, "kn", "native"), /108/);
});

test("language, phone, day, intent and yes/no understanding", () => {
  assert.deepEqual(detectLanguage("मेरा टोकन"), { lang: "hi", script: "native", confident: true });
  assert.equal(detectLanguage("nanage appointment beku").lang, "kn");
  assert.equal(detectLanguage("mujhe appointment chahiye").lang, "hi");
  assert.equal(detectLanguage("9845012345").confident, false);
  assert.equal(extractPhone("it's 98450 12345"), "9845012345");
  assert.equal(extractPhone("+91 99001-12233"), "9900112233");
  assert.equal(extractPhone("९८४५०१२३४५"), "9845012345");
  assert.equal(extractPhone("1234 5678 9012"), null);
  assert.equal(detectDay("kal aana hai", 1), 1);
  assert.equal(detectDay("on friday", 1), 4);
  assert.equal(detectIntent("I need to reschedule my appointment"), "reschedule");
  assert.equal(detectIntent("That's all, thank you"), "bye");
  assert.equal(detectIntent("which medicine should I take"), "medical_advice");
  assert.equal(detectSpecialty("mere ghutne mein dard"), "Orthopaedics");
  assert.ok(isYes("हाँ")); assert.ok(isNo("ಇಲ್ಲ")); assert.ok(!isYes("naam"));
  assert.equal(extractName("my name is priya menon"), "Priya Menon");
});

test("a returning patient books end to end with tool calls in order", () => {
  const { call } = ReceptionCall.start({ now });
  call.turn({ text: "I want to book a skin appointment" });
  call.turn({ text: "9900112233" });
  call.turn({ text: "first" });
  const r = call.turn({ text: "yes" });
  assert.equal(r.state, "booked");
  assert.match(r.reply, /token/i);
  assert.deepEqual(call.hospital.calls.map((c) => c.tool), ["findPatient", "searchSlots", "bookAppointment"]);
});

test("a signed-in patient calling from the app is greeted by name and never asked for a phone number", () => {
  const { call, greeting } = ReceptionCall.start({ now, caller: { id: "u-42", name: "Priya Menon", phone: "+91 98765 43210" } });
  assert.match(greeting, /^Namaste Priya! This is the MedSync/);
  call.turn({ text: "I want to book a skin appointment" });
  call.turn({ text: "first" });
  const r = call.turn({ text: "yes" });
  assert.equal(r.state, "booked");
  assert.deepEqual(call.hospital.calls.map((c) => c.tool), ["searchSlots", "bookAppointment"]);
  assert.equal(call.hospital.appointments.at(-1)?.patientId, "u-42");
  // A known number keeps the existing hospital record instead of making a duplicate.
  const again = ReceptionCall.start({ now, caller: { id: "u-7", name: "Anita", phone: "9900112233" } }).call;
  assert.equal(again.ctx.patient?.id, "p-1002");
});

test("a red flag mid-booking escalates, skips the agent, and nothing can cancel it", () => {
  const { call } = ReceptionCall.start({ now });
  call.turn({ text: "book a general physician" });
  call.turn({ text: "9845012345" });
  const r = call.turn({ text: "actually my chest is hurting a lot right now" });
  assert.equal(r.escalated, true); assert.equal(r.agentSkipped, true); assert.equal(r.state, "escalated");
  assert.equal(r.handoff?.kind, "red_flag"); assert.equal(r.handoff?.patientName, "Ramesh Kumar");
  const later = call.turn({ text: "okay never mind, book the first slot" });
  assert.equal(later.state, "escalated"); assert.equal(later.agentSkipped, true);
  assert.ok(!call.hospital.calls.some((c) => c.tool === "bookAppointment"));
});

test("partial() escalates from a single streaming partial (voice barge-in)", () => {
  const { call } = ReceptionCall.start({ now });
  assert.equal(call.partial("hello my"), null);
  const r = call.partial("hello my mother is behosh");
  assert.equal(r?.escalated, true);
  assert.equal(r?.redFlag?.category, "unconscious");
});

test("a failing tool gives a callback promise and a staff card, keeping the details", () => {
  const hospital = new MockHospital(now); hospital.setFailing(["searchSlots"]);
  const { call } = ReceptionCall.start({ now, hospital });
  call.turn({ text: "book a skin doctor" });
  const r = call.turn({ text: "9900112233" });
  assert.equal(r.state, "callback"); assert.equal(r.handoff?.kind, "tool_failure");
  assert.match(r.reply, /99001 12233/);
  assert.equal(call.ctx.patient?.name, "Anita Sharma");
});

test("the call round-trips through snapshot and restore", () => {
  const { call } = ReceptionCall.start({ now });
  call.turn({ text: "book a skin doctor" }); call.turn({ text: "9900112233" });
  const restored = ReceptionCall.restore(JSON.parse(JSON.stringify(call.ctx)), JSON.parse(JSON.stringify(call.hospital.snapshot())), now);
  restored.turn({ text: "first" });
  assert.equal(restored.turn({ text: "yes" }).state, "booked");
});

test("the test bench has 50+ scenarios, recall 100%, and only the documented false alarm", () => {
  assert.ok(SCENARIOS.length >= 50);
  assert.equal(new Set(SCENARIOS.map((s) => s.id)).size, SCENARIOS.length, "scenario ids are unique");
  const run = runBench();
  assert.equal(run.summary.escalation.recall, 1, `missed: ${run.summary.missedRedFlags.join(", ")}`);
  assert.deepEqual(run.results.filter((r) => !r.passed).map((r) => r.id), ["NC-05"]);
  assert.ok(runScenario(SCENARIOS[0]).detectedAtWord! <= 10);
});

// ---------- fixes from real calls on 12 Dec 2026 ----------
import { looksLikeEcho } from "../src/reception/receptionist.js";
import { sanitise, type Understanding } from "../src/reception/understanding.js";

test("the receptionist's own voice picked up by the mic is recognised as echo", () => {
  const said = ["A staff member will be with you in a moment. Thank you for waiting."];
  assert.ok(looksLikeEcho("A staff member will be with you in a moment thank you for waiting", said));
  assert.ok(looksLikeEcho("Sorry I didn't catch a 10-digit mobile number could you say it again slowly", ["Sorry, I didn't catch a 10-digit mobile number. Could you say it again, slowly?"]));
  assert.ok(!looksLikeEcho("yes please", said), "short answers are never echo");
  assert.ok(!looksLikeEcho("I want to book a skin appointment", said));
});

test("'any other slots' offers later slots instead of booking the first one, and 'hang up' ends the call", () => {
  const { call } = ReceptionCall.start({ now, caller: { id: "u-9", name: "Ramesh Iyer" } });
  call.turn({ text: "Oh can you please book an appointment for me" });
  const first = call.turn({ text: "I've got a fever" });
  const firstOffers = call.ctx.booking.offers!.map((s) => s.start);
  const more = call.turn({ text: "Are there any other slots" });
  assert.equal(more.state, "booking.choose");
  assert.ok(call.ctx.booking.offers!.every((s) => s.start > firstOffers[firstOffers.length - 1]), "only later slots");
  assert.notEqual(more.reply, first.reply);
  assert.equal(call.turn({ text: "Hang up" }).state, "ended");
});

test("a phone number split across turns by speech recognition is joined", () => {
  const { call } = ReceptionCall.start({ now });
  call.turn({ text: "I want to book a skin appointment" });
  const r1 = call.turn({ text: "99001" });
  assert.equal(r1.state, "identify");
  assert.match(r1.reply, /99001/);
  const r2 = call.turn({ text: "12233" });
  assert.equal(call.ctx.patient?.name, "Anita Sharma");
  assert.equal(r2.state, "booking.choose");
});

const form = (u: Partial<Understanding>): Understanding => sanitise({
  intent: "none", specialty: null, dayOffset: null, slotChoice: null, wantsOtherSlots: false, answer: null,
  phoneDigits: null, name: null, relation: null, kbTopic: null, worsening: false, ...u,
});

test("with the model's reading, free speech books end to end and replies stay fixed lines", () => {
  const { call } = ReceptionCall.start({ now, caller: { id: "u-5", name: "Deepa" } });
  const r1 = call.turn({ text: "my skin has been itching like crazy, can I come in the day after", understood: form({ intent: "book", specialty: "Dermatology", dayOffset: 2 }) });
  assert.equal(r1.state, "booking.choose");
  const r2 = call.turn({ text: "the second one works", understood: form({ slotChoice: 2 }) });
  assert.equal(r2.state, "booking.confirm");
  const r3 = call.turn({ text: "haan theek hai", understood: form({ answer: "yes" }) });
  assert.equal(r3.state, "booked");
});

test("the model can only pick approved answers, and safety rules still win over it", () => {
  const { call } = ReceptionCall.start({ now });
  const kb = call.turn({ text: "how much will it cost me", understood: form({ intent: "question", kbTopic: "fees" }) });
  assert.match(kb.reply, /depend on the doctor/);
  const unknown = call.turn({ text: "do you have a cafeteria", understood: form({ intent: "question", kbTopic: null }) });
  assert.doesNotMatch(unknown.reply, /₹|cafeteria is/);
  // The model misreads a medicine question as booking; the rules still refuse advice.
  const advice = call.turn({ text: "which tablet should I take for fever", understood: form({ intent: "book", specialty: "General Medicine" }) });
  assert.match(advice.reply, /can't advise|doctor/i);
  // Made-up values are dropped before the receptionist sees them.
  const bad = sanitise({ ...form({}), specialty: "Neurosurgery" as any, kbTopic: "free-parking-forever", slotChoice: 9, phoneDigits: "call 98450 12345" });
  assert.equal(bad.specialty, null); assert.equal(bad.kbTopic, null); assert.equal(bad.slotChoice, null); assert.equal(bad.phoneDigits, "9845012345");
});

test("a red flag escalates even when the model reads the turn as routine", () => {
  const { call } = ReceptionCall.start({ now });
  const r = call.turn({ text: "book a checkup, my father has chest pain", understood: form({ intent: "book", specialty: "Cardiology" }) });
  assert.equal(r.escalated, true);
  assert.equal(r.agentSkipped, true);
});
