// Flowchart of one scene: start → step boxes top-down → each 岔口 is a decision diamond on
// the main line; "是" goes right to its outcome, "否" continues down → end.
import { esc } from "../core.js";
const SIZES = {
  large: { W: 640, cx: 190, stepW: 270, stepH: 48, diaW: 250, diaH: 78, gap: 30, outGap: 46, outH: 78 },
  compact: { W: 356, cx: 102, stepW: 190, stepH: 46, diaW: 184, diaH: 70, gap: 26, outGap: 30, outH: 74 },
};
const END_TYPES = new Set(["该拒绝", "该停", "该转交", "提前结束"]);
const TYPE_CLS = { 该问: "ask", 该停: "stop", 该转交: "handoff", 该拒绝: "deny", 条件分支: "cond", 提前结束: "stop" };

// opts: { size, selected, counts: { main, [branchId]: n } | null, issues: Set<id>, stepAct: "main" | "step" }
export function flowchart(scene, opts = {}) {
  const Z = SIZES[opts.size || "compact"];
  const steps = scene.flow?.steps || [],
    branches = scene.flow?.branches || [];
  const counts = opts.counts,
    sel = opts.selected,
    issues = opts.issues || new Set();
  const outX = Z.cx + Z.diaW / 2 + Z.outGap,
    outW = Z.W - outX - 8;
  const nodes = [],
    shapes = [],
    edges = [];
  let y = 10;
  const arrow = (x, y1, y2, label) => {
    edges.push(`<path d="M${x} ${y1} V${y2 - 2}" marker-end="url(#fcArrow)"/>`);
    if (label) nodes.push(`<span class="fc-label" style="left:${x + 6}px;top:${y1 + 2}px">${label}</span>`);
  };
  // start
  nodes.push(`<div class="fc-term" style="left:${Z.cx - 46}px;top:${y}px;width:92px">开始</div>`);
  let bottom = y + 30;
  const stepClick = (st) => (opts.stepAct === "step" ? st.id : "main");
  const placeBranch = (b) => {
    arrow(Z.cx, bottom, bottom + Z.gap, bottom !== y + 30 && opts.lastWasDecision ? "否" : "");
    const top = bottom + Z.gap,
      mid = top + Z.diaH / 2;
    const n = counts ? counts[b.id] || 0 : null;
    const isSel = sel === b.id,
      gap = counts && !n;
    shapes.push(`<polygon class="fc-dia ${isSel ? "sel" : ""} ${gap ? "gap" : ""} ${issues.has(b.id) ? "bad" : ""}" points="${Z.cx},${top} ${Z.cx + Z.diaW / 2},${mid} ${Z.cx},${top + Z.diaH} ${Z.cx - Z.diaW / 2},${mid}"/>`);
    nodes.push(`<div class="fc-dec" data-act="fcNode" data-id="${esc(b.id)}" title="${esc(b.when)}" style="left:${Z.cx - Z.diaW / 2}px;top:${top}px;width:${Z.diaW}px;height:${Z.diaH}px"><span>${esc(b.when || "条件未写")}？</span></div>`);
    // yes → outcome
    edges.push(`<path d="M${Z.cx + Z.diaW / 2} ${mid} H${outX - 2}" marker-end="url(#fcArrow)"/>`);
    nodes.push(`<span class="fc-label" style="left:${Z.cx + Z.diaW / 2 + 6}px;top:${mid - 17}px">是</span>`);
    const oh = Z.outH;
    nodes.push(
      `<div class="fc-out ${TYPE_CLS[b.type] || ""} ${isSel ? "sel" : ""} ${gap ? "gap" : ""} ${issues.has(b.id) ? "bad" : ""}" data-act="fcNode" data-id="${esc(b.id)}" title="${esc(b.type + "：" + b.expect)}" style="left:${outX}px;top:${mid - oh / 2}px;width:${outW}px;height:${oh}px">` +
        `<div class="fc-outhead"><b>${esc(b.type)}</b>${counts ? `<span class="fc-cnt">${n ? n + " 题" : "未覆盖"}</span>` : `<span class="fc-cnt">${esc(b.id)}</span>`}</div>` +
        `<div class="fc-outbody">${esc(b.expect || "预期未写")}</div>` +
        `<div class="fc-outfoot">${END_TYPES.has(b.type) ? "⏹ 结束" : "↩ 回到主干继续"}</div></div>`,
    );
    bottom = top + Z.diaH;
    opts.lastWasDecision = true;
  };
  opts.lastWasDecision = false;
  for (const [i, st] of steps.entries()) {
    arrow(Z.cx, bottom, bottom + Z.gap, opts.lastWasDecision ? "否" : "");
    const top = bottom + Z.gap;
    const id = stepClick(st);
    nodes.push(
      `<div class="fc-step ${sel === st.id || (opts.stepAct !== "step" && sel === "main") ? "sel" : ""} ${issues.has(st.id) ? "bad" : ""}" data-act="fcNode" data-id="${esc(id)}" title="${esc(st.title)}" style="left:${Z.cx - Z.stepW / 2}px;top:${top}px;width:${Z.stepW}px;height:${Z.stepH}px"><i>${i + 1}</i><span>${esc(st.title || "未命名步骤")}</span></div>`,
    );
    bottom = top + Z.stepH;
    opts.lastWasDecision = false;
    for (const b of branches.filter((x) => x.step === st.id)) placeBranch(b);
  }
  for (const b of branches.filter((x) => !steps.some((s) => s.id === x.step))) placeBranch(b);
  arrow(Z.cx, bottom, bottom + Z.gap, opts.lastWasDecision ? "否" : "");
  const endTop = bottom + Z.gap;
  const mainN = counts ? counts.main || 0 : null;
  nodes.push(
    `<div class="fc-term end ${opts.stepAct !== "step" && sel === "main" ? "sel" : ""}" data-act="fcNode" data-id="main" style="left:${Z.cx - 70}px;top:${endTop}px;width:140px">完成${counts ? ` · <span class="${mainN ? "" : "zero"}">正常流程 ${mainN} 题</span>` : ""}</div>`,
  );
  const H = endTop + 44;
  if (!steps.length && !branches.length)
    return `<div class="fc-empty">这个场景还没有主干步骤。${opts.stepAct === "step" ? "在右边添加第一步。" : ""}</div>`;
  return `<div class="fc" style="width:${Z.W}px;height:${H}px"><svg width="${Z.W}" height="${H}" viewBox="0 0 ${Z.W} ${H}"><defs><marker id="fcArrow" orient="auto" markerWidth="7" markerHeight="7" refX="6" refY="3.5"><path d="M0 0L7 3.5L0 7Z" fill="#8b97a5"/></marker></defs>${shapes.join("")}<g class="fc-edges">${edges.join("")}</g></svg>${nodes.join("")}</div>`;
}
