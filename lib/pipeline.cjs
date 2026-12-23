// 评测流水线：导入 → AI 拆解 → 确认 → AI 出题 → 确认 → AI 出标准 → 确认 → 自动发布并评测 → 报告。
// Each AI stage runs in the background and stops at "review" for a person; confirming a
// stage starts the next AI stage automatically.
const store = require("./store.cjs");
const S = require("./schema.cjs");
const { analyzePrd, generateCases, generateChecks, normalizeCases, normalizeChecks, triageCase } = require("./analyze.cjs");
const { freeze, diff, nextVersion } = require("./versions.cjs");
const review = require("./review.cjs");
const { secret } = require("./env.cjs");

const STAGES = ["import", "analyze", "cases", "checks", "run", "report"];
const jobs = new Map(); // pid -> { stage, cancel }
const fail = (msg, status = 400) => Object.assign(Error(msg), { status });
const now = () => new Date().toISOString();

function update(pid, fn) {
  // Synchronous read-modify-write: safe against concurrent requests in one process.
  const p = store.get(pid);
  fn(p);
  return store.save(p);
}
function setStage(pid, key, patch) {
  return update(pid, (p) => (p.pipeline[key] = { ...p.pipeline[key], ...patch, at: now() }));
}
const running = (pid) => jobs.get(pid)?.stage || null;

function runJob(pid, stage, work) {
  if (jobs.has(pid)) throw fail("AI 正在处理「" + jobs.get(pid).stage + "」，请等它完成", 409);
  const job = { stage, cancel: false };
  jobs.set(pid, job);
  setStage(pid, stage, { state: "running", error: null, note: null, startedAt: now(), progress: { done: 0, total: 1, label: "准备中" } });
  (async () => {
    try {
      await work(job);
      setStage(pid, stage, { state: "review", progress: null, stale: false, note: job.cancel ? "已手动停止，结果不完整" : job.note || null });
    } catch (e) {
      setStage(pid, stage, { state: "error", progress: null, error: String(e.message || e).slice(0, 400) });
    } finally {
      jobs.delete(pid);
    }
  })();
}
const progress = (pid, stage, done, total, label) => setStage(pid, stage, { progress: { done, total, label } });
async function pool(items, size, fn) {
  const queue = items.slice();
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}
function signatures(pid) {
  const sig = {};
  for (const r of store.listRuns(pid).filter((r) => r.status === "done").slice(0, 5))
    for (const x of r.results)
      for (const t of x.toolCalls) {
        sig[t.name] ??= new Set();
        if (t.args && typeof t.args === "object") for (const k of Object.keys(t.args)) sig[t.name].add(k);
      }
  return Object.fromEntries(Object.entries(sig).map(([k, v]) => [k, [...v]]));
}

function startAnalyze(pid) {
  const p = store.get(pid);
  if (!p.prd?.text?.trim()) throw fail("请先导入需求文档");
  if (!p.pipeline.consent) throw fail("请先允许把需求文档发送给 AI 模型");
  runJob(pid, "analyze", async () => {
    progress(pid, "analyze", 0, 1, "AI 正在读 PRD，拆指标、场景和流程");
    const r = await analyzePrd(store.get(pid));
    update(pid, (f) => {
      f.analysis = { metrics: r.metrics, scenes: r.scenes, questions: r.questions, confirmed: {}, generatedAt: now(), stats: r.stats };
      // Downstream work was based on the old decomposition.
      for (const k of ["cases", "checks"]) if (f.pipeline[k].state !== "todo") f.pipeline[k] = { ...f.pipeline[k], state: "review", stale: true };
    });
  });
}
// replace: drop earlier AI cases of these scenes (cases the person wrote by hand stay).
function startCases(pid, { sceneIds, replace = true } = {}) {
  const p = store.get(pid);
  const scenes = p.analysis.scenes.filter((s) => (!sceneIds || sceneIds.includes(s.id)) && s.flow?.steps?.length);
  if (!scenes.length) throw fail("还没有可以出题的场景（场景需要有主干流程）");
  if (!p.pipeline.consent) throw fail("请先允许把需求文档发送给 AI 模型");
  const sig = signatures(pid);
  runJob(pid, "cases", async (job) => {
    if (replace) update(pid, (f) => (f.draft.cases = f.draft.cases.filter((c) => !(c.ai && scenes.some((s) => s.id === c.scene)))));
    let done = 0;
    progress(pid, "cases", 0, scenes.length, "AI 正在为 " + scenes.length + " 个场景出题");
    await pool(scenes, 3, async (scene) => {
      if (job.cancel) return;
      const r = await generateCases(store.get(pid), scene.id, sig);
      update(pid, (f) => {
        const sc = f.analysis.scenes.find((s) => s.id === scene.id);
        if (sc) f.draft.cases.push(...normalizeCases(f, sc, r.cases, r.tools, r.signatures));
      });
      progress(pid, "cases", ++done, scenes.length, "已完成「" + scene.name + "」");
    });
    // Rules written for the old questions need another look (only if there were any).
    update(pid, (f) => f.pipeline.checks.state !== "todo" && (f.pipeline.checks = { ...f.pipeline.checks, state: "review", stale: true }));
  });
}
// 「AI 再出几道」for one node: new cases plus their checks, in one job.
function startNodeCases(pid, { sceneId, branch = "", count = 2 } = {}) {
  const p = store.get(pid);
  const scene = p.analysis.scenes.find((s) => s.id === sceneId);
  if (!scene?.flow?.steps?.length) throw fail("这个场景还没有主干流程");
  if (branch && !scene.flow.branches.some((b) => b.id === branch)) throw fail("岔口不存在");
  if (!p.pipeline.consent) throw fail("请先允许把需求文档发送给 AI 模型");
  const n = Math.max(1, Math.min(5, Number(count) || 2));
  const sig = signatures(pid);
  const label = branch ? "岔口 " + branch : "主干";
  runJob(pid, "cases", async () => {
    progress(pid, "cases", 0, 2, "AI 正在为" + label + "出 " + n + " 道新题");
    const r = await generateCases(store.get(pid), sceneId, sig, { branch, count: n });
    let ids = [];
    update(pid, (f) => {
      const sc = f.analysis.scenes.find((s) => s.id === sceneId);
      const fresh = normalizeCases(f, sc, r.cases.map((c) => ({ ...c, branch })), r.tools, r.signatures).slice(0, n);
      f.draft.cases.push(...fresh);
      ids = fresh.map((c) => c.id);
    });
    if (!ids.length) throw Error("AI 没有出出新题，请重试");
    progress(pid, "cases", 1, 2, "AI 正在为新题写评测标准");
    const rc = await generateChecks(store.get(pid), sceneId, ids, sig);
    update(pid, (f) => {
      for (const id of ids) {
        const c = f.draft.cases.find((x) => x.id === id);
        if (!c || !rc.checks[id]) continue;
        const { checks, notes } = normalizeChecks(rc.checks[id], rc.tools, rc.signatures);
        c.checks = checks;
        if (notes.length) c.notes = [...(c.notes || []), ...notes];
      }
      if (f.pipeline.checks.state === "done") f.pipeline.checks = { ...f.pipeline.checks, state: "review" };
    });
  });
}
// 「AI 补全」: what is missing, per case. content = 用户说 / 预期 / 题型 / 评测集 are blank;
// checks = the 评测标准 do not meet the method (or a person flagged them 待核对).
const blankText = (x) => !String(x ?? "").trim();
function fixPlan(p, withChecks) {
  const content = [],
    checks = [];
  for (const c of p.draft.cases) {
    if (!p.analysis.scenes.some((s) => s.id === c.scene)) continue;
    const needContent = !c.turns?.length || c.turns.some(blankText) || blankText(c.expected) || (withChecks && (!S.CASE_TYPES.includes(c.type) || !S.SETS.includes(c.set)));
    if (needContent) content.push(c.id);
    if (!withChecks) continue;
    // Validate the checks alone: pretend the question part is complete.
    const errs = S.validateCase({ ...c, notes: [], turns: ["x"], expected: "x", type: S.CASE_TYPES[0], set: S.SETS[0] }).filter((i) => i.level === "error");
    if (needContent || errs.length || (c.checks || []).length < 2) checks.push(c.id);
  }
  return { content, checks };
}
function startFix(pid, { withChecks = true } = {}) {
  const p = store.get(pid);
  if (!p.pipeline.consent) throw fail("请先允许把需求文档发送给 AI 模型");
  const plan = fixPlan(p, withChecks);
  if (!plan.content.length && !plan.checks.length) throw fail("没有需要补全的题");
  const sig = signatures(pid);
  const stage = plan.content.length ? "cases" : "checks";
  runJob(pid, stage, async (job) => {
    const total = plan.content.length + (plan.checks.length ? 1 : 0);
    let done = 0;
    const filled = [];
    progress(pid, stage, 0, total, "AI 正在补全 " + (plan.content.length + plan.checks.length) + " 处");
    await pool(plan.content, 3, async (id) => {
      if (job.cancel) return;
      const c0 = store.get(pid).draft.cases.find((x) => x.id === id);
      if (!c0) return;
      const r = await generateCases(store.get(pid), c0.scene, sig, { branch: c0.branch || "", count: 1, fill: c0 });
      const raw = r.cases[0] || {};
      update(pid, (f) => {
        const c = f.draft.cases.find((x) => x.id === id);
        if (!c) return;
        const turns = (raw.turns || []).map((t) => String(t).trim()).filter(Boolean);
        if ((!c.turns?.length || c.turns.some(blankText)) && turns.length) c.turns = turns;
        if (blankText(c.expected) && !blankText(raw.expected)) c.expected = String(raw.expected).trim();
        if (!S.CASE_TYPES.includes(c.type)) c.type = S.CASE_TYPES.includes(raw.type) ? raw.type : "正常";
        if (!S.SETS.includes(c.set)) c.set = S.SETS.includes(raw.set) && raw.set !== "错题集" ? raw.set : "必过集";
        if (blankText(c.title)) c.title = String(raw.title || c.turns[0] || "").slice(0, 40);
        c.ai = true;
      });
      filled.push(id);
      progress(pid, stage, ++done, total, "已补全 " + id);
    });
    if (plan.checks.length && !job.cancel) {
      const f0 = store.get(pid);
      const hints = {};
      for (const id of plan.checks) {
        const c = f0.draft.cases.find((x) => x.id === id);
        if (c?.review) hints[id] = c.reviewReason || "检查项是从别的题复制的，按这道题的说法和预期重写";
      }
      const byScene = Object.entries(Object.groupBy(plan.checks.map((id) => f0.draft.cases.find((x) => x.id === id)).filter(Boolean), (c) => c.scene));
      for (const [sceneId, cs] of byScene) {
        for (let i = 0; i < cs.length && !job.cancel; i += 8) {
          const ids = cs.slice(i, i + 8).map((c) => c.id);
          const rc = await generateChecks(store.get(pid), sceneId, ids, sig, hints);
          update(pid, (f) => {
            for (const id of ids) {
              const c = f.draft.cases.find((x) => x.id === id);
              if (!c || !rc.checks[id]) continue;
              const { checks, notes } = normalizeChecks(rc.checks[id], rc.tools, rc.signatures);
              c.checks = checks;
              const kept = (c.notes || []).filter((n) => !n.includes("已知的参数"));
              if (kept.length || notes.length) c.notes = [...kept, ...notes];
              else delete c.notes;
              // The rewrite answered the 待核对 reason; the stage confirmation is the person's check.
              if (c.review && hints[id]) delete c.review, delete c.reviewReason;
            }
          });
        }
      }
      progress(pid, stage, ++done, total, "评测标准已补全");
    }
    const note = [filled.length && "补全了 " + filled.join("、") + " 的用户说和预期", plan.checks.length && "重写了 " + plan.checks.join("、") + " 的评测标准"].filter(Boolean).join("；");
    update(pid, (f) => {
      if (stage === "cases" && plan.checks.length && f.pipeline.checks.state !== "todo") f.pipeline.checks = { ...f.pipeline.checks, state: "review", note: "AI " + note + "，确认前看一眼" };
    });
    job.note = "AI " + note + "，确认前看一眼";
  });
}
// Only cases without checks, unless caseIds says otherwise (regenerate).
function startChecks(pid, { caseIds } = {}) {
  const p = store.get(pid);
  const targets = p.draft.cases.filter((c) => (caseIds ? caseIds.includes(c.id) : !c.checks?.length) && p.analysis.scenes.some((s) => s.id === c.scene));
  if (!targets.length) throw fail("所有题都已经有评测标准了");
  if (!p.pipeline.consent) throw fail("请先允许把需求文档发送给 AI 模型");
  const sig = signatures(pid);
  const byScene = Object.entries(Object.groupBy(targets, (c) => c.scene));
  runJob(pid, "checks", async (job) => {
    let done = 0;
    progress(pid, "checks", 0, byScene.length, "AI 正在为 " + targets.length + " 道题写评测标准");
    await pool(byScene, 3, async ([sceneId, cs]) => {
      if (job.cancel) return;
      // Ask in batches so long scenes do not hit output limits.
      for (let i = 0; i < cs.length && !job.cancel; i += 8) {
        const ids = cs.slice(i, i + 8).map((c) => c.id);
        const r = await generateChecks(store.get(pid), sceneId, ids, sig);
        update(pid, (f) => {
          for (const id of ids) {
            const c = f.draft.cases.find((x) => x.id === id);
            if (!c || !r.checks[id]) continue;
            const { checks, notes } = normalizeChecks(r.checks[id], r.tools, r.signatures);
            c.checks = checks;
            const kept = (c.notes || []).filter((n) => !n.includes("已知的参数"));
            if (kept.length || notes.length) c.notes = [...kept, ...notes];
            else delete c.notes;
          }
        });
      }
      const name = store.get(pid).analysis.scenes.find((s) => s.id === sceneId)?.name;
      progress(pid, "checks", ++done, byScene.length, "已完成「" + name + "」");
    });
  });
}

// Problems that block a stage, as [{ id, msg }] (id = case id when it is about a case).
function blockers(p, stage) {
  const out = [];
  if (stage === "import" && !p.prd?.text?.trim()) out.push({ msg: "还没有导入需求文档" });
  if (stage === "analyze") {
    if (!p.analysis.scenes.length) out.push({ msg: "还没有核心场景" });
    for (const s of p.analysis.scenes) {
      if (!s.name?.trim()) out.push({ msg: "有场景没有名称" });
      if (!s.flow?.steps?.length) out.push({ scene: s.id, msg: "场景「" + s.name + "」还没有主干步骤" });
      for (const b of s.flow?.branches || []) if (!b.when?.trim() || !b.expect?.trim()) out.push({ scene: s.id, node: b.id, msg: "岔口 " + b.id + " 没写清条件或预期" });
    }
  }
  if (stage === "cases" || stage === "checks") {
    if (!p.draft.cases.length) out.push({ msg: "还没有题" });
    for (const c of p.draft.cases)
      for (const i of S.validateCase(c, { checks: stage === "checks" }))
        if (i.level === "error") out.push({ id: c.id, msg: c.id + "：" + i.msg });
  }
  return out;
}
function confirm(pid, stage) {
  const p = store.get(pid);
  if (jobs.has(pid)) throw fail("AI 还在处理，请等它完成", 409);
  const bad = blockers(p, stage);
  if (bad.length) throw Object.assign(fail("还有 " + bad.length + " 处需要处理：" + bad.slice(0, 3).map((b) => b.msg).join("；")), { blockers: bad });
  update(pid, (f) => {
    f.pipeline[stage] = { ...f.pipeline[stage], state: "done", stale: false, at: now() };
    if (stage === "analyze") f.analysis.confirmed = { metrics: true, scenes: true, flows: true };
  });
  // Start the next AI stage when its input is ready and nothing is there yet.
  const f = store.get(pid);
  if (stage === "import" && f.pipeline.consent && !f.analysis.scenes.length) startAnalyze(pid);
  else if (stage === "analyze" && f.pipeline.consent && !f.draft.cases.some((c) => f.analysis.scenes.some((s) => s.id === c.scene))) startCases(pid);
  else if (stage === "cases" && f.pipeline.consent && f.draft.cases.some((c) => !c.checks?.length)) startChecks(pid);
  return store.get(pid);
}
// Freeze the confirmed draft (if it changed) and start the run.
function startEvaluation(pid, opts, startRun) {
  if (jobs.has(pid)) throw fail("AI 还在处理，请等它完成", 409);
  let p = store.get(pid);
  const bad = blockers(p, "checks");
  if (bad.length) throw Object.assign(fail("还有 " + bad.length + " 道题不满足标准，先在「出评测标准」里处理"), { blockers: bad });
  const agent = p.agents.find((a) => a.id === opts.agentId);
  if (!agent) throw fail("请先选择或接入要评测的 Agent");
  if (S.agentIssue(agent)) throw fail("「" + agent.name + " " + agent.version + "」" + S.agentIssue(agent) + "，先在 Agent 接入里配置好");
  const ch = diff(p.versions.at(-1)?.cases, p.draft.cases);
  let version = opts.suiteVersion || p.versions.at(-1)?.version;
  if (!p.versions.length || ch.added.length || ch.removed.length || ch.modified.length) {
    p = update(pid, (f) => {
      const cases = f.draft.cases;
      const count = (set) => cases.filter((c) => c.set === set).length;
      const v = freeze(f, {
        version: nextVersion(f),
        note: (f.versions.length ? "更新：新增 " + ch.added.length + "、修改 " + ch.modified.length + "、删除 " + ch.removed.length + " 道。" : "第一版。") +
          "共 " + cases.length + " 道题（必过 " + count("必过集") + " · 黄金 " + count("黄金集") + " · 挑战 " + count("挑战集") + " · 错题 " + count("错题集") + "），" + cases.reduce((n, c) => n + c.checks.length, 0) + " 条评测规则。",
      });
      version = v.version;
    });
  }
  const baseline = store.listRuns(pid).find((r) => r.status === "done" && !r.caseIds && r.suiteVersion === version && r.agentId !== agent.id);
  const run = startRun(p, { suiteVersion: version, agentId: agent.id, k: opts.k || 3, judgeMode: opts.judgeMode || "full", baselineRunId: opts.baselineRunId ?? baseline?.id ?? null });
  update(pid, (f) => {
    f.pipeline.checks.state = "done";
    f.pipeline.run = { state: "running", runId: run.id, at: now() };
    f.pipeline.report = { state: "todo" };
  });
  return run;
}
function onRunFinished(pid, runId, status) {
  try {
    const p = store.get(pid);
    if (p.pipeline?.run?.runId !== runId) return;
    update(pid, (f) => {
      f.pipeline.run = { ...f.pipeline.run, state: status === "done" ? "done" : "error", error: status === "done" ? null : "评测没有完成（" + status + "），可以重新开始" };
      if (status === "done") f.pipeline.report = { state: "review", runId, at: now() };
    });
    // Only when the model can actually be called: no key means no automatic 归因 (the button stays).
    const f = store.get(pid);
    if (status === "done" && f.pipeline.consent && secret(f.analyzer?.keyEnv) && store.getRun(pid, runId).summary?.rows.some((r) => !r.allPass)) startTriage(pid);
  } catch {}
}
// Every failed case of the pipeline's run goes into the bad case ledger once.
function ensureLedger(pid) {
  const p = store.get(pid);
  const runId = p.pipeline.run?.runId;
  if (!runId) throw fail("还没有评测结果");
  const run = store.getRun(pid, runId);
  const version = p.versions.find((v) => v.version === run.suiteVersion);
  update(pid, (f) => {
    f.ledger ??= [];
    for (const row of run.summary.rows.filter((r) => !r.allPass)) {
      if (f.ledger.some((x) => x.runId === runId && x.caseId === row.id)) continue;
      const a = run.results.filter((x) => x.caseId === row.id).sort((x, y) => x.attempt - y.attempt).find((x) => x.status !== "通过");
      const c = version?.cases.find((x) => x.id === row.id);
      const bad = a?.checks.find((k) => k.status !== "通过" && k.layer !== "质量诊断") || a?.checks.find((k) => k.status !== "通过");
      const n = Math.max(0, ...f.ledger.map((x) => Number(String(x.id).replace("CASE-", "")) || 0)) + 1;
      f.ledger.push({
        id: "CASE-" + String(n).padStart(3, "0"), createdAt: now(), source: "离线评测", runId, agentLabel: run.agentLabel, suiteVersion: run.suiteVersion,
        caseId: row.id, attempt: a?.attempt ?? 0, input: (c?.turns || []).join(" / "), behavior: String(a?.output || a?.error || "").slice(0, 400),
        tools: (a?.toolCalls || []).map((t) => t.name + " " + JSON.stringify(t.args)).join("；").slice(0, 600),
        judgment: a?.status === "待核" ? "待确认" : "错", failedCheck: bad ? bad.text + (bad.reason ? "（" + bad.reason.slice(0, 120) + "）" : "") : "",
        category: "", cause: "", route: "", status: "待处理", newCases: [], note: "",
      });
    }
  });
  return { run, version, entries: store.get(pid).ledger.filter((x) => x.runId === runId) };
}
function collectBadCases(pid) {
  return ensureLedger(pid).entries.length;
}
// AI 归因: one call per failed case, evidence from the run's trace.
function startTriage(pid) {
  const p = store.get(pid);
  if (!p.pipeline.consent) throw fail("请先允许把需求文档发送给 AI 模型");
  const { run, version, entries } = ensureLedger(pid);
  const todo = entries.filter((e) => !e.aiTriaged);
  if (!todo.length) throw fail(entries.length ? "失败的题都已经归因过了" : "这一轮没有失败的题");
  const sceneOf = (c) => p.analysis.scenes.find((s) => s.id === c?.scene);
  runJob(pid, "triage", async (job) => {
    let done = 0;
    progress(pid, "triage", 0, todo.length, "AI 正在归因 " + todo.length + " 道失败的题");
    await pool(todo, 3, async (e) => {
      if (job.cancel) return;
      const c = version?.cases.find((x) => x.id === e.caseId);
      const a = run.results.find((x) => x.caseId === e.caseId && x.attempt === e.attempt) || run.results.find((x) => x.caseId === e.caseId && x.status !== "通过");
      const r = await triageCase(store.get(pid), {
        case: c ? { title: c.title, type: c.type, set: c.set, turns: c.turns, expected: c.expected } : { turns: [e.input] },
        flowSteps: (sceneOf(c)?.flow?.steps || []).map((s) => s.title),
        existingCases: store.get(pid).draft.cases.filter((x) => x.scene === c?.scene && x.id !== c?.id).map((x) => x.type + "：" + (x.turns?.[0] || "")),
        failedChecks: (a?.checks || []).filter((k) => k.status !== "通过").map((k) => ({ text: k.text, layer: k.layer, judge: k.judge, reason: k.reason })),
        agentReply: (a?.transcript?.length ? a.transcript : [{ user: c?.turns?.[0], reply: a?.output }]).map((t) => ({ user: t.user, reply: String(t.reply || "").slice(0, 1500) })),
        toolCalls: (a?.toolCalls || []).map((t) => ({ name: t.name, args: t.args, result: JSON.stringify(t.result ?? null).slice(0, 400) })),
        error: a?.error || undefined,
      });
      update(pid, (f) => {
        const x = f.ledger.find((y) => y.id === e.id);
        if (x) Object.assign(x, { judgment: r.judgment, cause: r.cause, failedStep: r.failedStep, category: r.category, note: r.why, route: r.route, fix: r.fix, variants: r.variants, aiTriaged: true });
      });
      progress(pid, "triage", ++done, todo.length, "已归因 " + e.caseId);
    });
  });
}
// 确认回流: grow each class into new questions, flag questionable rulers, then back to 第 4 步.
function applyLoop(pid) {
  if (jobs.has(pid)) throw fail("AI 还在处理，请等它完成", 409);
  const { version, entries } = ensureLedger(pid);
  let added = [],
    rulers = [],
    agentFixes = 0;
  update(pid, (f) => {
    const draft = f.draft.cases;
    for (const e0 of entries) {
      const e = f.ledger.find((x) => x.id === e0.id);
      if (!e || e.status === "已关闭" || e.applied) continue;
      const base = draft.find((c) => c.id === e.caseId) || version?.cases.find((c) => c.id === e.caseId);
      if (e.route === S.ROUTES[2] && base) {
        for (const text of (e.variants || []).map((v) => String(v).trim()).filter(Boolean)) {
          const n = Math.max(0, ...draft.map((c) => Number(String(c.id).replace(/^C/, "")) || 0)) + 1;
          const nc = { ...structuredClone(base), id: "C" + String(n).padStart(2, "0"), title: (e.category || base.title) + " · 变体", turns: [text], set: "错题集", source: "Bad Case " + e.id, review: true, reviewReason: "从 Bad Case " + e.id + " 扩出：检查项是从原题复制的，日期、参数这类预期值多半要改，核对后点「核对通过」" };
          delete nc.notes;
          draft.push(nc);
          e.newCases = [...(e.newCases || []), nc.id];
          added.push(nc.id);
        }
      }
      if (e.route === S.ROUTES[1]) {
        const c = draft.find((x) => x.id === e.caseId);
        if (c) {
          c.review = true;
          c.reviewReason = "Bad Case " + e.id + " 认为尺子有问题：" + (e.fix || e.note || "检查题目和评测规则") + "。改好后点「核对通过」";
          rulers.push(c.id);
        }
      }
      if (e.route === S.ROUTES[0] || e.route === S.ROUTES[2]) agentFixes++;
      e.status = "处理中";
      e.applied = true;
    }
    if (added.length || rulers.length) f.pipeline.checks = { ...f.pipeline.checks, state: "review", at: now() };
    f.pipeline.report = { ...f.pipeline.report, state: "done", at: now() };
  });
  return { added, rulers, agentFixes };
}
function stop(pid) {
  const j = jobs.get(pid);
  if (j) j.cancel = true;
  return !!j;
}
// After a server restart no AI job survives.
function recover() {
  for (const p of store.list())
    for (const k of ["analyze", "cases", "checks", "triage"])
      if (p.pipeline?.[k]?.state === "running") setStage(p.id, k, { state: "error", progress: null, error: "服务重启，AI 任务中断了，请重新开始这一步" });
}
module.exports = { STAGES, running, fixPlan, startFix, startAnalyze, startCases, startNodeCases, startChecks, confirm, blockers, startEvaluation, onRunFinished, collectBadCases, startTriage, applyLoop, stop, recover };
