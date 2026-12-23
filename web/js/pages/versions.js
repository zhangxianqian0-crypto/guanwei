// 版本与留档：冻结评测集（尺子）、变更记录、每转一圈留下的六样东西。
import { S, SCHEMA, api, esc, fmtTime, toast, hooks, tag, area } from "../core.js";
let note = "",
  version = "";
const title = (id, cases) => cases.find((c) => c.id === id)?.title || "";
function changeTags(ch, cases) {
  const part = (label, ids, cls) => (ids?.length ? `<div class="row" style="gap:4px">${tag(label + " " + ids.length, cls)}<small>${ids.map((id) => esc(id + " " + title(id, cases))).join("、")}</small></div>` : "");
  return part("新增", ch.added, "green") + part("修改", ch.modified, "amber") + part("删除", ch.removed, "red");
}
function download(v) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ project: S.project.name, ...v }, null, 2)], { type: "application/json" }));
  a.download = S.project.name + "-评测集-v" + v.version + ".json";
  a.click();
}
export default {
  title: "版本与留档",
  render() {
    const p = S.project,
      ch = p.draftChanges || {};
    const n = (ch.added?.length || 0) + (ch.modified?.length || 0) + (ch.removed?.length || 0);
    const bad = p.draft.cases.filter((c) => SCHEMA.validateCase(c).some((i) => i.level === "error"));
    const unreviewed = bad.filter((c) => c.review).length;
    version ||= p.nextVersion;
    const runsOf = (v) => (p.runs || []).filter((r) => r.suiteVersion === v && r.status === "done").length;
    const L = p.ledger || [];
    const keep = [
      ["评测集（带版本号）", p.versions.length + " 个版本", "versions"],
      ["判分说明", p.draft.cases.reduce((k, c) => k + c.checks.filter((x) => x.rubric || x.judge === "rule").length, 0) + " 条检查项写清了判法", "pipeline/design"],
      ["Case 台账", L.length + " 条", "badcase"],
      ["变更记录", p.versions.length + " 条版本说明", "versions"],
      ["校准记录", "下一步上线", null],
      ["评测报告", (p.runs || []).filter((r) => r.status === "done" && !r.pilot).length + " 份", "report"],
    ];
    return `
<div class="head"><div class="grow"><h1>版本与留档</h1><p class="desc">评测集就是尺子。评测流水线在开始评测时会自动发布版本；这里可以查看历史、对比改动，也可以手动发布。</p></div></div>
<div class="card"><div class="row"><h2>发布新版本</h2>${n ? tag("草稿有 " + n + " 处改动", "amber") : tag("草稿与 v" + (p.versions.at(-1)?.version || "—") + " 一致")}</div>
${n ? `<div class="gap-s">${changeTags(ch, p.draft.cases)}</div>` : ""}
${bad.length ? `<div class="note red gap-s">${bad.length} 道题不能发布（其中 ${unreviewed} 道待核对）：${bad.map((c) => `<a href="#/${p.id}/pipeline/design/${c.id}">${esc(c.id)}</a>`).join("、")}</div>` : ""}
<div class="fields gap-s"><label class="f">版本号<input id="vName" value="${esc(version)}"></label>
<label class="f wide">这一版改了什么、为什么<textarea id="vNote" rows="2" placeholder="例如：日期、换说法两类各扩成一组；余额不够那题的检查项改为说清不够、没提交就算过">${esc(note)}</textarea></label></div>
<div class="row gap-s"><button class="primary" data-act="publish" ${n || !p.versions.length ? "" : "disabled"}>发布 v${esc(version)}</button><small class="faint">发布后，旧版本和用旧版本跑出的报告都保留不变。</small></div></div>
<h2 class="gap">版本历史</h2>
${p.versions
  .slice()
  .reverse()
  .map(
    (v) => `<div class="card gap-s"><div class="row"><span class="tag navy">v${esc(v.version)}</span><b>${esc(v.note)}</b><span class="push"></span><small>${v.cases.length} 道题 · ${runsOf(v.version)} 次评测 · ${fmtTime(v.createdAt)}</small><button class="small" data-act="download" data-v="${esc(v.version)}">下载 JSON</button></div><div class="gap-s">${changeTags(v.changes || {}, v.cases)}</div></div>`,
  )
  .join("") || '<p class="mut">还没有版本。</p>'}
<h2 class="gap">每转一圈留下的六样</h2>
<div class="cards c3 gap-s">${keep.map(([t, d, link]) => `<div class="card">${link ? `<a href="#/${p.id}/${link}"><b>${t}</b></a>` : `<b>${t}</b>`}<p class="mut">${esc(d)}</p></div>`).join("")}</div>`;
  },
  onInput(el) {
    if (el.id === "vNote") note = el.value;
    if (el.id === "vName") version = el.value.trim();
  },
  actions: {
    async publish() {
      note = document.getElementById("vNote")?.value ?? note;
      version = document.getElementById("vName")?.value.trim() || version;
      const r = await api("projects/" + S.project.id + "/versions", { method: "POST", body: { version, note } });
      S.project = r.project;
      note = version = "";
      toast("已发布 v" + r.version + "。用它重跑新旧两个 Agent 版本，才能比较。");
      hooks.refresh();
    },
    download(el) {
      download(S.project.versions.find((v) => v.version === el.dataset.v));
    },
  },
};
