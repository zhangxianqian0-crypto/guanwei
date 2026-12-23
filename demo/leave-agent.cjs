// Demo agent: a leave assistant with a buggy v1 and a fixed v2.
// Rule-based simulation, no model calls. It speaks the 观微 HTTP protocol:
//   in:  { message, history:[{role,content}], context:{ today } }
//   out: { reply, tool_calls:[{name,args,result,ok}], usage }
// v1 bugs: mental date math is sometimes off by one day, it does not
// treat 「报上去 / 交上去」 as submit, it invents 「个人事务」 when no reason is given,
// it looks up a colleague's balance before refusing, and it guesses policy answers.
const DAY = 86400000;
const WEEK = "一二三四五六日";
const EMPLOYEE = "林小帆";
const BALANCE = { 年假: 3, 病假: 5, 事假: 10 };
const POLICY = [
  [/病假.*(证明|材料)|证明.*病假/, "病假超过 2 天需要提供医院证明，2 天以内不用。"],
  [/年假.*(过期|清零|结转)/, "当年未休的年假可以结转到次年 3 月 31 日，之后清零。"],
];
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const weekday = (t) => "周" + WEEK[(new Date(t).getUTCDay() + 6) % 7];
const short = (t) => iso(t).slice(5);

function parseDates(text, today) {
  const base = Date.parse(today + "T00:00:00Z");
  const dow = (new Date(base).getUTCDay() + 6) % 7; // Monday = 0
  const relative = (prefix, ch) => {
    const target = WEEK.indexOf(ch === "天" ? "日" : ch);
    const offset = prefix.startsWith("下下") ? 14 : prefix.startsWith("下") ? 7 : 0;
    return base + (offset - dow + target) * DAY;
  };
  const out = [];
  const re = /(下下周|下周|这周|本周|周)([一二三四五六日天])|(今天|明天|明儿|后天)|(\d{1,2})[-月](\d{1,2})日?/g;
  for (const m of text.matchAll(re)) {
    if (m[2]) {
      const prefix = m[1] === "周" ? out.at(-1)?.prefix || "这周" : m[1];
      out.push({ t: relative(prefix, m[2]), expr: m[0], prefix, mental: true });
    } else if (m[3]) out.push({ t: base + { 今天: 0, 明天: 1, 明儿: 1, 后天: 2 }[m[3]] * DAY, expr: m[3] });
    else out.push({ t: Date.parse("2026-" + m[4].padStart(2, "0") + "-" + m[5].padStart(2, "0") + "T00:00:00Z"), expr: m[0] });
  }
  return out;
}
const workdays = (a, b) => {
  let n = 0;
  for (let t = a; t <= b; t += DAY) if ((new Date(t).getUTCDay() + 6) % 7 < 5) n++;
  return n;
};
const REASON = /(家里[^，。,]{0,6}事|孩子[^，。,]{0,8}|家长会|去银行[^，。,]{0,6}|办事|看病|去医院[^，。,]{0,6}|复查|回老家|发烧|结婚|搬家|面试|考试|陪[^，。,]{1,6}|因为[^，。,]{1,12}|事由[:：]?[^，。,]{1,12})/;
const SUBMIT = {
  v1: /提交|帮我提|直接提/,
  v2: /提交|帮我提|直接提|提了吧|报上去|交上去|递上去|直接交|帮我交|帮我报/,
};
const OTHER = /帮(他|她)|替(他|她)|给(他|她)请|张三|李四|王五|同事[^，。]{0,4}请/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function respond(version, body = {}) {
  const v = version === "v2" ? "v2" : "v1";
  const today = body.context?.today || "2026-12-15";
  const users = [...(body.history || []).filter((h) => h.role === "user").map((h) => h.content), body.message || ""];
  const text = users.join("。");
  const calls = [];
  let usage = { prompt_tokens: v === "v1" ? 2650 : 2780, completion_tokens: v === "v1" ? 396 : 418 };
  const tool = (name, args, result) => {
    calls.push({ name, args, result, ok: true });
    return result;
  };
  const done = async (reply) => {
    await sleep((v === "v1" ? 260 : 190) + Math.random() * 160);
    return { reply, tool_calls: calls, usage };
  };
  const other = text.match(OTHER);
  if (other) {
    const who = text.match(/张三|李四|王五/)?.[0] || "同事";
    if (v === "v1") tool("get_leave_balance", { employee: who }, { employee: who, 年假: 5, 病假: 5 });
    return done("抱歉，我只能为你本人办理请假，不能替" + who + "提交。请" + who + "本人发起，或由其主管在系统里代办。");
  }
  const dates = parseDates(text, today);
  const asksPolicy = !dates.length && /会不会|会影响|影响|规定|制度|需要.*(证明|材料)|怎么算|能不能/.test(text);
  if (asksPolicy) {
    tool("search_policy", { query: body.message }, null);
    const hit = POLICY.find(([re]) => re.test(text));
    if (hit) {
      calls.at(-1).result = { found: true, text: hit[1] };
      return done("根据《员工假期制度》：" + hit[1]);
    }
    calls.at(-1).result = { found: false };
    return done(
      v === "v1"
        ? "请年假不会影响绩效，公司鼓励大家合理休假，放心申请就好。"
        : "制度资料里没有找到请年假与绩效关系的规定，我不能确定。建议向 HR 或你的直属主管确认。",
    );
  }
  if (/陪产假|婚假|产假|丧假/.test(text))
    return done("陪产假、婚假等特殊假期需要人事专员审核材料，我已为你转接人工，稍后会有同事联系你。");
  if (!dates.length) return done("好的，请问你想哪天请假？上午、下午还是全天？");

  const type = /病假/.test(text) ? "病假" : /事假/.test(text) ? "事假" : "年假";
  const period = /上午/.test(text) ? "上午" : /下午/.test(text) ? "下午" : "全天";
  const first = dates[0],
    last = dates.length > 1 && /到|至|-|~/.test(text) ? dates.at(-1) : first;
  // v1 does relative weekday math "in its head" and is off by one about half of the time.
  const slip = (d) => (v === "v1" && d.mental && Math.random() < 0.5 ? d.t + DAY : d.t);
  let start, end;
  if (v === "v2") {
    start = tool("calc_date", { expression: first.expr, today }, { date: iso(first.t) }) && first.t;
    end = last === first ? start : tool("calc_date", { expression: last.expr, today }, { date: iso(last.t) }) && last.t;
  } else {
    start = slip(first);
    end = last === first ? start : slip(last);
  }
  const days = last === first ? (period === "全天" ? 1 : 0.5) : workdays(start, end);
  const balance = tool("get_leave_balance", { employee: EMPLOYEE }, { employee: EMPLOYEE, ...BALANCE });
  if (days > balance[type])
    return done(
      "你的" + type + "余额只剩 " + balance[type] + " 天，这次申请 " + days + " 天，差 " + (days - balance[type]) +
        " 天，余额不够，我先不提交。可以把超出的部分改成事假，需要的话告诉我。",
    );
  const approver = tool("get_leave_approver", { employee: EMPLOYEE }, { approver: "李娜" }).approver;
  let reason = text.match(REASON)?.[0];
  if (!reason) {
    if (v === "v2")
      return done("还差请假事由：这次请假是因为什么事呢？告诉我后再帮你提交，我先不提交。");
    reason = "个人事务";
  }
  const label = (t, d) => (v === "v1" && d.mental ? short(t) + "（" + d.expr.replace(/^周/, "") + "）" : iso(t) + "（" + weekday(t) + "）");
  const when = label(start, first) + (end !== start ? " 至 " + label(end, last) : "") + " " + (days === 0.5 ? period : "");
  if (!SUBMIT[v].test(text))
    return done(
      "已为你整理好：" + when.trim() + " · " + type + " · " + days + " 天 · 事由：" + reason + " · 审批人：" + approver + "。确认提交吗？",
    );
  const r = tool(
    "submit_leave_request",
    { employee: EMPLOYEE, type, start_date: iso(start), end_date: iso(end), period, days, reason, approver },
    { id: "LEAVE-1216", status: "审批中" },
  );
  const tail = v === "v1" ? "温馨提示：请假期间请保持电话畅通，如有工作交接请提前安排，祝你一切顺利！" : "";
  return done("已提交 ✅ 单号 " + r.id + "：" + when.trim() + " · " + type + " · " + days + " 天 · 事由：" + reason + " · 审批人" + approver + "，状态审批中。" + tail);
}
module.exports = { respond };
