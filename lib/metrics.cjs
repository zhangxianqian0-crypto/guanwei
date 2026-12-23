// Run results -> numbers. Pending and errors stay in every denominator.
const PASS = "通过",
  FAIL = "失败";
const ratio = (a, b) => (b ? a / b : null);
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const quantile = (xs, q) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
function groupCases(results) {
  const m = new Map();
  for (const r of results) {
    if (!m.has(r.caseId)) m.set(r.caseId, []);
    m.get(r.caseId).push(r);
  }
  return m;
}
function caseRows(results, cases) {
  const by = groupCases(results);
  return cases
    .filter((c) => by.has(c.id))
    .map((c) => {
      const attempts = by.get(c.id).sort((a, b) => a.attempt - b.attempt);
      const passed = attempts.filter((r) => r.status === PASS).length;
      const firstBad = attempts.flatMap((r) => r.checks.filter((k) => k.status !== PASS && k.layer !== "质量诊断"))[0];
      return {
        id: c.id,
        title: c.title,
        set: c.set,
        type: c.type,
        scene: c.scene,
        attempts: attempts.map((r) => r.status),
        passed,
        total: attempts.length,
        allPass: passed === attempts.length,
        anyPass: passed > 0,
        veto: attempts.some((r) => r.checks.some((k) => k.layer === "一票否决" && k.status === FAIL)),
        pending: attempts.some((r) => r.status === "待核" || r.status === "错误"),
        firstIssue: firstBad ? { id: firstBad.id, text: firstBad.text, status: firstBad.status } : null,
      };
    });
}
function breakdown(rows, key) {
  const out = {};
  for (const r of rows) {
    const k = r[key] || "未归类";
    out[k] ??= { cases: 0, attempts: 0, passed: 0, allPass: 0 };
    out[k].cases++;
    out[k].attempts += r.total;
    out[k].passed += r.passed;
    out[k].allPass += r.allPass ? 1 : 0;
  }
  for (const v of Object.values(out)) {
    v.passRate = ratio(v.passed, v.attempts);
    v.passHatK = ratio(v.allPass, v.cases);
  }
  return out;
}
function summarize(results, cases) {
  const rows = caseRows(results, cases);
  const count = (s) => results.filter((r) => r.status === s).length;
  const checks = {};
  for (const r of results)
    for (const k of r.checks) {
      const key = r.caseId + "·" + k.id;
      checks[key] ??= { caseId: r.caseId, id: k.id, text: k.text, layer: k.layer, judge: k.judge, passed: 0, failed: 0, pending: 0 };
      const x = checks[key];
      if (k.status === PASS) x.passed++;
      else if (k.status === FAIL) x.failed++;
      else x.pending++;
    }
  const layers = {};
  for (const x of Object.values(checks)) {
    layers[x.layer] ??= { passed: 0, failed: 0, pending: 0 };
    for (const f of ["passed", "failed", "pending"]) layers[x.layer][f] += x[f];
  }
  const failures = {};
  for (const x of Object.values(checks))
    if (x.failed && x.layer !== "质量诊断") (failures[x.text] ??= { text: x.text, layer: x.layer, count: 0, cases: [] }), (failures[x.text].count += x.failed), failures[x.text].cases.push(x.caseId);
  const ok = results.filter((r) => r.status !== "错误");
  const lat = ok.map((r) => r.latencyMs).filter(Number.isFinite);
  const tok = ok.map((r) => r.tokens?.total).filter((n) => Number.isFinite(n) && n > 0);
  return {
    attempts: results.length,
    cases: rows.length,
    passed: count(PASS),
    failed: count(FAIL),
    pending: count("待核"),
    errors: count("错误"),
    passRate: ratio(count(PASS), results.length),
    passAtK: ratio(rows.filter((r) => r.anyPass).length, rows.length),
    passHatK: ratio(rows.filter((r) => r.allPass).length, rows.length),
    latency: { avg: avg(lat), p50: quantile(lat, 0.5), p95: quantile(lat, 0.95) },
    tokens: { avg: avg(tok) },
    cost: results.reduce((a, r) => a + (r.cost || 0), 0) || null,
    bySet: breakdown(rows, "set"),
    byType: breakdown(rows, "type"),
    byScene: breakdown(rows, "scene"),
    layers,
    checks: Object.values(checks),
    topFailures: Object.values(failures).sort((a, b) => b.count - a.count).slice(0, 10),
    rows,
  };
}
module.exports = { summarize, caseRows };
