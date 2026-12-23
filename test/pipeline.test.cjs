// Pipeline stage machine without model calls (consent off, so nothing auto-starts).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zhiheng-pipe-"));
process.env.ZHIHENG_DATA = tmp;
const store = require("../lib/store.cjs");
const pipeline = require("../lib/pipeline.cjs");
const { seed } = require("../demo/seed.cjs");

test("stages block until their content meets the standard, then advance", () => {
  const demo = seed();
  const p = store.create({ name: "流水线测试" });
  p.prd = demo.prd;
  p.analysis = { ...demo.analysis, confirmed: {} };
  p.draft = { cases: structuredClone(demo.draft.cases) };
  p.agents = demo.agents;
  store.save(p);
  assert.equal(store.get(p.id).pipeline.consent, false);
  pipeline.confirm(p.id, "import");
  pipeline.confirm(p.id, "analyze");
  assert.deepEqual(store.get(p.id).analysis.confirmed, { metrics: true, scenes: true, flows: true });
  assert.equal(pipeline.running(p.id), null); // consent off: no AI started

  // A case with an empty input blocks the 出题 stage and is reported by id.
  const f = store.get(p.id);
  f.draft.cases[0].turns = [""];
  store.save(f);
  assert.throws(() => pipeline.confirm(p.id, "cases"), (e) => e.blockers.some((b) => b.id === "C01"));
  const g = store.get(p.id);
  g.draft.cases[0].turns = ["帮我请明天下午半天年假，家里有点事，直接提交。"];
  // Missing checks only matter at the 出标准 stage.
  g.draft.cases[1].checks = [];
  store.save(g);
  pipeline.confirm(p.id, "cases");
  assert.throws(() => pipeline.confirm(p.id, "checks"), (e) => e.blockers.some((b) => b.id === "C02"));
  const h = store.get(p.id);
  h.draft.cases[1].checks = structuredClone(demo.draft.cases[1].checks);
  store.save(h);
  pipeline.confirm(p.id, "checks");

  // Evaluation freezes the draft into a version and hands off to the runner.
  let started = null;
  const run = pipeline.startEvaluation(p.id, { agentId: "leave-v2", k: 2 }, (proj, input) => (started = { id: "run-20261217-abcdef", ...input }));
  assert.equal(started.suiteVersion, "1.0");
  assert.equal(started.k, 2);
  const after = store.get(p.id);
  assert.equal(after.versions.length, 1);
  assert.match(after.versions[0].note, /第一版/);
  assert.equal(after.pipeline.run.state, "running");
  pipeline.onRunFinished(p.id, run.id, "done");
  assert.equal(store.get(p.id).pipeline.report.state, "review");
});
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("AI 补全 plan: empty question → content; incomplete or flagged checks → checks", () => {
  const { seed } = require("../demo/seed.cjs");
  const demo = seed();
  const p = store.create({ name: "补全测试" });
  p.analysis = demo.analysis;
  p.draft = { cases: structuredClone(demo.draft.cases) };
  p.draft.cases[0].turns = [""];
  p.draft.cases[1].checks = [];
  p.draft.cases[2].review = true;
  p.draft.cases[3].checks = p.draft.cases[3].checks.slice(0, 1).map((k) => ({ ...k, layer: "质量诊断" }));
  store.save(p);
  const a = pipeline.fixPlan(store.get(p.id), false);
  assert.deepEqual(a, { content: [p.draft.cases[0].id], checks: [] });
  const b = pipeline.fixPlan(store.get(p.id), true);
  assert.deepEqual(b.content, [p.draft.cases[0].id]);
  assert.deepEqual(b.checks.sort(), [0, 1, 2, 3].map((i) => p.draft.cases[i].id).sort());
  assert.throws(() => pipeline.startFix(p.id), /允许/); // consent off: no model call
});
