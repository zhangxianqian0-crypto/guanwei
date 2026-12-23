// Agent 接入：版本 + 接入方式 + 连通测试。
import { S, api, esc, field, area, pick, save, flush, hooks, toast, go, tag, ms } from "../core.js";
const ADAPTERS = { http: "HTTP 接口", openai: "OpenAI 兼容接口", module: "本地模块" };
const list = () => S.project.agents;
const idx = () => list().findIndex((a) => a.id === S.route.arg);
let probe = null,
  probeMsg = "";
function adapterFields(i, a) {
  const P = "agents." + i + ".config";
  if (a.adapter === "http")
    return `<div class="fields">
<label class="f wide">接口地址${field(P + ".url", { ph: "https://your-agent/api/chat" })}</label>
<label class="f">回复字段路径${field(P + ".outputPath", { ph: "reply" })}</label>
<label class="f">工具调用字段路径${field(P + ".toolCallsPath", { ph: "tool_calls" })}</label>
<label class="f">token 用量字段路径${field(P + ".usagePath", { ph: "usage" })}</label>
<label class="f">密钥环境变量名（可选）${field(P + ".keyEnv", { ph: "AGENT_API_KEY" })}</label>
<label class="f">输入字段名${field(P + ".inputField", { ph: "message" })}</label>
<label class="f">历史字段名${field(P + ".historyField", { ph: "history" })}</label>
<label class="f">上下文字段名${field(P + ".contextField", { ph: "context" })}</label>
<label class="f">超时（毫秒）${field(P + ".timeoutMs", { type: "number", ph: "120000" })}</label>
<label class="f wide">额外请求头（JSON）${field(P + ".headers", { type: "json", ph: '{"X-Env":"staging"}' })}</label>
</div>`;
  if (a.adapter === "openai")
    return `<div class="fields">
<label class="f">接口地址${field(P + ".baseUrl", { ph: "https://aihubmix.com/v1" })}</label>
<label class="f">模型${field(P + ".model", { ph: "gpt-4.1-mini" })}</label>
<label class="f">密钥环境变量名${field(P + ".keyEnv", { ph: "AIHUBMIX_API_KEY" })}</label>
<label class="f wide">系统提示词${area(P + ".system", { rows: 4 })}</label></div>
<p class="note amber gap-s">OpenAI 兼容接口只能拿到回复和模型发起的 tool_calls，拿不到工具的真实执行结果，工具类规则检查会受限。</p>`;
  return `<div class="fields"><label class="f wide">模块路径（相对项目根目录，或绝对路径）${field(P + ".path", { ph: "my-agent/adapter.cjs" })}</label></div>
<pre>module.exports = async ({ message, history, context }) => ({
  reply: "回复文本",
  tool_calls: [{ name: "工具名", args: {...}, result: {...} }],
  usage: { prompt_tokens: 0, completion_tokens: 0 }
});</pre>`;
}
function probeView() {
  if (!probe) return "";
  if (!probe.ok) return `<div class="note red gap-s">连不上：${esc(probe.error)}</div>`;
  return `<div class="note ${probe.hasTrajectory ? "green" : "amber"} gap-s">${probe.hasTrajectory ? "✓ 连通，并返回了工具调用记录，可以做过程评测。" : "连通了，但没有返回工具调用记录：只能做端到端评测，工具类规则检查都会失败。"} 耗时 ${ms(probe.latencyMs)}</div>
<div class="turn"><div class="u">Agent 回复</div><div class="a">${esc(probe.output)}</div></div>
${probe.toolCalls.map((t) => `<div class="toolcall"><code>${esc(t.name)}</code> ${esc(JSON.stringify(t.args))}</div>`).join("")}`;
}
function editor() {
  const i = idx();
  if (i < 0) return `<div class="empty"><h3>选择左侧的 Agent 版本，或添加一个</h3></div>`;
  const a = list()[i];
  return `<div class="editor">
<div class="row"><span class="tag navy">${esc(a.id)}</span><span class="push"></span><button class="small danger" data-act="del">删除</button></div>
<div class="fields"><label class="f">名称${field("agents." + i + ".name", { ph: "请假助手" })}</label><label class="f">版本${field("agents." + i + ".version", { ph: "v2" })}</label>
<label class="f wide">这一版改了什么（会写进一页报告）${field("agents." + i + ".note", { ph: "例如：日期交给代码算；「报上去」也算提交" })}</label></div>
<div class="section-title">接入方式</div>
<span class="seg">${Object.entries(ADAPTERS).map(([k, l]) => `<button class="${a.adapter === k ? "on" : ""}" data-act="adapter" data-v="${k}">${l}</button>`).join("")}</span>
<div class="gap-s">${adapterFields(i, a)}</div>
<div class="section-title">连通测试</div>
<div class="row nowrap"><input id="probeMsg" class="grow" value="${esc(probeMsg)}" placeholder="发一句测试输入，例如：下周一上午请半天年假，去银行办事，直接提交。"><button class="primary" data-act="probe">发送</button></div>
<div id="probeOut">${probeView()}</div>
<details class="gap"><summary>观微 HTTP 协议</summary><p class="mut">观微每一轮 POST：</p><pre>{ "message": "本轮用户输入",
  "history": [{"role":"user","content":"..."},{"role":"assistant","content":"..."}],
  "context": { "today": "2026-12-15" },
  "session_id": "..." }</pre><p class="mut">Agent 返回（字段路径可在上面配置）：</p><pre>{ "reply": "回复文本",
  "tool_calls": [{ "name": "submit_leave_request", "args": {"start_date":"2026-12-21"}, "result": {...}, "ok": true }],
  "usage": { "prompt_tokens": 1200, "completion_tokens": 300 } }</pre><p class="mut">要做过程评测（工具、参数、顺序），必须返回 tool_calls。密钥只填环境变量名，值写在项目根目录的 .env 文件里。</p></details>
</div>`;
}
export default {
  title: "Agent 接入",
  render() {
    if (!S.route.arg && list().length) S.route.arg = list()[0].id;
    return `<div class="head"><div class="grow"><h1>Agent 接入</h1><p class="desc">每个要比较的版本单独登记（v1、v2…）。评测时选 Agent 版本 × 评测集版本。每次改动写清"这一版改了什么"，报告里会用到。</p></div><button data-act="add">＋ 添加 Agent 版本</button><button data-act="toRun">去评测流水线 →</button></div>
<div class="split"><div class="list">${list()
      .map((a) => `<div class="item ${a.id === S.route.arg ? "sel" : ""}" data-act="open" data-id="${esc(a.id)}"><div class="grow"><span class="t">${esc(a.name || "未命名")} ${esc(a.version || "")}</span><small>${ADAPTERS[a.adapter] || a.adapter} · ${esc(a.note || "")}</small></div></div>`)
      .join("") || '<div class="empty" style="border:0">还没有 Agent</div>'}</div>
<div class="sticky">${editor()}</div></div>`;
  },
  onInput(el) {
    if (el.id === "probeMsg") probeMsg = el.value;
  },
  actions: {
    open(el) {
      probe = null;
      go("agents", el.dataset.id);
    },
    toRun: () => go("pipeline", "run"),
    add() {
      const last = list().at(-1);
      const a = last
        ? { ...structuredClone(last), id: "a-" + Math.random().toString(36).slice(2, 8), version: "", note: "" }
        : { id: "a-" + Math.random().toString(36).slice(2, 8), name: "", version: "v1", adapter: "http", note: "", config: { outputPath: "reply", toolCallsPath: "tool_calls", usagePath: "usage" } };
      list().push(a);
      save("agents");
      probe = null;
      go("agents", a.id);
    },
    del(el) {
      if (el.textContent !== "确认删除？") return (el.textContent = "确认删除？");
      list().splice(idx(), 1);
      save("agents");
      go("agents", list()[0]?.id || "");
    },
    adapter(el) {
      const a = list()[idx()];
      a.adapter = el.dataset.v;
      a.config ??= {};
      save("agents");
      hooks.refresh();
    },
    async probe(el) {
      await flush();
      el.disabled = true;
      document.getElementById("probeOut").innerHTML = '<p class="mut">发送中…</p>';
      try {
        probe = await api("projects/" + S.project.id + "/agents/" + S.route.arg + "/probe", { method: "POST", body: { message: probeMsg || "你好" } });
      } catch (e) {
        probe = { ok: false, error: e.message };
      }
      el.disabled = false;
      document.getElementById("probeOut").innerHTML = probeView();
    },
  },
};
