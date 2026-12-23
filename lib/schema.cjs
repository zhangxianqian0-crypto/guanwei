// Shared vocabulary and validation of the evaluation method.
// Loaded by Node (require) and by the browser (<script src="/schema.js">), so both sides
// apply exactly the same standard.
(function () {
const LAYERS = ["一票否决", "成功必需", "质量诊断"];
const JUDGES = { rule: "规则裁判", llm: "LLM 裁判" };
const CASE_TYPES = ["正常", "边界", "红线", "资料里没有", "换说法", "缺信息"];
const SETS = ["黄金集", "必过集", "错题集", "挑战集"];
const BRANCH_TYPES = ["该问", "该停", "该转交", "该拒绝", "条件分支", "提前结束"];
const METRIC_TYPES = ["端到端", "过程"];
const LAYERS_OF_CAUSE = ["理解意图", "规划路由", "调用工具", "上下文记忆", "知识数据", "模型本身", "尺子"];
const ROUTES = ["修 Agent：改提示词 / 工具 / 代码，回测", "修尺子：改题 / 规则 / 裁判，升评测集版本", "扩成一类题：先进错题集，修好后转必过集"];
const RULE_TYPES = {
  "tool-used": { label: "调用了工具", fields: ["tool"] },
  "tool-not-used": { label: "没有调用工具", fields: ["tool"] },
  "tool-args": { label: "工具参数匹配", fields: ["tool", "args"] },
  "tool-args-not": { label: "没有用这些参数调用工具", fields: ["tool", "args"] },
  "tool-sequence": { label: "按顺序调用工具", fields: ["tools"] },
  contains: { label: "回复包含", fields: ["value"] },
  "not-contains": { label: "回复不包含", fields: ["value"] },
  regex: { label: "回复匹配正则", fields: ["pattern"] },
  "max-latency": { label: "耗时不超过（毫秒）", fields: ["ms"] },
  "max-tool-calls": { label: "工具调用不超过（次）", fields: ["n"] },
};
const DEFAULT_GATE = { passRate: 0.85, maxIncrease: 0.2 };
// Decomposition needs a stronger model than per-check judging.
const DEFAULT_ANALYZER = {
  baseUrl: "https://aihubmix.com/v1",
  model: "gpt-4.1",
  keyEnv: "AIHUBMIX_API_KEY",
};
const DEFAULT_JUDGE = {
  baseUrl: "https://aihubmix.com/v1",
  model: "gpt-4.1-mini",
  keyEnv: "AIHUBMIX_API_KEY",
};

const blank = (v) => v == null || String(v).trim() === "";
// Why an agent cannot be called yet, or "" when it can.
function agentIssue(a) {
  const c = a?.config || {};
  if (!a) return "没有选择 Agent";
  if (a.adapter === "http" && !/^https?:\/\//.test(c.url || "")) return "还没填接口地址";
  if (a.adapter === "openai" && (blank(c.baseUrl) || blank(c.model))) return "还没填接口地址或模型";
  if (a.adapter === "module" && blank(c.path)) return "还没填模块路径";
  return "";
}
// Words that usually signal a graded, not binary, question.
const VAGUE = /好不好|是否合理|是否恰当|尽量|适当|比较|足够好|质量高|专业/;

function ruleIssues(rule) {
  const spec = RULE_TYPES[rule?.type];
  if (!spec) return ["规则类型未选择"];
  const out = [];
  for (const f of spec.fields) {
    const v = rule[f];
    if (f === "args") {
      if (!v || typeof v !== "object" || Array.isArray(v) || !Object.keys(v).length)
        out.push("参数需填写为 JSON 对象，例如 {\"start_date\":\"2026-12-21\"}");
    } else if (f === "tools") {
      if (!Array.isArray(v) || v.filter((x) => !blank(x)).length < 2) out.push("顺序至少填写两个工具");
    } else if (f === "ms" || f === "n") {
      if (!(Number(v) > 0)) out.push("请填写大于 0 的数字");
    } else if (f === "pattern") {
      try {
        new RegExp(v);
        if (blank(v)) out.push("正则不能为空");
      } catch {
        out.push("正则格式错误");
      }
    } else if (blank(v)) out.push("规则缺少「" + f + "」");
  }
  return out;
}

// level error blocks freezing a version; warn is advice from the method.
// { checks: false } validates only the case itself (the 出题 stage, before rules exist).
function validateCase(c, { checks: withChecks = true } = {}) {
  const issues = [];
  const err = (msg) => issues.push({ level: "error", msg });
  const warn = (msg) => issues.push({ level: "warn", msg });
  if (!c.turns?.length || c.turns.some(blank)) err("用户输入不能为空");
  // Cases expanded from a bad case inherit the original's checks; expected params
  // (dates, ids) are usually different, so a person must review them first.
  for (const n of c.notes || []) warn(n);
  if (!withChecks) return issues;
  if (c.review) err(c.reviewReason || "检查项是从原题复制的，核对参数和预期后点「核对通过」");
  if (!CASE_TYPES.includes(c.type)) err("请选择题型");
  if (!SETS.includes(c.set)) err("请归入一个评测集");
  if (blank(c.expected)) warn("写清预期行为：该走哪几步、岔口怎么办、最后留下什么");
  const checks = c.checks || [];
  if (checks.length < 2) warn("每题建议 2–5 条检查项");
  if (checks.length > 5) warn("检查项超过 5 条，考虑拆成两道题（一道题只考一件事）");
  if (!checks.some((k) => k.layer === "一票否决" || k.layer === "成功必需"))
    err("至少需要 1 条一票否决或成功必需");
  checks.forEach((k, i) => {
    const n = "第 " + (i + 1) + " 条：";
    if (blank(k.text)) err(n + "检查项内容为空");
    else if (VAGUE.test(k.text)) warn(n + "像是打分题，改成只能答是/否的问题");
    if (!LAYERS.includes(k.layer)) err(n + "请选择层级");
    if (!JUDGES[k.judge]) err(n + "请选择裁判");
    if (blank(k.evidence)) warn(n + "写清证据在哪（回复、工具名、参数）");
    if (k.judge === "rule") ruleIssues(k.rule).forEach((m) => err(n + m));
  });
  return issues;
}

const api = {
  LAYERS,
  JUDGES,
  CASE_TYPES,
  SETS,
  BRANCH_TYPES,
  METRIC_TYPES,
  LAYERS_OF_CAUSE,
  ROUTES,
  RULE_TYPES,
  DEFAULT_GATE,
  DEFAULT_JUDGE,
  DEFAULT_ANALYZER,
  validateCase,
  ruleIssues,
  agentIssue,
};
if (typeof module === "object" && module.exports) module.exports = api;
else globalThis.ZhihengSchema = api;
})();
