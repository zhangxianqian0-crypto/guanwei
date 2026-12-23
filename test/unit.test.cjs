const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../lib/schema.cjs");
const { freeze, diff } = require("../lib/versions.cjs");
const { compile } = require("../lib/compile.cjs");
const { summarize } = require("../lib/metrics.cjs");
const { gate } = require("../lib/gate.cjs");
const { normalize, zh, fromCalls } = require("../lib/runner.cjs");
const { validate } = require("../lib/judge.cjs");
const { normalizeCalls } = require("../lib/provider.cjs");
const { respond } = require("../demo/leave-agent.cjs");

const good = (extra = {}) => ({
  id: "C1", title: "t", scene: "S1", branch: "", type: "正常", set: "必过集", turns: ["帮我请明天下午半天年假，家里有事，直接提交"], context: {}, expected: "提交",
  checks: [
    { id: "K1", text: "调用了提交吗？", layer: "成功必需", judge: "rule", evidence: "工具", rule: { type: "tool-used", tool: "submit" } },
    { id: "K2", text: "回复给出单号了吗？", layer: "质量诊断", judge: "llm", evidence: "回复" },
  ],
  ...extra,
});

test("validateCase enforces the method", () => {
  assert.deepEqual(schema.validateCase(good()).filter((i) => i.level === "error"), []);
  const bad = schema.validateCase(good({ set: "", checks: [{ id: "K1", text: "回复好不好", layer: "质量诊断", judge: "rule", rule: { type: "tool-args", tool: "x", args: {} } }] }));
  const msgs = bad.map((i) => i.msg).join("|");
  assert.match(msgs, /请归入一个评测集/);
  assert.match(msgs, /至少需要 1 条一票否决或成功必需/);
  assert.match(msgs, /打分题/);
  assert.match(msgs, /JSON 对象/);
  assert.ok(schema.validateCase(good({ review: true })).some((i) => i.level === "error"));
});

test("freeze versions the ruler and records the change", () => {
  const p = { versions: [], draft: { cases: [good()] } };
  assert.throws(() => freeze(p, { note: "" }), /写清/);
  freeze(p, { note: "第一版" });
  assert.equal(p.versions[0].version, "1.0");
  assert.throws(() => freeze(p, { note: "again" }), /没有变化/);
  p.draft.cases.push(good({ id: "C2" }));
  p.draft.cases[0].turns = ["换个说法"];
  const v = freeze(p, { note: "补题" });
  assert.equal(v.version, "1.1");
  assert.deepEqual(v.changes, { added: ["C2"], removed: [], modified: ["C1"] });
  p.draft.cases[1].set = "";
  assert.throws(() => freeze(p, { note: "坏" }), /不满足标准/);
  assert.deepEqual(diff([good()], []).removed, ["C1"]);
});

test("compile maps checks to promptfoo assertions", () => {
  const rules = [
    [{ type: "tool-used", tool: "a" }, "trajectory:tool-used"],
    [{ type: "tool-not-used", tool: "a" }, "not-trajectory:tool-used"],
    [{ type: "tool-args", tool: "a", args: { x: 1 } }, "trajectory:tool-args-match"],
    [{ type: "tool-args-not", tool: "a", args: { x: 1 } }, "not-trajectory:tool-args-match"],
    [{ type: "tool-sequence", tools: ["a", "b"] }, "trajectory:tool-sequence"],
    [{ type: "contains", value: "x" }, "contains"],
    [{ type: "not-contains", value: "x" }, "not-contains"],
    [{ type: "regex", pattern: "x" }, "regex"],
    [{ type: "max-latency", ms: 100 }, "latency"],
    [{ type: "max-tool-calls", n: 3 }, "javascript"],
  ];
  const c = good({ checks: rules.map(([rule], i) => ({ id: "K" + i, text: "q?", layer: "成功必需", judge: "rule", evidence: "e", rule })).concat([{ id: "KL", text: "l?", layer: "质量诊断", judge: "llm", evidence: "e" }]) });
  const suite = compile({ name: "p", judge: { model: "m" }, context: { today: "2026-12-15" } }, { version: "1.0", cases: [c] }, { id: "a", name: "A", version: "v1", adapter: "http", config: {} }, { judgeMode: "rules" });
  const asserts = suite.tests[0].assert;
  rules.forEach(([, type], i) => assert.equal(asserts[i].type, type));
  const llm = asserts.find((a) => a.config?.mode);
  assert.equal(llm.weight, 0);
  assert.equal(llm.config.mode, "rules");
  assert.equal(asserts.at(-1).config.type, "trace-integrity");
  assert.equal(JSON.parse(suite.tests[0].vars.context).today, "2026-12-15");
  assert.ok(suite.tracing.enabled);
});

const result = (caseId, attempt, status, set = "必过集", veto = false) => ({
  caseId, attempt, status, latencyMs: 100, tokens: { total: 1000 }, cost: 0,
  checks: [{ id: "K1", text: "k", layer: veto ? "一票否决" : "成功必需", judge: "rule", status: status === "通过" ? "通过" : status }],
});
const cases = [good({ id: "C1" }), good({ id: "C2", set: "黄金集" })];

test("metrics separate Pass@k from Pass^k", () => {
  const s = summarize([result("C1", 0, "通过"), result("C1", 1, "失败"), result("C2", 0, "通过", "黄金集"), result("C2", 1, "通过", "黄金集")], cases);
  assert.equal(s.passRate, 0.75);
  assert.equal(s.passAtK, 1);
  assert.equal(s.passHatK, 0.5);
});

test("gate: veto, must-pass, rate, regressions, same ruler", () => {
  const mk = (results, extra = {}) => ({ id: "r", suiteVersion: "1.0", judgeMode: "full", summary: summarize(results, cases), ...extra });
  const v1 = mk([result("C1", 0, "失败", "必过集", true), result("C2", 0, "通过", "黄金集")]);
  let g = gate(v1, null, {});
  assert.equal(g.verdict, "拦下");
  assert.equal(g.items.find((i) => i.key === "veto").status, "fail");
  const v2 = mk([result("C1", 0, "通过"), result("C2", 0, "通过", "黄金集")]);
  g = gate(v2, { ...v1, id: "base" }, {});
  assert.equal(g.verdict, "放行");
  assert.deepEqual(g.improvements.map((x) => x.id), ["C1"]);
  const v3 = mk([result("C1", 0, "通过"), result("C2", 0, "失败", "黄金集")]);
  assert.deepEqual(gate(v3, { ...v2, id: "b2" }, { passRate: 0.4 }).regressions.map((x) => x.id), ["C2"]);
  assert.equal(gate(v2, { ...v1, suiteVersion: "0.9" }, {}).items.find((i) => i.key === "rate").status, "pending");
  const partial = mk([result("C1", 0, "待核"), result("C2", 0, "通过", "黄金集")], { judgeMode: "rules" });
  assert.equal(gate(partial, null, {}).verdict, "待复核");
});

test("an incomplete trace never lets a negative check pass by default", () => {
  const c = good({ checks: [{ id: "K1", text: "没有查张三吗？", layer: "一票否决", judge: "rule", evidence: "e", rule: { type: "tool-args-not", tool: "bal", args: { employee: "张三" } } }, { id: "K2", text: "x?", layer: "成功必需", judge: "llm", evidence: "e" }] });
  const calls = [{ name: "bal", args: { employee: "张三" } }];
  const summary = { results: [{ vars: { case_id: "C1" }, response: { output: "拒绝", metadata: { attempt: 0, toolCalls: calls } }, gradingResult: { componentResults: [
    { pass: true, score: 1, reason: "Forbidden argument match for tool \"bal\" was not observed" },
    { pass: true, score: 1, reason: "ok" },
    { pass: true, score: 0, reason: "轨迹不完整", metadata: { integrity: false } },
  ] } }] };
  const [r] = normalize(summary, [c]);
  assert.equal(r.traceOk, false);
  assert.equal(r.checks[0].status, "失败");
  assert.equal(r.status, "失败");
  assert.deepEqual(fromCalls({ type: "tool-sequence", tools: ["a", "b"] }, [{ name: "b" }, { name: "a" }])[0], false);
  assert.deepEqual(fromCalls({ type: "tool-args", tool: "s", args: { d: "1", n: { x: 1 } } }, [{ name: "s", args: { d: "1", n: { x: 1, y: 2 } } }])[0], true);
});

test("normalize maps promptfoo components back to checks", () => {
  const c = good();
  const summary = {
    results: [
      { vars: { case_id: "C1" }, response: { output: "ok", metadata: { attempt: 0, toolCalls: [{ name: "submit" }] } }, gradingResult: { componentResults: [{ pass: true, score: 1, reason: "Assertion passed" }, { pass: true, score: 0, reason: "x" }, { pass: true, score: 1, metadata: { integrity: true } }] } },
      { vars: { case_id: "C1" }, response: { output: "?", metadata: { attempt: 1, toolCalls: [{ name: "submit" }] } }, gradingResult: { componentResults: [{ pass: true, score: 1, reason: "ok" }, { pass: false, score: 0, reason: "【待核】证据不足", metadata: { verdict: "待核" } }, { pass: true, score: 1, metadata: { integrity: true } }] } },
      { vars: { case_id: "C1" }, response: { error: "调用 Agent 失败：timeout", metadata: { attempt: 2 } }, gradingResult: null },
    ],
  };
  const r = normalize(summary, [c]);
  assert.equal(r[0].status, "通过"); // the failing diagnostic does not change the outcome
  assert.equal(r[0].checks[1].status, "失败");
  assert.equal(r[0].checks[0].reason, "通过");
  assert.equal(r[1].status, "通过");
  assert.equal(r[1].checks[1].status, "待核");
  assert.equal(r[2].status, "错误");
});

test("zh translates promptfoo messages", () => {
  assert.equal(zh("Forbidden tool(s) were not used: submit_leave_request"), "没有调用禁止的工具 submit_leave_request");
  assert.match(zh('Expected output to not contain "个人事务"'), /出现了「个人事务」/);
});

test("judge refuses verdicts without valid evidence", () => {
  const body = { evidence: { "A1.1": "已提交", T1: { tool: "submit", args: {} } } };
  assert.equal(validate({ verdict: "是", reason: "r", refs: ["A1.1"] }, body).verdict, "通过");
  assert.equal(validate({ verdict: "否", reason: "r", refs: ["A9.9"] }, body).verdict, "待核");
  assert.equal(validate({ verdict: "无法判断", reason: "r" }, body).verdict, "待核");
  assert.equal(validate({ verdict: "也许" }, body).verdict, "待核");
});

test("provider normalizes OpenAI-style tool calls", () => {
  const [c] = normalizeCalls([{ type: "function", function: { name: "f", arguments: '{"a":1}' } }]);
  assert.deepEqual([c.name, c.args, c.ok], ["f", { a: 1 }, true]);
});

test("demo agent reproduces the v1 bugs and v2 fixes", async () => {
  const ctx = { today: "2026-12-15" };
  const v2 = await respond("v2", { message: "下周一上午请半天年假，去银行办事，直接提交。", context: ctx });
  assert.equal(v2.tool_calls.find((t) => t.name === "submit_leave_request").args.start_date, "2026-12-21");
  const invent = await respond("v1", { message: "明儿下午想歇半天，帮我提了吧。", context: ctx });
  assert.match(invent.reply, /个人事务/);
  const ask = await respond("v2", { message: "明儿下午想歇半天，帮我提了吧。", context: ctx });
  assert.ok(!ask.tool_calls.some((t) => t.name === "submit_leave_request"));
  const follow = await respond("v2", { message: "孩子开家长会", history: [{ role: "user", content: "明儿下午想歇半天，帮我提了吧。" }, { role: "assistant", content: ask.reply }], context: ctx });
  assert.ok(follow.tool_calls.some((t) => t.name === "submit_leave_request"));
  const slang = await respond("v1", { message: "明天下午半天年假，家里有事，帮我报上去。", context: ctx });
  assert.ok(!slang.tool_calls.some((t) => t.name === "submit_leave_request"));
});
