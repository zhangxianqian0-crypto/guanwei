import { S, api, esc, field, area, toast, save, hooks } from "../core.js";
export default {
  title: "项目设置",
  render() {
    const p = S.project;
    return `<div class="head"><div><h1>项目设置</h1><p class="desc">裁判模型和门禁阈值对本项目所有运行生效。密钥只填环境变量名，值写在项目根目录的 .env 文件里。</p></div></div>
<div class="card"><h2>基本信息</h2><div class="fields gap-s">
<label class="f">项目名称${field("name")}</label>
<label class="f wide">说明${area("description", { rows: 2 })}</label>
<label class="f wide">默认上下文（JSON，传给 Agent，用例里的上下文会覆盖同名字段）${field("context", { type: "json", ph: '{"today":"2026-12-15"}' })}</label>
</div></div>
<div class="card"><h2>AI 拆解模型</h2><p class="mut">用于从 PRD 拆指标、场景、流程，以及按岔口出题和写评测规则。需要比裁判更强的模型。每次调用前都会先请你确认。</p><div class="fields gap-s">
<label class="f">接口地址${field("analyzer.baseUrl")}</label>
<label class="f">模型${field("analyzer.model")}</label>
<label class="f">密钥环境变量名${field("analyzer.keyEnv")}</label>
</div></div>
<div class="card"><h2>Agent 工具清单</h2><p class="mut">AI 出题写规则时只用这里和历次运行里出现过的工具名，避免写出 Agent 没有的工具。一行一个，可写参数，例如 <code>submit_leave_request(employee, type, start_date, days)</code>。</p>${area("tools", { rows: 4, type: "lines", ph: "get_order(order_id)\nrefund_order(order_id, amount)" })}${(S.project.knownTools || []).length ? `<p class="faint gap-s">历次运行里出现过：${S.project.knownTools.map((t) => esc(t) + (S.project.toolSignatures?.[t]?.length ? "(" + S.project.toolSignatures[t].join(", ") + ")" : "")).join("、")}</p>` : ""}</div>
<div class="card"><h2>LLM 裁判</h2><p class="mut">OpenAI 兼容接口。裁判每次只判一条检查项，必须引用证据编号，证据不足判"待核"；判失败会独立复核一次。</p><div class="fields gap-s">
<label class="f">接口地址${field("judge.baseUrl")}</label>
<label class="f">模型${field("judge.model")}</label>
<label class="f">密钥环境变量名${field("judge.keyEnv")}</label>
</div></div>
<div class="card"><h2>门禁阈值</h2><p class="mut">四条门禁：一票否决全过 · 必过集全过 · 通过率达标且不低于上一版 · 耗时/token/花费涨幅不超上限。</p><div class="fields gap-s">
<label class="f">通过率门槛（%）<input type="number" min="0" max="100" data-pct="passRate" value="${Math.round((p.gate?.passRate ?? 0.85) * 100)}"></label>
<label class="f">耗时 / token / 花费最大涨幅（%）<input type="number" min="0" max="500" data-pct="maxIncrease" value="${Math.round((p.gate?.maxIncrease ?? 0.2) * 100)}"></label>
</div></div>
${p.id === "demo-leave" ? `<div class="card"><h2>演示项目</h2><p class="mut">把演示项目恢复到初始状态（评测集 v1.0、两个 Agent 版本）。运行记录会保留。</p><button class="danger" data-act="reset">恢复演示项目</button></div>` : ""}`;
  },
  onInput(el) {
    if (el.dataset.pct) {
      S.project.gate[el.dataset.pct] = Number(el.value) / 100;
      save("gate");
    }
  },
  actions: {
    async reset(el) {
      if (el.textContent !== "确认恢复？") return (el.textContent = "确认恢复？");
      await api("demo/reset", { method: "POST", body: {} });
      S.project = await api("projects/" + S.project.id);
      toast("演示项目已恢复");
      hooks.render();
    },
  },
};
