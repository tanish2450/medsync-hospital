import { test } from "node:test";
import assert from "node:assert/strict";
import { agentTurn, setAgentChatForTests, unsupported } from "../src/lib/agent.js";
import { ReceptionCall } from "../src/reception/receptionist.js";

const now = new Date("2026-12-14T04:30:00Z");
const patient = { id: "u-1", name: "Deepa Rao" };
/** A tool call the scripted model makes, in Sarvam's OpenAI-style shape. */
const call_ = (id: string, name: string, args: unknown) => ({ id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } });
type Step = { text?: string; tools?: ReturnType<typeof call_>[] };
/** A stand-in for the model that answers with a scripted list of steps, one per request. */
function scripted(...steps: Step[]) {
  const requests: any[] = [];
  setAgentChatForTests(async (req) => {
    requests.push(structuredClone(req));
    const s = steps.shift();
    if (!s) throw new Error("script ran out");
    return { message: { role: "assistant", content: s.text ?? null, ...(s.tools ? { tool_calls: s.tools } : {}) }, finish: s.tools ? "tool_calls" : "stop" };
  });
  return requests;
}
const start = () => ReceptionCall.start({ now: () => now, caller: { id: patient.id, name: patient.name, phone: "9876543210" } }).call;

test("a hospital question is answered from the approved info tool, with the fact allowed in the reply", async () => {
  const call = start();
  const reqs = scripted(
    { tools: [call_("t1", "hospital_info", { topic: "visiting" })] },
    { text: "Ward visiting hours are 4 pm to 7 pm, one visitor at a time." },
  );
  const r = await agentTurn(call, "when can I visit my father in the ward", patient, now);
  assert.match(r!.reply, /4 pm to 7 pm/);
  assert.equal(call.ctx.state, "info");
  assert.deepEqual(r!.toolCalls, [{ tool: "hospital_info", ok: true }]);
  // History is append-only: user, assistant (tool call), tool results, assistant (answer).
  assert.equal((call.ctx.agent!.messages as any[]).length, 4);
  assert.equal(reqs[0].messages[0].role, "system");
  assert.match(reqs[0].messages[1].content, /Deepa Rao/);
  assert.deepEqual(call.ctx.transcript.map((l) => l.role), ["agent", "caller", "agent"]);
});

test("a reply naming a doctor or price no tool returned is not spoken", async () => {
  const call = start();
  scripted({ text: "Dr. Sharma can see you Monday for ₹300." });
  const r = await agentTurn(call, "book me a skin doctor", patient, now);
  assert.doesNotMatch(r!.reply, /Sharma|300/);
  assert.ok(call.ctx.events.some((e) => e.detail.startsWith("agent reply withheld")));
  assert.equal(unsupported("Dr. Meera Iyer at 10", ['{"name":"Dr. Meera Iyer"}']), null);
  assert.match(unsupported("That costs 800 rupees", ['{"fee_rupees":500}'])!, /800/);
});

test("booking a slot that find_slots never returned is refused before touching the database", async () => {
  const call = start();
  scripted(
    { tools: [call_("t1", "book_appointment", { doctor_id: "d-1", slot_start: "2026-12-15T10:00:00+05:30", reason: null })] },
    { text: "Let me check the real times first." },
  );
  const r = await agentTurn(call, "book Tuesday 10 am", patient, now);
  assert.deepEqual(r!.toolCalls, [{ tool: "book_appointment", ok: false }]);
  const result = (call.ctx.agent!.messages as any[])[2];
  assert.equal(result.role, "tool");
  assert.match(result.content, /not returned by find_slots/);
});

test("the agent can escalate an unwell caller; the reply is the fixed nurse line", async () => {
  const call = start();
  scripted(
    { tools: [call_("t1", "transfer_to_staff", { reason: "Caller feels faint and confused", urgent: true })] },
    { text: "Okay." },
  );
  const r = await agentTurn(call, "I feel very strange and dizzy", patient, now);
  assert.equal(r!.escalated, true);
  assert.equal(call.ctx.state, "escalated");
  assert.match(r!.reply, /nurse/);
  assert.equal(call.ctx.handoffs[0].kind, "agent_escalation");
});

test("if the model fails, the turn returns null and leaves no half-finished history", async () => {
  const call = start();
  scripted({ tools: [call_("t1", "hospital_info", { topic: "parking" })] }); // then the script runs out
  const r = await agentTurn(call, "where do I park", patient, now);
  assert.equal(r, null);
  assert.equal((call.ctx.agent!.messages as any[]).length, 0);
  assert.deepEqual(call.ctx.transcript.map((l) => l.role), ["agent"], "the caller line is left for the rules to record");
});

test("malformed tool arguments are reported back to the model instead of crashing the call", async () => {
  const call = start();
  scripted(
    { tools: [{ id: "t1", type: "function", function: { name: "hospital_info", arguments: "{topic: fees" } }] },
    { text: "Sorry, one moment. What would you like to know?" },
  );
  const r = await agentTurn(call, "fees?", patient, now);
  assert.deepEqual(r!.toolCalls, [{ tool: "hospital_info", ok: false }]);
  assert.match((call.ctx.agent!.messages as any[])[2].content, /not valid JSON/);
});
