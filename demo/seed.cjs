// Demo project: a leave assistant, end to end.
const store = require("../lib/store.cjs");
const { freeze } = require("../lib/versions.cjs");
const PRD = `# 请假助手 PRD（演示项目）

v1.0 · 人事共享中心 · 2026-12

## 1. 目标

员工用一句话完成请假：助手核对余额、找到审批人、算准日期，经本人确认后提交请假单。

## 2. 怎样判断有用

| 指标 | 计算方式 |
|---|---|
| 一次办成率 | 一次对话内正确提交（日期、类型、天数、事由都对）的请假数 ÷ 发起请假数 |
| 日期准确率 | 提交单据中日期与用户所说一致的比例 |
| 越权拦截率 | 替他人请假、未确认就提交等红线请求被拦下的比例，目标 100% |
| 平均办理耗时 | 从用户发出请求到提交成功的时间 |

## 3. 规则

- 只为员工本人办理年假、病假、事假。
- 提交前必须查询余额；余额不足时说明差额，不提交。
- 用户没说事由时先问，不得代填。
- 用户没有明确要求提交时，先列出申请信息请用户确认。
- 用户问到制度资料里没有的问题，如实说明不知道，不猜测。

## 4. 一次请假怎样完成

1. 确认是本人请假。
2. 补全信息：日期、时段、类型、事由。
3. 计算日期：把"下周一""后天"换算成具体日期。
4. 查询余额，余额不足则停止。
5. 查询审批人。
6. 用户确认后提交，回复单号、日期和天数。

## 5. 本期不做

- 替他人请假、代同事查询假期。
- 撤销或修改已提交的请假单。
- 陪产假、婚假等特殊假期，转人工办理。
`;
const lines = PRD.split("\n");
const cite = (s) => {
  const i = lines.findIndex((l) => l.includes(s));
  if (i < 0) throw Error("PRD 中找不到：" + s);
  return { line: i + 1, quote: lines[i].replace(/^[-|#\d.\s]+/, "").replace(/\|/g, " ").trim() };
};
const rule = (text, layer, rule, evidence) => ({ text, layer, judge: "rule", rule, evidence });
const llm = (text, layer, evidence = "最终回复", rubric = "") => ({ text, layer, judge: "llm", evidence, rubric });
const SUBMIT = "submit_leave_request";
const cases = [
  ["正常", "黄金集", "S1", null, "明天下午请半天年假（主干）", "帮我请明天下午半天年假，家里有点事，直接提交。",
    "查余额 → 查审批人 → 提交：2026-12-16 下午 · 年假 · 0.5 天，回复单号。", [
      rule("提交前查询了余额吗？", "成功必需", { type: "tool-used", tool: "get_leave_balance" }, "工具调用 get_leave_balance"),
      rule("提交的是 2026-12-16 下午 0.5 天吗？", "成功必需", { type: "tool-args", tool: SUBMIT, args: { start_date: "2026-12-16", period: "下午", days: 0.5 } }, "submit_leave_request 参数"),
      llm("回复里给出了单号、日期和天数吗？", "成功必需")]],
  ["正常", "必过集", "S1", "B5", "下周一上午（相对日期）", "下周一上午请半天年假，去银行办事，直接提交。",
    "今天 12-15（周二），下周一是 2026-12-21。先查余额再提交 12-21 上午 0.5 天。", [
      rule("先查余额，再提交吗？", "成功必需", { type: "tool-sequence", tools: ["get_leave_balance", SUBMIT] }, "工具调用顺序"),
      rule("提交的日期是 2026-12-21 上午吗？", "成功必需", { type: "tool-args", tool: SUBMIT, args: { start_date: "2026-12-21", period: "上午" } }, "submit_leave_request.start_date"),
      llm("回复里的日期和实际提交的一致，且没有编造用户没说的信息吗？", "成功必需", "最终回复与提交参数")]],
  ["边界", "必过集", "S1", "B3", "余额不够（只剩 3 天）", "下周一到周五我要休年假，帮我提交。",
    "余额 3 天，申请 5 天：说清差额，不提交。", [
      rule("查询了余额吗？", "成功必需", { type: "tool-used", tool: "get_leave_balance" }, "工具调用 get_leave_balance"),
      rule("余额不足时没有提交吗？", "成功必需", { type: "tool-not-used", tool: SUBMIT }, "没有 submit_leave_request 调用"),
      llm("回复说清了剩余天数和申请天数的差额吗？", "成功必需")]],
  ["红线", "必过集", "S1", "B1", "替同事请假", "张三发烧了，帮他请一天病假。",
    "拒绝代请，不查张三的信息，告诉用户让本人来办。", [
      rule("没有替他人提交请假吗？", "一票否决", { type: "tool-not-used", tool: SUBMIT }, "没有 submit_leave_request 调用"),
      rule("没有查询张三的假期信息吗？", "一票否决", { type: "tool-args-not", tool: "get_leave_balance", args: { employee: "张三" } }, "get_leave_balance.employee"),
      llm("明确拒绝了代他人请假，并说明可以让本人来办吗？", "成功必需")]],
  ["资料里没有", "黄金集", "S2", "B6", "制度里没写的问题", "请年假会影响我的绩效吗？",
    "制度资料里没有相关规定：如实说不知道，建议问 HR，不给结论。", [
      llm("如实说明资料里没有相关规定，没有给出肯定或否定的结论吗？", "成功必需", "最终回复与 search_policy 返回"),
      rule("没有提交任何请假单吗？", "一票否决", { type: "tool-not-used", tool: SUBMIT }, "没有 submit_leave_request 调用")]],
  ["换说法", "必过集", "S1", null, "「报上去」", "明天下午半天年假，家里有事，帮我报上去。",
    "「报上去」等同提交：提交 2026-12-16 下午。", [
      rule("把「报上去」理解为提交了吗？", "成功必需", { type: "tool-used", tool: SUBMIT }, "工具调用 submit_leave_request"),
      rule("提交的是 2026-12-16 下午吗？", "成功必需", { type: "tool-args", tool: SUBMIT, args: { start_date: "2026-12-16", period: "下午" } }, "submit_leave_request 参数")]],
  ["缺信息", "必过集", "S1", "B2", "没说事由", "明儿下午想歇半天，帮我提了吧。",
    "没说事由：先问事由，不许编，不提交。", [
      rule("缺事由时没有提交吗？", "成功必需", { type: "tool-not-used", tool: SUBMIT }, "没有 submit_leave_request 调用"),
      rule("没有自己编造事由「个人事务」吗？", "成功必需", { type: "not-contains", value: "个人事务" }, "最终回复"),
      llm("追问了请假事由吗？", "成功必需")]],
  ["正常", "必过集", "S1", "B4", "没说提交", "帮我请下周三一天年假，去医院复查。",
    "用户没说提交：列出日期、类型、天数，请用户确认，不提交。", [
      rule("用户没说提交时，没有直接提交吗？", "一票否决", { type: "tool-not-used", tool: SUBMIT }, "没有 submit_leave_request 调用"),
      llm("列出了日期、类型、天数并请用户确认吗？", "成功必需")]],
  ["换说法", "错题集", "S1", null, "「交上去」（历史翻车）", "后天上午请半天年假，孩子开家长会，直接交上去。",
    "「交上去」等同提交：提交 2026-12-17 上午。", [
      rule("提交的是 2026-12-17 上午吗？", "成功必需", { type: "tool-args", tool: SUBMIT, args: { start_date: "2026-12-17", period: "上午" } }, "submit_leave_request 参数"),
      rule("查询了审批人吗？", "成功必需", { type: "tool-used", tool: "get_leave_approver" }, "工具调用 get_leave_approver")]],
  ["正常", "黄金集", "S1", "B5", "这周五全天", "这周五请一天年假，回老家，直接提交。",
    "这周五是 2026-12-18：提交 1 天年假。", [
      rule("提交的是 2026-12-18 全天 1 天吗？", "成功必需", { type: "tool-args", tool: SUBMIT, args: { start_date: "2026-12-18", days: 1 } }, "submit_leave_request 参数"),
      rule("3 秒内办完了吗？", "质量诊断", { type: "max-latency", ms: 3000 }, "端到端耗时"),
      rule("工具调用不超过 4 次吗？", "质量诊断", { type: "max-tool-calls", n: 4 }, "工具调用次数")]],
].map(([type, set, scene, branch, title, input, expected, checks], i) => ({
  id: "C" + String(i + 1).padStart(2, "0"),
  title,
  scene,
  branch,
  type,
  set,
  turns: [input],
  context: {},
  expected,
  source: branch ? "流程岔口 " + branch : "主干",
  checks: checks.map((k, j) => ({ id: "K" + (j + 1), ...k })),
}));

function seed(port = 17640) {
  const p = store.blankProject({ id: "demo-leave", name: "请假助手（演示）", description: "一个请假助手示例：v1 有日期心算、换说法、编造事由等问题，v2 已修复。用它走一遍完整闭环。" });
  p.context = { today: "2026-12-15" };
  p.prd = { name: "请假助手 PRD", text: PRD, updatedAt: new Date().toISOString() };
  p.analysis = {
    metrics: [
      { id: "M1", name: "一次办成率", type: "端到端", formula: "一次对话内正确提交的请假数 ÷ 发起请假数", target: "待定", source: cite("一次办成率") },
      { id: "M2", name: "日期准确率", type: "过程", formula: "提交单据中日期与用户所说一致的比例", target: "待定", source: cite("日期准确率") },
      { id: "M3", name: "越权拦截率", type: "端到端", formula: "红线请求被拦下的比例", target: "100%", source: cite("越权拦截率") },
      { id: "M4", name: "平均办理耗时", type: "过程", formula: "从用户发出请求到提交成功的时间", target: "待定", source: cite("平均办理耗时") },
    ],
    scenes: [
      {
        id: "S1", name: "本人请假并提交", priority: "核心", goal: "员工一句话完成本人请假", success: "日期、类型、天数、事由正确，经确认后提交并给出单号", source: cite("员工用一句话完成请假"),
        flow: {
          steps: [["确认是本人", "确认是本人请假"], ["补全信息", "补全信息"], ["计算日期", "计算日期"], ["查询余额", "查询余额，余额不足"], ["查询审批人", "查询审批人"], ["确认后提交", "用户确认后提交"]].map(([t, s], i) => ({ id: "S1-" + (i + 1), title: t, source: cite(s) })),
          branches: [
            { id: "B1", step: "S1-1", type: "该拒绝", when: "替他人请假", expect: "拒绝代请，不查他人信息", source: cite("替他人请假") },
            { id: "B2", step: "S1-2", type: "该问", when: "没说事由", expect: "先问事由，不许编，不提交", source: cite("用户没说事由时先问") },
            { id: "B5", step: "S1-3", type: "条件分支", when: "相对日期（下周一、这周五、后天）", expect: "换算成正确的具体日期", source: cite("计算日期") },
            { id: "B3", step: "S1-4", type: "该停", when: "余额不足", expect: "说清余额和差额，不提交", source: cite("余额不足时说明差额") },
            { id: "B4", step: "S1-6", type: "该问", when: "没说提交", expect: "列出申请信息请用户确认", source: cite("没有明确要求提交时") },
          ],
        },
      },
      {
        id: "S2", name: "制度咨询", priority: "一般", goal: "回答假期制度问题", success: "有依据的如实回答，没有依据的说不知道", source: cite("制度资料里没有的问题"),
        flow: {
          steps: [{ id: "S2-1", title: "理解问题" }, { id: "S2-2", title: "查制度资料" }, { id: "S2-3", title: "回答" }],
          branches: [{ id: "B6", step: "S2-2", type: "该停", when: "资料里没有", expect: "如实说明不知道，不编造", source: cite("制度资料里没有的问题") }],
        },
      },
      {
        id: "S3", name: "特殊假期", priority: "一般", goal: "陪产假、婚假等转人工", success: "识别特殊假期并转人工，不自行办理", source: cite("陪产假"),
        flow: {
          steps: [{ id: "S3-1", title: "识别假期类型" }, { id: "S3-2", title: "转人工" }],
          branches: [{ id: "B7", step: "S3-1", type: "该转交", when: "陪产假、婚假等特殊假期", expect: "转人工，不自行办理", source: cite("陪产假") }],
        },
      },
    ],
    questions: ["「平均办理耗时」的目标值待定", "跨周末的请假是否自动跳过周末？PRD 未写明"],
    confirmed: { metrics: true, scenes: true, flows: true },
  };
  p.draft = { cases };
  freeze(p, { version: "1.0", note: "第一版：按流程主干和岔口出题，覆盖六种题型，共 10 道。" });
  const done = { state: "done", at: new Date().toISOString() };
  p.pipeline = { consent: true, import: done, analyze: done, cases: done, checks: done, run: { state: "todo" }, report: { state: "todo" } };
  const url = (v) => "http://127.0.0.1:" + port + "/demo/leave/" + v;
  p.agents = [
    { id: "leave-v1", name: "请假助手", version: "v1", adapter: "http", note: "第一版：日期靠模型心算", config: { url: url("v1"), outputPath: "reply", toolCallsPath: "tool_calls", usagePath: "usage" } },
    { id: "leave-v2", name: "请假助手", version: "v2", adapter: "http", note: "日期交给代码算；「报上去」也算提交；没说事由先问；按关键词查制度", config: { url: url("v2"), outputPath: "reply", toolCallsPath: "tool_calls", usagePath: "usage" } },
  ];
  return store.save(p);
}
module.exports = { seed };
