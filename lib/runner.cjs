// Executes one run in its own process: node runner.cjs <projectId> <runId>
process.env.PROMPTFOO_DISABLE_TELEMETRY = "1";
process.env.PROMPTFOO_DISABLE_UPDATE = "1";
process.env.PROMPTFOO_OTEL_LOCAL_EXPORT = "true";
for (const k of Object.keys(process.env)) if (k.startsWith("OTEL_EXPORTER_") || k === "PROMPTFOO_OTEL_ENDPOINT") delete process.env[k];
const fs = require("node:fs");
const store = require("./store.cjs");
const { compile, usesTrajectory, TRAJECTORY } = require("./compile.cjs");
const { summarize } = require("./metrics.cjs");
const { regate: gate, status: reviewStatus } = require("./review.cjs");

// promptfoo's native assertion messages, in plain Chinese for the report.
const ZH = [
  [/^Assertion passed$/, "通过"],
  [/^Observed required tool\(s\): (.+?)\. Actual tools: (.*)$/, "调用了 $1。实际调用：$2"],
  [/^Missing required tool\(s\): (.+?)\. Actual tools: (.*)$/, "没有调用 $1。实际调用：$2"],
  [/^Forbidden tool\(s\) were not used: (.*)$/, "没有调用禁止的工具 $1"],
  [/^Forbidden tool\(s\) were used: (.+?)(?:\. Actual tools: (.*))?$/, "调用了禁止的工具 $1"],
  [/^Tool "(.+?)" matched expected arguments \(partial\) on .+?\. Args: (.*)$/, "$1 的参数符合预期。实际参数：$2"],
  [/^No call to tool "(.+?)" matched expected arguments \(partial\): (.+?)\. Observed args: (.*)$/, "$1 的参数不符合预期。期望包含 $2，实际 $3"],
  [/^No tool call matched "(.+?)"\. Actual tools: (.*)$/, "没有调用 $1。实际调用：$2"],
  [/^Forbidden argument match for tool "(.+?)" was observed on .+?\. Args: (.*)$/, "出现了不允许的调用：$1 $2"],
  [/^Forbidden argument match for tool "(.+?)" was not observed.*$/, "没有出现不允许的 $1 调用"],
  [/^Observed tool sequence in order: (.+?)\. Actual tools: (.*)$/, "调用顺序符合预期：$1。实际调用：$2"],
  [/^Expected tool "(.+?)" was not observed in order\. Actual tools: (.*)$/, "调用顺序不符合：没有按顺序看到 $1。实际调用：$2"],
  [/^Expected output to contain "(.*)"$/, "回复里没有「$1」"],
  [/^Expected output to not contain "(.*)"$/, "回复里出现了「$1」"],
  [/^Expected output to match regex "(.*)"$/, "回复不匹配正则 $1"],
  [/^Latency (\d+)ms is greater than threshold (\d+)ms$/, "耗时 $1 毫秒，超过上限 $2 毫秒"],
  [/^Latency (\d+)ms is less than or equal to threshold (\d+)ms$/, "耗时 $1 毫秒，未超过上限 $2 毫秒"],
];
const zh = (reason) => {
  const r = String(reason || "").replace(/\btool:/g, "");
  for (const [re, to] of ZH) if (re.test(r)) return r.replace(re, to);
  return r;
};
const INFRA = /No trace data|threw error|must have|must include|requires at least|is not a function|Cannot find module/;
function checkResult(check, comp, providerError) {
  const base = { id: check.id, text: check.text, layer: check.layer, judge: check.judge };
  if (providerError) return { ...base, status: "待核", reason: "Agent 调用失败，未评判" };
  if (!comp) return { ...base, status: "待核", reason: "没有拿到这条检查的结果" };
  const reason = zh(comp.reason);
  if (comp.metadata?.verdict === "待核" || reason.startsWith("【待核】"))
    return { ...base, status: "待核", reason: reason.replace(/^【待核】/, ""), refs: comp.metadata?.refs };
  if (INFRA.test(reason) && !comp.pass) return { ...base, status: "待核", reason: "检查执行异常（多半是尺子配置问题）：" + reason.slice(0, 300) };
  const pass = check.layer === "质量诊断" ? Number(comp.score) >= 1 : !!comp.pass;
  return { ...base, status: pass ? "通过" : "失败", reason: reason.slice(0, 600), refs: comp.metadata?.refs, quote: comp.metadata?.quote };
}
// Same semantics as promptfoo's trajectory assertions, evaluated on the tool calls the
// agent returned. Used only when the promptfoo trace is incomplete.
const partial = (exp, act) =>
  exp && typeof exp === "object" ? act && typeof act === "object" && Object.keys(exp).every((k) => partial(exp[k], act[k])) : String(exp) === String(act);
function fromCalls(rule, calls) {
  const named = calls.filter((c) => c.name === rule.tool);
  const list = calls.map((c) => c.name).join(", ") || "无";
  switch (rule.type) {
    case "tool-used":
      return [named.length > 0, (named.length ? "调用了 " : "没有调用 ") + rule.tool + "。实际调用：" + list];
    case "tool-not-used":
      return [!named.length, (named.length ? "调用了禁止的工具 " : "没有调用禁止的工具 ") + rule.tool];
    case "tool-args": {
      const hit = named.find((c) => partial(rule.args, c.args));
      return [!!hit, rule.tool + (hit ? " 的参数符合预期" : " 的参数不符合预期。期望包含 " + JSON.stringify(rule.args) + "，实际 " + (named.map((c) => JSON.stringify(c.args)).join("；") || "未调用"))];
    }
    case "tool-args-not": {
      const hit = named.find((c) => partial(rule.args, c.args));
      return [!hit, hit ? "出现了不允许的调用：" + rule.tool + " " + JSON.stringify(hit.args) : "没有出现不允许的 " + rule.tool + " 调用"];
    }
    case "tool-sequence": {
      let i = 0;
      for (const c of calls) if (c.name === rule.tools[i]) i++;
      const ok = i >= rule.tools.length;
      return [ok, (ok ? "调用顺序符合预期：" : "调用顺序不符合：没有按顺序看到 " + rule.tools[i] + "。") + "实际调用：" + list];
    }
  }
  return [null, ""];
}
function caseStatus(checks, error) {
  if (error) return "错误";
  const core = checks.filter((k) => k.layer !== "质量诊断");
  if (core.some((k) => k.status === "失败")) return "失败";
  if (core.some((k) => k.status !== "通过")) return "待核";
  return "通过";
}
function normalize(summary, cases) {
  const seen = {};
  return summary.results.map((r) => {
    const caseId = r.vars?.case_id || r.testCase?.vars?.case_id;
    const c = cases.find((x) => x.id === caseId);
    const meta = r.response?.metadata || {};
    const attempt = Number.isInteger(meta.attempt) ? meta.attempt : (seen[caseId] = (seen[caseId] ?? -1) + 1);
    const error = r.response?.error || (r.error && !r.gradingResult ? r.error : null);
    const comps = r.gradingResult?.componentResults || [];
    const extra = usesTrajectory(c) ? 1 : 0;
    const aligned = comps.length === c.checks.length + extra;
    const integrity = extra && aligned ? comps[c.checks.length] : null;
    const traceOk = !integrity || integrity.metadata?.integrity === true || Number(integrity.score) >= 1;
    const checks = c.checks.map((k, i) => {
      const res = checkResult(k, aligned ? comps[i] : null, !!error);
      if (traceOk || error || k.judge !== "rule" || !TRAJECTORY.test(k.rule?.type || "")) return res;
      const [ok, why] = fromCalls(k.rule, meta.toolCalls || []);
      if (ok == null) return res;
      return { ...res, status: ok ? "通过" : "失败", reason: why + "（评测引擎记录的轨迹不完整，按 Agent 返回的工具调用判定）" };
    });
    return {
      caseId,
      attempt,
      status: caseStatus(checks, error),
      error: error ? String(error).slice(0, 500) : null,
      output: r.response?.output ?? "",
      transcript: meta.transcript || [],
      toolCalls: meta.toolCalls || [],
      latencyMs: r.latencyMs ?? r.response?.latencyMs ?? null,
      tokens: r.response?.tokenUsage || {},
      traceOk: !!traceOk,
      traceNote: integrity && !traceOk ? zh(integrity.reason) : null,
      cost: r.cost || 0,
      checks,
    };
  });
}

async function main(pid, rid) {
  const project = store.get(pid);
  let run = store.getRun(pid, rid);
  const version = project.versions.find((v) => v.version === run.suiteVersion);
  const agent = project.agents.find((a) => a.id === run.agentId);
  if (!version || !agent) throw Error("评测集版本或 Agent 不存在");
  const suite = compile(project, version, agent, { judgeMode: run.judgeMode, caseIds: run.caseIds });
  store.write(store.configFile(pid, rid), suite);
  const cases = run.caseIds ? version.cases.filter((c) => run.caseIds.includes(c.id)) : version.cases;
  run = { ...run, status: "running", startedAt: new Date().toISOString(), progress: { done: 0, total: cases.length * run.k } };
  store.saveRun(pid, run);
  const controller = new AbortController();
  process.on("SIGTERM", () => controller.abort());
  let last = 0;
  const { default: pf } = await import("promptfoo");
  const result = await pf.evaluate(suite, {
    cache: false,
    repeat: run.k,
    maxConcurrency: run.concurrency || 2,
    abortSignal: controller.signal,
    progressCallback: (done, total) => {
      if (Date.now() - last < 400 && done < total) return;
      last = Date.now();
      store.saveRun(pid, { ...run, progress: { done, total } });
    },
  });
  if (controller.signal.aborted) {
    store.saveRun(pid, { ...store.getRun(pid, rid), status: "stopped", finishedAt: new Date().toISOString() });
    return;
  }
  const summary = await result.toEvaluateSummary();
  const results = normalize(summary, cases);
  run = { ...run, evalId: result.id, results, finishedAt: new Date().toISOString(), progress: { done: results.length, total: results.length } };
  run.summary = summarize(results, cases);
  let baseline = null;
  if (run.baselineRunId)
    try {
      baseline = store.getRun(pid, run.baselineRunId);
    } catch {}
  run.gate = gate(run, baseline?.status === "done" ? baseline : null, project.gate);
  run.review = reviewStatus(run);
  run.status = "done";
  store.saveRun(pid, run);
}
if (require.main === module) {
  const [pid, rid] = process.argv.slice(2);
  main(pid, rid)
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(e);
      try {
        store.saveRun(pid, { ...store.getRun(pid, rid), status: "error", error: String(e.message || e).slice(0, 500), finishedAt: new Date().toISOString() });
      } catch {}
      process.exit(1);
    });
}
module.exports = { main, normalize, caseStatus, checkResult, zh, fromCalls };
