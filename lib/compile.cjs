// Frozen eval set + agent version -> promptfoo test suite.
const path = require("node:path");
const PROVIDER = "file://" + path.join(__dirname, "provider.cjs");
const RULES = "file://" + path.join(__dirname, "rules.cjs");
const JUDGE = "file://" + path.join(__dirname, "judge.cjs");

function assertion(check, c, opts) {
  const base = { metric: check.layer, ...(check.layer === "质量诊断" ? { weight: 0 } : {}) };
  if (check.judge === "llm")
    return {
      ...base,
      type: "javascript",
      value: JUDGE,
      config: {
        checkId: check.id,
        text: check.text,
        rubric: check.rubric || "",
        evidence: check.evidence || "",
        expected: c.expected || "",
        judge: opts.judge,
        mode: opts.judgeMode,
      },
    };
  const r = check.rule || {};
  switch (r.type) {
    case "tool-used":
      return { ...base, type: "trajectory:tool-used", value: r.tool };
    case "tool-not-used":
      return { ...base, type: "not-trajectory:tool-used", value: r.tool };
    case "tool-args":
      return { ...base, type: "trajectory:tool-args-match", value: { name: r.tool, args: r.args, mode: "partial" } };
    case "tool-args-not":
      return { ...base, type: "not-trajectory:tool-args-match", value: { name: r.tool, args: r.args, mode: "partial" } };
    case "tool-sequence":
      return { ...base, type: "trajectory:tool-sequence", value: { steps: r.tools.filter(Boolean), mode: "in_order" } };
    case "contains":
      return { ...base, type: "contains", value: r.value };
    case "not-contains":
      return { ...base, type: "not-contains", value: r.value };
    case "regex":
      return { ...base, type: "regex", value: r.pattern };
    case "max-latency":
      return { ...base, type: "latency", threshold: Number(r.ms) };
    case "max-tool-calls":
      return { ...base, type: "javascript", value: RULES, config: { type: r.type, n: Number(r.n) } };
    default:
      throw Error(c.id + " 的检查项「" + check.text + "」规则未配置");
  }
}

const TRAJECTORY = /^tool-/;
const usesTrajectory = (c) => c.checks.some((k) => k.judge === "rule" && TRAJECTORY.test(k.rule?.type || ""));
const INTEGRITY = { type: "javascript", value: RULES, config: { type: "trace-integrity" }, metric: "轨迹完整性", weight: 0 };

function compile(project, version, agent, opts = {}) {
  const options = { judge: project.judge, judgeMode: opts.judgeMode || "full" };
  const cases = opts.caseIds ? version.cases.filter((c) => opts.caseIds.includes(c.id)) : version.cases;
  return {
    description: "观微 · " + project.name + " · 评测集 v" + version.version + " · " + agent.name + " " + agent.version,
    tracing: { enabled: true },
    writeLatestResults: true,
    prompts: [{ raw: "{{input}}", label: "用户输入" }],
    providers: [
      {
        id: PROVIDER,
        label: agent.name + " " + agent.version,
        config: { agent: { id: agent.id, name: agent.name, version: agent.version, adapter: agent.adapter, config: agent.config } },
      },
    ],
    tests: cases.map((c) => ({
      description: c.id + " " + c.title,
      vars: {
        case_id: c.id,
        input: c.turns[0],
        turns: JSON.stringify(c.turns),
        context: JSON.stringify({ ...(project.context || {}), ...(c.context || {}) }),
      },
      metadata: { caseId: c.id, set: c.set, type: c.type, scene: c.scene || "" },
      assert: [...c.checks.map((k) => assertion(k, c, options)), ...(usesTrajectory(c) ? [INTEGRITY] : [])],
    })),
  };
}
module.exports = { compile, assertion, usesTrajectory, TRAJECTORY };
