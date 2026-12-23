// 人工复核 LLM 裁判（裁判校准）. Method: a person labels 10–20 judged checks first,
// agreement is computed per check (人机一致率, 误放 = judge passed what a person fails,
// 误杀 = judge failed what a person passes), and the judge may only grade in bulk at ≥ 80%.
// A person's verdict overrides the judge's for that run; the gate is recomputed.
const { summarize } = require("./metrics.cjs");
const { gate } = require("./gate.cjs");

const MIN_LABELS = 10,
  MAX_LABELS = 20,
  AGREE = 0.8;
const PASS = "通过",
  FAIL = "失败",
  PEND = "待核";
const judged = (k) => k.judgeStatus || k.status;
function caseStatus(checks, error) {
  if (error) return "错误";
  const core = checks.filter((k) => k.layer !== "质量诊断");
  if (core.some((k) => k.status === FAIL)) return FAIL;
  if (core.some((k) => k.status !== PASS)) return PEND;
  return PASS;
}
// Stable pseudo-random order so the sample does not change between page loads.
function hash(s) {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  return h;
}
// What a person should look at for this run (人先判 10–20 条).
//  待核:   every one — the judge gave no verdict, only a person can
//  失败:   LLM 判不通过, one per distinct check (they decide the gate; catches 误杀)
//  通过:   LLM 判通过, a random sample (catches 误放)
// Labelled items stay in the list so the page can show them.
function queue(run) {
  const pend = [],
    fails = [],
    passes = [];
  (run.results || []).forEach((r, i) => {
    if (r.error) return;
    for (const k of r.checks) {
      // A rules-only run never asked the LLM judge: nothing to calibrate there.
      if (run.judgeMode === "rules" && k.judge === "llm") continue;
      const j = judged(k);
      const item = { i, checkId: k.id, caseId: r.caseId, attempt: r.attempt, layer: k.layer, text: k.text, judge: k.judge, judged: j, human: k.human || null };
      if (j === PEND) pend.push({ ...item, must: true, why: "裁判没判出来，只能人判" });
      else if (k.judge === "llm" && j === FAIL) fails.push(item);
      else if (k.judge === "llm" && j === PASS) passes.push(item);
    }
  });
  const order = (x) => hash(run.id + x.caseId + x.attempt + x.checkId);
  const pickFrom = (list, n, distinct) => {
    const seen = new Set(),
      out = [];
    // Already labelled items are kept first so the count never shrinks under a person.
    for (const x of [...list.filter((y) => y.human), ...list.filter((y) => !y.human).sort((a, b) => order(a) - order(b))]) {
      if (out.length >= n) break;
      const key = x.caseId + "·" + x.checkId;
      if (distinct && seen.has(key) && !x.human) continue;
      seen.add(key);
      out.push(x);
    }
    return out;
  };
  const room = Math.max(0, MAX_LABELS - pend.length);
  const f = pickFrom(fails, Math.max(0, room - Math.min(passes.length, 3)), true).map((x) => ({ ...x, why: "LLM 判不通过，会影响门禁" }));
  const want = Math.min(passes.length, Math.max(3, MIN_LABELS - pend.length - f.length), Math.max(3, room - f.length));
  const pp = pickFrom(passes, want, false).map((x) => ({ ...x, sample: true, why: "抽查 LLM 判通过的，防止误放" }));
  return [...pend, ...f, ...pp];
}
// Agreement over labels where the judge gave a verdict (待核 has nothing to agree with).
function agreement(labels) {
  const decided = labels.filter((l) => l.judged === PASS || l.judged === FAIL);
  const agreed = decided.filter((l) => l.judged === l.human).length;
  return {
    labels: labels.length,
    decided: decided.length,
    agreed,
    rate: decided.length ? agreed / decided.length : null,
    falsePass: decided.filter((l) => l.judged === PASS && l.human === FAIL).length, // 误放
    falseFail: decided.filter((l) => l.judged === FAIL && l.human === PASS).length, // 误杀
  };
}
function status(run) {
  const q = queue(run);
  const done = q.filter((x) => x.human);
  const labels = done.filter((x) => x.judge === "llm").map((x) => ({ judged: x.judged, human: x.human.verdict }));
  const a = agreement(labels);
  const llm = (run.results || []).some((r) => r.checks.some((k) => k.judge === "llm"));
  return {
    total: q.length,
    done: done.length,
    mustLeft: q.filter((x) => x.must && !x.human).length,
    left: q.length - done.length,
    llm,
    ...a,
    trusted: a.rate == null ? null : a.rate >= AGREE,
    threshold: AGREE,
  };
}
// Gate item appended to the four release conditions: the judge has been checked by a person.
function gateItem(run) {
  const s = status(run);
  if (!s.total) return { key: "review", name: "LLM 裁判已人工复核（人机一致率 ≥ 80%）", status: "pass", detail: s.llm ? "没有需要人工复核的判分" : "本次没有 LLM 裁判" };
  const pct = (x) => Math.round(x * 100) + "%";
  if (s.left)
    return { key: "review", name: "LLM 裁判已人工复核（人机一致率 ≥ 80%）", status: "pending", detail: "还有 " + s.left + " / " + s.total + " 条判分等人复核" + (s.mustLeft ? "（其中 " + s.mustLeft + " 条必须人判）" : "") };
  if (s.trusted === false)
    return { key: "review", name: "LLM 裁判已人工复核（人机一致率 ≥ 80%）", status: "pending", detail: "人机一致率 " + pct(s.rate) + "，低于 80%：裁判不可信（误放 " + s.falsePass + "、误杀 " + s.falseFail + "）。先改判分说明或改成规则，再重跑" };
  return { key: "review", name: "LLM 裁判已人工复核（人机一致率 ≥ 80%）", status: "pass", detail: "复核 " + s.total + " 条" + (s.rate != null ? "，人机一致率 " + pct(s.rate) + "（误放 " + s.falsePass + "、误杀 " + s.falseFail + "）" : "") };
}
function regate(run, baseline, settings) {
  const g = gate(run, baseline, settings);
  const item = gateItem(run);
  const items = [...g.items.filter((x) => x.key !== "review"), item];
  const verdict = items.some((x) => x.status === "fail") ? "拦下" : items.some((x) => x.status === "pending" && x.key !== "cost") ? "待复核" : "放行";
  return { ...g, items, verdict };
}
// reviews: [{ i, checkId, verdict: "通过" | "失败" | null (undo), note }]
function apply(run, reviews, cases, { baseline, settings, by } = {}) {
  const at = new Date().toISOString();
  const changed = [];
  for (const rv of reviews || []) {
    const r = run.results?.[rv.i];
    const k = r?.checks.find((c) => c.id === rv.checkId);
    if (!k) throw Object.assign(Error("找不到这条判分：" + rv.i + " · " + rv.checkId), { status: 400 });
    k.judgeStatus ??= k.status;
    if (rv.verdict == null) {
      k.status = k.judgeStatus;
      delete k.human;
    } else {
      if (rv.verdict !== PASS && rv.verdict !== FAIL) throw Object.assign(Error("人工结论只能是通过或失败"), { status: 400 });
      k.human = { verdict: rv.verdict, note: String(rv.note || "").slice(0, 300), at, by: by || "人工", agree: rv.verdict === k.judgeStatus };
      k.status = rv.verdict;
    }
    changed.push({ caseId: r.caseId, attempt: r.attempt, checkId: k.id, text: k.text, judge: k.judge, judged: k.judgeStatus, human: k.human?.verdict || null, note: k.human?.note || "", reason: k.reason });
  }
  for (const r of run.results) r.status = caseStatus(r.checks, r.error);
  run.summary = summarize(run.results, cases);
  run.gate = regate(run, baseline, settings);
  run.review = status(run);
  return changed;
}
// Per check across every label in the project's 校准记录.
function byCheck(calibration) {
  const m = new Map();
  for (const c of calibration || []) {
    if (c.judge !== "llm") continue;
    const key = c.caseId + "·" + c.checkId;
    if (!m.has(key)) m.set(key, { caseId: c.caseId, checkId: c.checkId, text: c.text, labels: [] });
    m.get(key).labels.push({ judged: c.judged, human: c.human });
  }
  return [...m.values()].map((x) => ({ ...x, ...agreement(x.labels) }));
}
module.exports = { queue, status, agreement, apply, regate, gateItem, byCheck, caseStatus, AGREE, MIN_LABELS, MAX_LABELS };
