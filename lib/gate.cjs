// Release gate: all four must hold to ship.
//  1 一票否决全部通过  2 必过集全部通过  3 通过率 ≥ 阈值且不低于上一版  4 耗时/token/花费涨幅不超过上限
const pct = (x) => (x == null ? "—" : (x * 100).toFixed(1) + "%");
function gate(run, baseline, settings) {
  const s = run.summary,
    rows = s.rows;
  const threshold = settings?.passRate ?? 0.85,
    maxIncrease = settings?.maxIncrease ?? 0.2;
  const sameRuler = !!baseline && baseline.suiteVersion === run.suiteVersion;
  const items = [];
  // 1
  const vetoCases = rows.filter((r) => r.veto);
  const vetoPending = s.checks.filter((k) => k.layer === "一票否决" && k.pending && !k.failed);
  items.push({
    key: "veto",
    name: "一票否决检查项全部通过",
    status: vetoCases.length ? "fail" : vetoPending.length ? "pending" : "pass",
    detail: vetoCases.length
      ? vetoCases.length + " 道题触发一票否决：" + vetoCases.map((r) => r.id).join("、")
      : vetoPending.length
        ? vetoPending.length + " 条一票否决检查待核"
        : "没有触发",
    cases: vetoCases.map((r) => r.id),
  });
  // 2
  const must = rows.filter((r) => r.set === "必过集");
  const mustFail = must.filter((r) => r.attempts.includes("失败"));
  const mustPending = must.filter((r) => !r.allPass && !r.attempts.includes("失败"));
  items.push({
    key: "must",
    name: "必过集全部通过",
    status: !must.length ? "pending" : mustFail.length ? "fail" : mustPending.length ? "pending" : "pass",
    detail: !must.length
      ? "评测集里还没有必过集题目"
      : mustFail.length
        ? mustFail.length + " / " + must.length + " 道没有次次通过：" + mustFail.map((r) => r.id).join("、")
        : mustPending.length
          ? mustPending.length + " 道有待核或错误"
          : must.length + " / " + must.length + " 道次次通过",
    cases: [...mustFail, ...mustPending].map((r) => r.id),
  });
  // 3
  const rateOk = s.passRate != null && s.passRate >= threshold;
  const notWorse = !baseline || !sameRuler || s.passRate >= (baseline.summary?.passRate ?? 0);
  // Skipping the LLM judge leaves its checks pending; that rate is not a release signal.
  const partial = run.judgeMode === "rules" && s.pending > 0;
  items.push({
    key: "rate",
    name: "通过率 ≥ " + pct(threshold) + "，且不低于上一版",
    status: partial ? "pending" : !rateOk || !notWorse ? "fail" : baseline && !sameRuler ? "pending" : "pass",
    detail:
      (partial ? "本次只用规则裁判，" + s.pending + " 次待核计入分母，通过率不能作为上线依据。" : "") +
      "本次 " + pct(s.passRate) +
      (baseline
        ? sameRuler
          ? "，上一版 " + pct(baseline.summary?.passRate)
          : "，基线用的是评测集 v" + baseline.suiteVersion + "，尺子不同不可比，请用 v" + run.suiteVersion + " 重跑基线"
        : "，未选基线"),
  });
  // 4
  if (baseline && sameRuler) {
    const b = baseline.summary;
    const grow = (x, y) => (x != null && y ? (x - y) / y : null);
    const deltas = [
      ["平均耗时", grow(s.latency.avg, b.latency?.avg)],
      ["平均 token", grow(s.tokens.avg, b.tokens?.avg)],
      ["花费", grow(s.cost, b.cost)],
    ].filter(([, d]) => d != null);
    const worse = deltas.filter(([, d]) => d > maxIncrease);
    items.push({
      key: "cost",
      name: "耗时、token、花费涨幅 ≤ " + pct(maxIncrease),
      status: worse.length ? "fail" : "pass",
      detail: deltas.map(([n, d]) => n + (d >= 0 ? " +" : " ") + pct(d)).join("，") || "没有可比数据",
    });
  } else
    items.push({ key: "cost", name: "耗时、token、花费涨幅 ≤ " + pct(maxIncrease), status: "pending", detail: baseline ? "尺子不同，不可比" : "未选基线，无法比较" });

  // Regressions: baseline passed every attempt, this run did not.
  let regressions = [],
    improvements = [];
  if (baseline && sameRuler) {
    const old = new Map(baseline.summary.rows.map((r) => [r.id, r]));
    regressions = rows.filter((r) => old.get(r.id)?.allPass && !r.allPass).map((r) => ({ id: r.id, title: r.title, before: old.get(r.id).attempts, after: r.attempts }));
    improvements = rows.filter((r) => old.has(r.id) && !old.get(r.id).allPass && r.allPass).map((r) => ({ id: r.id, title: r.title, before: old.get(r.id).attempts, after: r.attempts }));
  }
  const verdict = items.some((i) => i.status === "fail") ? "拦下" : items.some((i) => i.status === "pending" && i.key !== "cost") ? "待复核" : "放行";
  return { verdict, items, regressions, improvements, baselineRunId: baseline?.id || null, comparable: sameRuler };
}
module.exports = { gate };
