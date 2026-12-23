// ⑦ Bad Case 回流：记七样 → 倒着查归因（先怀疑尺子）→ 修 Agent 或修尺子 → 扩成一类题 → 升版本。
import { S, SCHEMA, esc, field, area, pick, save, hooks, toast, go, tag, fmtTime, drawer, closeDrawer, nextId, latestVersion } from "../core.js";
const ROUTES = SCHEMA.ROUTES;
const JUDGMENTS = ["错", "对（判错了）", "尺子问题", "待确认"];
const SOURCES = ["离线评测", "人工抽查", "用户点踩", "线上监控", "同学试用"];
const STATES = ["待处理", "处理中", "已关闭"];
const ledger = () => (S.project.ledger ??= []);
const stCls = { 待处理: "red", 处理中: "amber", 已关闭: "green" };

function editor(i) {
  const e = ledger()[i],
    P = "ledger." + i;
  const cats = [...new Set(ledger().map((x) => x.category).filter(Boolean))];
  const body = `<div class="row"><span class="tag navy">${esc(e.id)}</span>${e.runId ? `<a href="#/${S.project.id}/report/${e.runId}">来自 ${esc(e.agentLabel || "")} 的报告 →</a>` : ""}<small class="push faint">${fmtTime(e.createdAt)}</small></div>
<div class="section-title">一条 Case 记七样</div>
<div class="fields">
<label class="f wide">① 原话${area(P + ".input", { rows: 2 })}</label>
<label class="f">② 从哪来${pick(P + ".source", SOURCES)}</label>
<label class="f">关联用例${field(P + ".caseId", { ph: "例如 C07" })}</label>
<label class="f wide">③ Agent 做了什么${area(P + ".behavior", { rows: 3 })}</label>
${e.tools ? `<p class="faint wide" style="margin:0">工具：${esc(e.tools)}</p>` : ""}
<label class="f">④ 对还是错${pick(P + ".judgment", JUDGMENTS)}</label>
<label class="f">⑤ 错在哪一步（哪条检查没过）${field(P + ".failedCheck")}</label>
<label class="f">⑥ 归哪一类<input list="cats" data-path="${P}.category" value="${esc(e.category || "")}" placeholder="例如：相对日期算错"><datalist id="cats">${cats.map((c) => `<option value="${esc(c)}">`).join("")}</datalist></label>
<label class="f">错在哪一层（归因）${pick(P + ".cause", SCHEMA.LAYERS_OF_CAUSE, { blank: "请选择" })}</label>
<label class="f wide">⑦ 去哪${pick(P + ".route", ROUTES, { blank: "请选择" })}</label>
<label class="f wide">备注 / 改法${area(P + ".note", { rows: 2, ph: "例如：日期交给代码算（加 calc_date 工具），不让模型心算" })}</label>
<label class="f">状态${pick(P + ".status", STATES)}</label>
</div>
<div class="note gap"><b>倒着查四步</b>：哪条检查没过 → 出在哪一步 → 看那段记录 → 定到哪一层。<br><b>先怀疑尺子</b>：题写清楚了吗？规则太死或太松吗？裁判判对了吗？是尺子的问题就选「尺子」，改题或检查项，而不是改 Agent。</div>
<div class="section-title">扩成一组题（同样的坑不踩第二次）</div>
<p class="mut">一行一个新说法，会复制原题的检查项，放进错题集，等你在用例设计里核对。</p>
<textarea id="variants" rows="4" placeholder="下周三上午请半天年假，去银行，直接提交&#10;后天请一天年假，回老家，直接提交&#10;这周五下午请半天年假，孩子开家长会，直接提交"></textarea>
${e.newCases?.length ? `<p class="gap-s">已扩出：${e.newCases.map((id) => `<a href="#/${S.project.id}/pipeline/design/${id}">${esc(id)}</a>`).join("、")}</p>` : ""}`;
  drawer(
    "Bad Case · " + esc(e.id),
    body,
    `<button class="primary" data-act="expand" data-i="${i}">扩成新题</button><button data-act="fixRuler" data-i="${i}">修改原题 / 检查项 →</button><span class="push"></span><button class="danger" data-act="remove" data-i="${i}">删除</button>`,
  );
}
export default {
  title: "Bad Case 台账",
  render() {
    const L = ledger();
    const open = L.filter((x) => x.status !== "已关闭").length;
    const causes = SCHEMA.LAYERS_OF_CAUSE.map((c) => [c, L.filter((x) => x.cause === c).length]).filter(([, n]) => n);
    return `
<div class="head"><div class="grow"><h1>Bad Case 台账</h1><p class="desc">失败只是结果，不是原因。每条 Bad Case 记七样、定到一层，再决定修 Agent（尺子不动，回流水线第 3 步重新评测）还是修尺子（扩成新题或改评测标准，回流水线第 2 步确认后重新评测）。</p></div>
<button data-act="add">＋ 手动记一条</button></div>
<div class="cards c3">
<div class="card"><small class="mut">台账</small><div class="kpi">${L.length}</div><small>${open} 条待处理</small></div>
<div class="card"><small class="mut">归因分布</small><div class="row gap-s">${causes.map(([c, n]) => tag(c + " " + n, c === "尺子" ? "amber" : "blue")).join("") || '<span class="faint">还没有归因</span>'}</div></div>
<div class="card"><small class="mut">改法原则</small><p style="margin:4px 0 0;font-size:13px">能交给代码的别让模型记（算日期、算金额、校验权限）；只针对成类错题动手，孤例不改；改一处，用同一版尺子回测。</p></div>
</div>
${
  L.length
    ? `<div class="tblwrap gap"><table class="tbl"><thead><tr><th>编号</th><th>原话</th><th>来源</th><th>没过的检查</th><th>归因</th><th>去向</th><th>状态</th></tr></thead><tbody>${L.map(
        (e, i) => `<tr class="click" data-act="open" data-i="${i}"><td><b>${esc(e.id)}</b><small>${esc(e.caseId || "")}</small></td><td>${esc((e.input || "").slice(0, 40))}</td><td>${esc(e.source)}<small>${esc(e.agentLabel || "")}</small></td><td><small>${esc((e.failedCheck || "").slice(0, 50))}</small></td><td>${e.cause ? tag(e.cause, e.cause === "尺子" ? "amber" : "blue") : '<span class="faint">未归因</span>'}</td><td><small>${esc((e.route || "").split("：")[0])}</small></td><td>${tag(e.status, stCls[e.status])}</td></tr>`,
      ).join("")}</tbody></table></div>`
    : `<div class="empty gap"><h3>台账是空的</h3><p>在 ⑥ 报告与门禁里点开失败的题，选「记入 Bad Case 台账」；线上发现的问题用「手动记一条」。</p></div>`
}`;
  },
  onChange() {
    hooks.refresh();
    return false;
  },
  actions: {
    open: (el) => editor(+el.dataset.i),
    toVersions: () => go("versions"),
    add() {
      ledger().push({ id: nextId("CASE-", ledger(), 3), createdAt: new Date().toISOString(), source: "人工抽查", input: "", behavior: "", judgment: "错", failedCheck: "", category: "", cause: "", route: "", status: "待处理", newCases: [], note: "" });
      save("ledger");
      hooks.refresh();
      editor(ledger().length - 1);
    },
    expand(el) {
      const e = ledger()[+el.dataset.i];
      const lines = document.getElementById("variants").value.split("\n").map((s) => s.trim()).filter(Boolean);
      if (!lines.length) return toast("先写至少一个新说法", true);
      const draft = S.project.draft.cases;
      const base = draft.find((c) => c.id === e.caseId) || latestVersion()?.cases.find((c) => c.id === e.caseId);
      const made = lines.map((text, k) => {
        const c = {
          ...(base ? structuredClone(base) : { scene: "", branch: "", type: "正常", context: {}, expected: "", checks: [] }),
          id: nextId("C", draft),
          title: (base?.title || e.category || "Bad Case") + " · 变体 " + ((e.newCases?.length || 0) + k + 1),
          turns: [text],
          set: "错题集",
          review: !!base?.checks?.length,
          source: "Bad Case " + e.id,
        };
        draft.push(c);
        return c.id;
      });
      e.newCases = [...(e.newCases || []), ...made];
      if (e.status === "待处理") e.status = "处理中";
      if (!e.route) e.route = ROUTES[2];
      save("draft", "ledger");
      closeDrawer();
      toast("已扩出 " + made.length + " 道新题（错题集）。检查项是从原题复制的，逐条核对后再发布新版本");
      go("pipeline", "checks", made[0]);
    },
    fixRuler(el) {
      const e = ledger()[+el.dataset.i];
      if (!e.caseId || !S.project.draft.cases.some((c) => c.id === e.caseId)) return toast("草稿里找不到关联用例 " + (e.caseId || ""), true);
      closeDrawer();
      go("pipeline", "checks", e.caseId);
    },
    remove(el) {
      if (el.textContent !== "确认删除？") return (el.textContent = "确认删除？");
      ledger().splice(+el.dataset.i, 1);
      save("ledger");
      closeDrawer();
      hooks.refresh();
    },
  },
};
