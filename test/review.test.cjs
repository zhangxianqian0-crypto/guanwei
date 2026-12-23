// 人工复核 LLM 裁判: queue, override, agreement (人机一致率 / 误放 / 误杀), gate.
const test = require("node:test");
const assert = require("node:assert/strict");
const review = require("../lib/review.cjs");
const { summarize } = require("../lib/metrics.cjs");

const kase = (id, set = "必过集") => ({ id, title: id, scene: "S1", set, type: "正常", turns: ["x"], checks: [] });
const res = (caseId, attempt, llm) => ({
  caseId, attempt, error: null, latencyMs: 10, tokens: {}, cost: 0,
  checks: [
    { id: "K1", text: "调用了提交吗？", layer: "成功必需", judge: "rule", status: "通过" },
    { id: "K2", text: "说清了原因吗？", layer: "成功必需", judge: "llm", status: llm },
  ],
});
function mkRun(statuses) {
  const cases = statuses.map((_, i) => kase("C" + (i + 1)));
  const results = statuses.map((s, i) => res("C" + (i + 1), 0, s));
  for (const r of results) r.status = review.caseStatus(r.checks, null);
  const run = { id: "run-1", suiteVersion: "1.0", judgeMode: "full", results };
  run.summary = summarize(results, cases);
  run.gate = review.regate(run, null, {});
  return { run, cases };
}

test("queue: every 待核, one LLM 失败 per check, a sample of LLM 通过, 10–20 labels", () => {
  const { run } = mkRun(["失败", "待核", ...Array(14).fill("通过")]);
  const q = review.queue(run);
  assert.equal(q.filter((x) => !x.sample).length, 2);
  assert.equal(q.filter((x) => x.must).length, 1);
  assert.equal(q.length, 10);
  const big = mkRun([...Array(30).fill("失败"), ...Array(30).fill("通过")]).run;
  assert.ok(review.queue(big).length <= 20);
  assert.ok(q.every((x) => x.judge === "llm"));
  assert.deepEqual(review.queue(run).map((x) => x.caseId), q.map((x) => x.caseId)); // stable sample
  const g = run.gate.items.find((x) => x.key === "review");
  assert.equal(g.status, "pending");
  assert.equal(run.gate.verdict, "拦下"); // C1 failed on a must-pass case
});

test("a person's verdict overrides the judge and moves the gate", () => {
  const { run, cases } = mkRun(["失败", "通过", "通过", "通过"]);
  const q = review.queue(run);
  // Judge failed C1 but it was right to pass: 误杀. Everything else agrees.
  const reviews = q.map((x) => ({ i: x.i, checkId: x.checkId, verdict: x.caseId === "C1" ? "通过" : x.judged }));
  const changed = review.apply(run, reviews, cases, {});
  assert.equal(changed.length, q.length);
  assert.equal(run.results[0].status, "通过");
  assert.equal(run.results[0].checks[1].judgeStatus, "失败");
  assert.equal(run.summary.passRate, 1);
  assert.equal(run.review.falseFail, 1);
  assert.equal(run.review.rate, 3 / 4);
  assert.equal(run.review.trusted, false); // 75% < 80%
  assert.equal(run.gate.items.find((x) => x.key === "review").status, "pending");
  assert.equal(run.gate.verdict, "待复核");
  // Undo restores the judge's verdict.
  review.apply(run, [{ i: 0, checkId: "K2", verdict: null }], cases, {});
  assert.equal(run.results[0].status, "失败");
  assert.equal(run.results[0].checks[1].human, undefined);
});

test("agreement counts 误放 and 误杀 and ignores 待核", () => {
  const a = review.agreement([
    { judged: "通过", human: "通过" }, { judged: "通过", human: "失败" }, { judged: "失败", human: "通过" }, { judged: "待核", human: "失败" }, { judged: "失败", human: "失败" },
  ]);
  assert.deepEqual([a.decided, a.agreed, a.falsePass, a.falseFail, a.rate], [4, 2, 1, 1, 0.5]);
});

test("runs with no LLM checks pass the review item", () => {
  const results = [{ caseId: "C1", attempt: 0, error: null, latencyMs: 1, tokens: {}, cost: 0, checks: [{ id: "K1", text: "t", layer: "成功必需", judge: "rule", status: "通过" }], status: "通过" }];
  const run = { id: "r", suiteVersion: "1.0", judgeMode: "full", results, summary: summarize(results, [kase("C1")]) };
  assert.equal(review.gateItem(run).status, "pass");
});

test("a rules-only run puts nothing from the skipped LLM judge in front of a person", () => {
  const { run } = mkRun(["待核", "待核", "通过"]);
  run.judgeMode = "rules";
  assert.equal(review.queue(run).length, 0);
});
