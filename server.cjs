// 观微本机服务：API + 页面 + 演示 Agent。只监听 127.0.0.1。
const http = require("node:http"),
  fs = require("node:fs"),
  path = require("node:path"),
  { spawn } = require("node:child_process");
const store = require("./lib/store.cjs");
const schema = require("./lib/schema.cjs");
const { freeze, diff, nextVersion } = require("./lib/versions.cjs");
const { converse } = require("./lib/provider.cjs");
const { respond } = require("./demo/leave-agent.cjs");
const { seed } = require("./demo/seed.cjs");
const review = require("./lib/review.cjs");
const gate = review.regate;
const { fromFeishu, fromDocx, fromText } = require("./lib/importers.cjs");
const pipeline = require("./lib/pipeline.cjs");

const PORT = Number(process.env.ZHIHENG_PORT || 17640);
const HOSTS = new Set(["127.0.0.1:" + PORT, "localhost:" + PORT]);
const WEB = path.join(__dirname, "web");
const TYPES = { ".html": "text/html;charset=utf-8", ".js": "text/javascript;charset=utf-8", ".css": "text/css;charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain;charset=utf-8" };
const active = new Map(); // runId -> child process

const fail = (msg, status = 400) => Object.assign(Error(msg), { status });
function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json;charset=utf-8" });
  res.end(JSON.stringify(data));
}
async function body(req) {
  let raw = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 5_000_000) throw fail("内容过大", 413);
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw fail("请求不是有效的 JSON");
  }
}
// The evaluation engine is never named in the UI: scrub it from run text sent to the browser.
const scrub = (x) => JSON.parse(JSON.stringify(x).replace(/promptfoo-eval/g, "评测目录").replace(/promptfoo ?/gi, "评测引擎"));
const runBrief = (r) => ({
  id: r.id, createdAt: r.createdAt, status: r.status, suiteVersion: r.suiteVersion, agentId: r.agentId, agentLabel: r.agentLabel,
  k: r.k, judgeMode: r.judgeMode, pilot: !!r.caseIds, progress: r.progress, evalId: r.evalId, error: r.error, baselineRunId: r.baselineRunId,
  passRate: r.summary?.passRate, passHatK: r.summary?.passHatK, verdict: r.gate?.verdict,
});
function overview(p) {
  const runs = store.listRuns(p.id);
  // Tool names the agent actually called, offered as suggestions when writing rules.
  const sigs = {};
  for (const r of runs.filter((r) => r.status === "done").slice(0, 5))
    for (const x of r.results)
      for (const t of x.toolCalls) {
        sigs[t.name] ??= new Set();
        if (t.args && typeof t.args === "object") for (const k of Object.keys(t.args)) sigs[t.name].add(k);
      }
  const knownTools = Object.keys(sigs).sort();
  const toolSignatures = Object.fromEntries(knownTools.map((n) => [n, [...sigs[n]]]));
  const ledger = (p.ledger || []).map((e) => scrub(e));
  return { ...p, ledger, runs: runs.map(runBrief), knownTools, toolSignatures, aiRunning: pipeline.running(p.id), draftChanges: diff(p.versions.at(-1)?.cases, p.draft.cases), nextVersion: nextVersion(p) };
}
// Fields the client may replace wholesale. Versions, runs and ids are server-owned.
const EDITABLE = ["name", "description", "prd", "analysis", "draft", "agents", "judge", "analyzer", "tools", "gate", "context", "ledger", "calibration"];

function startRun(p, input) {
  if (active.size) throw fail("已有评测正在运行，请等它结束", 409);
  const version = p.versions.find((v) => v.version === input.suiteVersion);
  const agent = p.agents.find((a) => a.id === input.agentId);
  if (!version) throw fail("请选择已冻结的评测集版本");
  if (!agent) throw fail("请选择 Agent 版本");
  const k = Number(input.k);
  if (!Number.isInteger(k) || k < 1 || k > 10) throw fail("每题次数需在 1–10 之间");
  const caseIds = Array.isArray(input.caseIds) && input.caseIds.length ? input.caseIds.filter((id) => version.cases.some((c) => c.id === id)) : null;
  const run = {
    id: store.uid("run").toLowerCase(),
    createdAt: new Date().toISOString(),
    status: "queued",
    suiteVersion: version.version,
    agentId: agent.id,
    agentLabel: agent.name + " " + agent.version,
    k,
    judgeMode: input.judgeMode === "rules" ? "rules" : "full",
    judgeModel: p.judge.model,
    baselineRunId: input.baselineRunId || null,
    concurrency: 2,
    caseIds,
    progress: { done: 0, total: (caseIds?.length || version.cases.length) * k },
  };
  store.saveRun(p.id, run);
  const log = fs.openSync(path.join(store.ROOT, "projects", p.id, "runs", run.id + ".log"), "a", 0o600);
  const child = spawn(process.execPath, [path.join(__dirname, "lib", "runner.cjs"), p.id, run.id], {
    cwd: __dirname,
    stdio: ["ignore", log, log],
    env: { ...process.env, ZHIHENG_PORT: String(PORT) },
  });
  active.set(run.id, child);
  child.on("exit", () => {
    active.delete(run.id);
    fs.closeSync(log);
    let r = store.getRun(p.id, run.id);
    if (["queued", "running"].includes(r.status)) r = store.saveRun(p.id, { ...r, status: "error", error: "执行进程意外退出，详见运行日志" });
    pipeline.onRunFinished(p.id, run.id, r.status);
  });
  return run;
}

async function api(req, res, parts) {
  const method = req.method;
  if (parts[0] === "schema") return send(res, 200, schema);
  if (parts[0] === "projects" && parts.length === 1) {
    if (method === "GET") return send(res, 200, store.list().map(({ id, name, description, updatedAt }) => ({ id, name, description, updatedAt })));
    if (method === "POST") return send(res, 201, store.create(await body(req)));
  }
  if (parts[0] === "demo" && parts[1] === "reset" && method === "POST") return send(res, 200, seed(PORT));
  if (parts[0] !== "projects") throw fail("接口不存在", 404);
  const pid = parts[1];
  const p = store.get(pid);
  const sub = parts[2];
  if (!sub) {
    if (method === "GET") return send(res, 200, overview(p));
    if (method === "PATCH") {
      const b = await body(req);
      // Read-modify-write with no await in between, so concurrent saves of
      // different fields never overwrite each other.
      const fresh = store.get(pid);
      for (const k of Object.keys(b)) if (EDITABLE.includes(k)) fresh[k] = b[k];
      // Editing something already confirmed means it needs confirming again.
      const pl = fresh.pipeline;
      if ("analysis" in b && pl.analyze.state === "done") pl.analyze = { ...pl.analyze, state: "review" };
      if ("draft" in b && pl.checks.state === "done" && pl.run.state !== "running") pl.checks = { ...pl.checks, state: "review" };
      store.save(fresh);
      return send(res, 200, overview(fresh));
    }
  }
  if (sub === "prd" && parts[3] === "import" && method === "POST") {
    const b = await body(req);
    const prd = b.type === "feishu" ? await fromFeishu(b.url) : b.type === "docx" ? await fromDocx(b.name, b.data) : fromText(b.name, b.text);
    const fresh = store.get(pid);
    fresh.prd = { ...prd, updatedAt: new Date().toISOString() };
    fresh.analysis.confirmed = {};
    fresh.pipeline.import = { state: "done", at: new Date().toISOString() };
    if (fresh.analysis.scenes.length) fresh.pipeline.analyze = { ...fresh.pipeline.analyze, state: "review", stale: true };
    if (b.consent != null) fresh.pipeline.consent = !!b.consent;
    store.save(fresh);
    return send(res, 200, overview(fresh));
  }
  if (sub === "pipeline") {
    const action = parts[3];
    const b = method === "POST" ? await body(req) : {};
    if (action === "consent") {
      const fresh = store.get(pid);
      fresh.pipeline.consent = !!b.value;
      store.save(fresh);
    } else if (action === "start") {
      if (b.stage === "analyze") pipeline.startAnalyze(pid);
      else if (b.stage === "cases") pipeline.startCases(pid, { sceneIds: b.sceneIds });
      else if (b.stage === "checks") pipeline.startChecks(pid, { caseIds: b.caseIds });
      else if (b.stage === "node") pipeline.startNodeCases(pid, { sceneId: b.sceneId, branch: b.branch || "", count: b.count });
      else if (b.stage === "fix") pipeline.startFix(pid, { withChecks: b.withChecks !== false });
      else throw fail("未知的步骤");
    } else if (action === "confirm") pipeline.confirm(pid, b.stage);
    else if (action === "stop") pipeline.stop(pid);
    else if (action === "run") pipeline.startEvaluation(pid, b, startRun);
    else if (action === "badcases") {
      const added = pipeline.collectBadCases(pid);
      return send(res, 200, { added, project: overview(store.get(pid)) });
    } else if (action === "triage") pipeline.startTriage(pid);
    else if (action === "loop") {
      const r = pipeline.applyLoop(pid);
      return send(res, 200, { ...r, project: overview(store.get(pid)) });
    } else if (action === "finish") {
      const fresh = store.get(pid);
      fresh.pipeline.report = { ...fresh.pipeline.report, state: "done" };
      store.save(fresh);
    } else throw fail("接口不存在", 404);
    return send(res, 200, overview(store.get(pid)));
  }
  if (sub === "versions" && method === "POST") {
    if (active.size) throw fail("评测运行中，暂不能发布新版本", 409);
    const b = await body(req);
    const fresh = store.get(pid);
    const v = freeze(fresh, b);
    store.save(fresh);
    return send(res, 201, { version: v.version, project: overview(fresh) });
  }
  if (sub === "agents" && parts[4] === "probe" && method === "POST") {
    const agent = p.agents.find((a) => a.id === parts[3]);
    if (!agent) throw fail("Agent 不存在", 404);
    const b = await body(req);
    try {
      const r = await converse(agent, [String(b.message || "你好")], { ...(p.context || {}) });
      return send(res, 200, { ok: true, ...r, hasTrajectory: r.toolCalls.length > 0 });
    } catch (e) {
      return send(res, 200, { ok: false, error: e.message });
    }
  }
  if (sub === "runs") {
    const rid = parts[3];
    if (!rid && method === "GET") return send(res, 200, store.listRuns(pid).map(runBrief));
    if (!rid && method === "POST") return send(res, 202, startRun(p, await body(req)));
    if (rid && !parts[4] && method === "GET") {
      let r = store.getRun(pid, rid);
      // Keep the 人工复核 gate item current (older runs did not have it).
      const cur = r.status === "done" && r.gate ? r.gate.items.find((x) => x.key === "review") : null;
      if (r.status === "done" && r.gate && JSON.stringify(cur) !== JSON.stringify(review.gateItem(r))) {
        let base = null;
        try {
          base = r.baselineRunId ? store.getRun(pid, r.baselineRunId) : null;
        } catch {}
        r.gate = gate(r, base?.status === "done" ? base : null, p.gate);
        r.review = review.status(r);
        r = store.saveRun(pid, r);
      }
      return send(res, 200, scrub(r.status === "done" ? { ...r, queue: review.queue(r) } : r));
    }
    if (rid && parts[4] === "review" && method === "POST") {
      const r = store.getRun(pid, rid);
      if (r.status !== "done") throw fail("运行还没有完成");
      const b = await body(req);
      const fresh = store.get(pid);
      const version = fresh.versions.find((v) => v.version === r.suiteVersion);
      let base = null;
      try {
        base = r.baselineRunId ? store.getRun(pid, r.baselineRunId) : null;
      } catch {}
      const changed = review.apply(r, b.reviews, version?.cases || [], { baseline: base?.status === "done" ? base : null, settings: fresh.gate });
      store.saveRun(pid, r);
      // 校准记录 + 修尺子: a disagreement means the check is not specific enough.
      fresh.calibration ??= [];
      let flagged = 0;
      for (const c of changed) {
        const same = (x) => x.runId === r.id && x.caseId === c.caseId && x.attempt === c.attempt && x.checkId === c.checkId;
        fresh.calibration = fresh.calibration.filter((x) => !same(x));
        if (!c.human) continue;
        fresh.calibration.push({ runId: r.id, suiteVersion: r.suiteVersion, at: new Date().toISOString(), ...c });
        if (c.judge === "llm" && c.judged !== "待核" && c.judged !== c.human) {
          const dc = fresh.draft.cases.find((x) => x.id === c.caseId);
          if (dc) {
            dc.review = true;
            dc.reviewReason = "人工复核：LLM 裁判把「" + c.text + "」判成" + c.judged + "，人判" + c.human + (c.note ? "（" + c.note + "）" : "") + "。按「改标准，再算一遍」：把这条检查项写得更具体（例如把「日期对不对」写成「日期是 12-21 吗」），能直接核对的改成规则检查。改好后点「核对通过」。";
            flagged++;
          }
        }
      }
      if (flagged && fresh.pipeline.checks?.state === "done") fresh.pipeline.checks = { ...fresh.pipeline.checks, state: "review" };
      // Bad cases of this run follow the corrected results: gone if the case now passes, re-triage otherwise.
      const rows = new Map(r.summary.rows.map((x) => [x.id, x]));
      const touched = new Set(changed.map((c) => c.caseId));
      fresh.ledger = (fresh.ledger || []).filter((e) => !(e.runId === r.id && !e.applied && touched.has(e.caseId) && rows.get(e.caseId)?.allPass));
      for (const e of fresh.ledger) if (e.runId === r.id && !e.applied && touched.has(e.caseId)) e.aiTriaged = false;
      store.save(fresh);
      return send(res, 200, { run: scrub({ ...r, queue: review.queue(r) }), project: overview(store.get(pid)) });
    }
    if (rid && parts[4] === "baseline" && method === "POST") {
      const r = store.getRun(pid, rid);
      if (r.status !== "done") throw fail("运行还没有完成");
      const id = (await body(req)).baselineRunId || null;
      const base = id ? store.getRun(pid, id) : null;
      if (base && base.status !== "done") throw fail("基线运行还没有完成");
      r.baselineRunId = id;
      r.gate = gate(r, base, p.gate);
      return send(res, 200, store.saveRun(pid, r));
    }
    if (rid && parts[4] === "stop" && method === "POST") {
      active.get(rid)?.kill("SIGTERM");
      return send(res, 200, {});
    }
    if (rid && parts[4] === "config" && method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json", "Content-Disposition": "attachment; filename=" + rid + ".eval-config.json" });
      return res.end(fs.readFileSync(store.configFile(pid, rid)));
    }
  }
  throw fail("接口不存在", 404);
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  try {
    if (!HOSTS.has(req.headers.host)) return send(res, 403, { error: "仅限本机访问" });
    const url = new URL(req.url, "http://" + req.headers.host);
    const p = decodeURIComponent(url.pathname);
    if (req.method !== "GET") {
      const origin = req.headers.origin;
      if (origin && !HOSTS.has(origin.replace(/^https?:\/\//, ""))) return send(res, 403, { error: "来源不被允许" });
      if (!String(req.headers["content-type"] || "").startsWith("application/json")) return send(res, 415, { error: "需要 JSON" });
    }
    if (p.startsWith("/demo/leave/") && req.method === "POST") return send(res, 200, await respond(p.split("/")[3], await body(req)));
    if (p.startsWith("/api/")) return await api(req, res, p.slice(5).split("/").filter(Boolean));
    if (p === "/schema.js") {
      res.writeHead(200, { "Content-Type": TYPES[".js"] });
      return res.end(fs.readFileSync(path.join(__dirname, "lib", "schema.cjs")));
    }
    const file = path.join(WEB, p === "/" ? "index.html" : p);
    if (!file.startsWith(WEB + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: "页面不存在" });
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(fs.readFileSync(file));
  } catch (e) {
    if (!e.status) console.error(e);
    send(res, e.status || 500, { error: e.status ? e.message : "服务内部错误：" + e.message, ...(e.blockers ? { blockers: e.blockers } : {}) });
  }
});

// Runs left running by a previous server process can never finish.
for (const p of store.list())
  for (const r of store.listRuns(p.id))
    if (["queued", "running"].includes(r.status)) store.saveRun(p.id, { ...r, status: "error", error: "服务重启，运行已中断" });
if (!store.list().length) seed(PORT);
pipeline.recover();
server.listen(PORT, "127.0.0.1", () => console.log("观微已启动：http://127.0.0.1:" + PORT + "/"));
