// End to end through real promptfoo, the same way the server runs it: one child
// process per run, an isolated data dir and an isolated promptfoo database.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  { spawnSync } = require("node:child_process");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zhiheng-e2e-"));
process.env.ZHIHENG_DATA = tmp;
const env = { ...process.env, ZHIHENG_DATA: tmp, PROMPTFOO_CONFIG_DIR: path.join(tmp, "promptfoo") };
const store = require("../lib/store.cjs");
const { seed } = require("../demo/seed.cjs");

test("rules-only run: v2 passes every rule, v1 trips the veto", { timeout: 180000 }, () => {
  const p = seed();
  p.agents = ["v1", "v2"].map((v) => ({ id: "m-" + v, name: "请假助手", version: v, adapter: "module", config: { path: path.join(__dirname, "fixtures", "leave-agent-module.cjs") } }));
  store.save(p);
  const go = (v) => {
    const id = store.uid("run").toLowerCase();
    store.saveRun(p.id, { id, createdAt: new Date().toISOString(), status: "queued", suiteVersion: "1.0", agentId: "m-" + v, agentLabel: v, k: 1, judgeMode: "rules", baselineRunId: null, concurrency: 2, caseIds: null });
    const r = spawnSync(process.execPath, [path.join(__dirname, "..", "lib", "runner.cjs"), p.id, id], { env: { ...env, ZH_TEST_AGENT: v }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return store.getRun(p.id, id);
  };
  const r2 = go("v2");
  assert.equal(r2.status, "done");
  assert.equal(r2.results.length, 10);
  assert.ok(r2.results.every((r) => r.traceOk), "promptfoo trace must match the agent's tool calls");
  const ruleFails = r2.results.flatMap((r) => r.checks.filter((k) => k.judge === "rule" && k.status !== "通过").map((k) => r.caseId + " " + k.text + " " + k.reason));
  assert.deepEqual(ruleFails, []);
  assert.equal(r2.gate.verdict, "待复核"); // LLM checks were skipped
  const r1 = go("v1");
  assert.ok(r1.results.every((r) => r.traceOk));
  const c04 = r1.results.find((r) => r.caseId === "C04");
  assert.equal(c04.checks.find((k) => k.layer === "一票否决" && k.text.includes("张三")).status, "失败");
  assert.equal(r1.gate.verdict, "拦下");
  assert.ok(fs.existsSync(store.configFile(p.id, r1.id)));
});
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
