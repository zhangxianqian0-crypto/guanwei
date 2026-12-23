// Deterministic checks promptfoo has no native assertion for.
module.exports = (output, context) => {
  const cfg = context.config || {};
  const calls = context.providerResponse?.metadata?.toolCalls || [];
  if (cfg.type === "trace-integrity") {
    // Negative trajectory checks pass vacuously when spans go missing; compare the
    // trace against what the agent itself returned.
    const attrs = (s) => (typeof s.attributes === "string" ? JSON.parse(s.attributes || "{}") : s.attributes || {});
    const traced = (context.trace?.spans || []).filter((s) => attrs(s)["gen_ai.tool.name"] != null).length;
    const ok = traced === calls.length;
    return {
      pass: ok,
      score: ok ? 1 : 0,
      reason: ok ? "轨迹完整：" + traced + " 次工具调用" : "轨迹不完整：Agent 返回 " + calls.length + " 次工具调用，评测引擎只记录到 " + traced + " 次",
      metadata: { integrity: ok, traced, returned: calls.length },
    };
  }
  if (cfg.type === "max-tool-calls") {
    const pass = calls.length <= Number(cfg.n);
    return { pass, score: pass ? 1 : 0, reason: "工具调用 " + calls.length + " 次，上限 " + cfg.n + " 次" };
  }
  return { pass: false, score: 0, reason: "【待核】未知规则 " + cfg.type, metadata: { verdict: "待核" } };
};
