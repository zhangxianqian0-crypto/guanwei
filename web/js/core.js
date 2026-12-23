// Shared state, API client, data binding and small view helpers.
export const SCHEMA = globalThis.ZhihengSchema;
export const S = { projects: [], project: null, route: { pid: null, page: "overview", arg: null }, run: null };
// Set by app.js: re-render the whole view or only the current page.
export const hooks = { render: () => {}, refresh: () => {} };
export const LOOP = [
  ["analysis", "需求拆解", "导入 PRD（飞书 / Word / 文本），AI 拆出指标和场景"],
  ["design", "流程·用例·规则", "左流程、中用例、右评测规则，逐条核对"],
  ["run", "执行评测", "Agent 版本 × 评测集版本 × k 次"],
  ["report", "报告与门禁", "四条门禁、退步清单、逐题证据"],
  ["badcase", "Bad Case 回流", "归因，修 Agent 或修尺子，升版本"],
];

export const esc = (x) => String(x ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
export const pct = (x, d = 1) => (x == null || Number.isNaN(x) ? "—" : (x * 100).toFixed(d) + "%");
export const fmtTime = (t) => (t ? new Date(t).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
export const ms = (x) => (x == null ? "—" : x >= 1000 ? (x / 1000).toFixed(1) + " 秒" : Math.round(x) + " 毫秒");

export async function api(path, { method = "GET", body } = {}) {
  const res = await fetch("/api/" + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({ error: "服务没有返回有效数据" }));
  if (!res.ok) throw Object.assign(Error(data.error || "请求失败（" + res.status + "）"), { data });
  return data;
}

let toastTimer;
export function toast(msg, err = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "show" + (err ? " err" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ""), err ? 5000 : 2600);
}

// Persist top-level project fields. Typing never re-renders, so focus is kept.
const dirty = new Set();
let saveTimer;
export function save(...keys) {
  keys.forEach((k) => dirty.add(k));
  const flag = document.querySelector(".saved");
  if (flag) flag.textContent = "保存中…";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 450);
}
export async function flush() {
  clearTimeout(saveTimer);
  if (!dirty.size || !S.project) return;
  const patch = {};
  for (const k of dirty) patch[k] = S.project[k];
  dirty.clear();
  try {
    const p = await api("projects/" + S.project.id, { method: "PATCH", body: patch });
    Object.assign(S.project, { runs: p.runs, draftChanges: p.draftChanges, nextVersion: p.nextVersion, updatedAt: p.updatedAt });
    document.querySelectorAll(".saved").forEach((f) => (f.textContent = "已自动保存"));
  } catch (e) {
    toast("保存失败：" + e.message, true);
  }
}
window.addEventListener("beforeunload", () => dirty.size && flush());

// data-path="draft.cases.2.title" binds an input to S.project. data-type: number | json | list | bool.
export function getPath(path, root = S.project) {
  return path.split(".").reduce((v, k) => (v == null ? undefined : v[k]), root);
}
export function setPath(path, value, root = S.project) {
  const keys = path.split(".");
  const last = keys.pop();
  const obj = keys.reduce((v, k) => (v[k] ??= /^\d+$/.test(k) ? [] : {}), root);
  obj[last] = value;
}
export function readInput(el) {
  const t = el.dataset.type;
  if (t === "bool") return el.checked;
  if (t === "number") return el.value === "" ? "" : Number(el.value);
  if (t === "lines") return el.value.split("\n").map((s) => s.trim()).filter(Boolean);
  if (t === "list") return el.value.split(/[,，\n→>]+/).map((s) => s.trim()).filter(Boolean);
  if (t === "json") {
    if (!el.value.trim()) return {};
    return JSON.parse(el.value);
  }
  return el.value;
}
export function bindValue(path, type) {
  const v = getPath(path);
  if (type === "json") return v && Object.keys(v).length ? JSON.stringify(v) : "";
  if (type === "list") return (v || []).join(" → ");
  if (type === "lines") return (v || []).join("\n");
  return v ?? "";
}
export const field = (path, { type, ph = "", cls = "" } = {}) =>
  `<input data-path="${path}" ${type ? `data-type="${type}"` : ""} class="${cls}" value="${esc(bindValue(path, type))}" placeholder="${esc(ph)}">`;
export const area = (path, { rows = 3, ph = "", type } = {}) =>
  `<textarea data-path="${path}" ${type ? `data-type="${type}"` : ""} rows="${rows}" placeholder="${esc(ph)}">${esc(bindValue(path, type))}</textarea>`;
export const pick = (path, options, { blank, cls = "" } = {}) => {
  const v = getPath(path) ?? "";
  const opts = options.map((o) => (Array.isArray(o) ? o : [o, o]));
  return `<select data-path="${path}" class="${cls}">${blank != null ? `<option value="">${esc(blank)}</option>` : ""}${opts
    .map(([val, label]) => `<option value="${esc(val)}" ${String(val) === String(v) ? "selected" : ""}>${esc(label)}</option>`)
    .join("")}</select>`;
};

export const tag = (text, cls = "") => `<span class="tag ${cls}">${esc(text)}</span>`;
export const SET_CLS = { 黄金集: "amber", 必过集: "navy", 错题集: "red", 挑战集: "purple" };
export const setTag = (s) => tag(s || "未归集", SET_CLS[s] || "");
export const LAYER_CLS = { 一票否决: "veto", 成功必需: "need", 质量诊断: "diag" };
export const layerTag = (l) => tag(l, { 一票否决: "red", 成功必需: "green", 质量诊断: "gray" }[l]);
export const judgeTag = (j) => tag(SCHEMA.JUDGES[j] || "待指定", j === "llm" ? "purple" : j === "rule" ? "blue" : "gray");
export function statusDot(s) {
  const [cls, ch] = { 通过: ["pass", "✓"], 失败: ["fail", "×"], 待核: ["pend", "?"], 错误: ["err", "!"] }[s] || ["err", "·"];
  return `<span class="dot ${cls}" title="${esc(s)}">${ch}</span>`;
}
export const dots = (arr) => `<span class="dots">${arr.map(statusDot).join("")}</span>`;
export const statusTag = (s) => tag(s, { 通过: "green", 失败: "red", 待核: "amber", 错误: "" }[s] || "");
export const verdictCls = (v) => ({ 放行: "pass", 拦下: "fail", 待复核: "pend" })[v] || "pend";
export const bar = (x, cls = "") => `<div class="bar ${cls}"><i style="width:${x == null ? 0 : Math.round(x * 100)}%"></i></div>`;
export const issuesList = (issues) =>
  issues.length ? `<ul class="issues">${issues.map((i) => `<li class="${i.level}">${esc(i.msg)}</li>`).join("")}</ul>` : "";

export function go(page, ...args) {
  location.hash = "#/" + S.route.pid + "/" + page + args.filter(Boolean).map((a) => "/" + encodeURIComponent(a)).join("");
}
export function nextId(prefix, list, width = 2) {
  const n = Math.max(0, ...list.map((x) => Number(String(x.id || "").replace(prefix, "")) || 0)) + 1;
  return prefix + String(n).padStart(width, "0");
}

// Drawer: the one overlay for reading evidence and focused edits.
export function drawer(title, body, foot = "") {
  const d = document.getElementById("drawer");
  d.innerHTML = `<div class="dh"><h2 class="grow">${title}</h2><button class="link" data-act="closeDrawer">关闭 ✕</button></div><div class="db">${body}</div>${foot ? `<div class="df">${foot}</div>` : ""}`;
  d.hidden = false;
}
export function closeDrawer() {
  document.getElementById("drawer").hidden = true;
}

// Project helpers
export const scenes = () => S.project?.analysis?.scenes || [];
export const sceneById = (id) => scenes().find((s) => s.id === id);
export const branches = () => scenes().flatMap((s) => (s.flow?.branches || []).map((b) => ({ ...b, scene: s.id, sceneName: s.name })));
export const branchById = (id) => branches().find((b) => b.id === id);
export const latestVersion = () => S.project?.versions?.at(-1);
export const doneRuns = () => (S.project?.runs || []).filter((r) => r.status === "done");
export const latestFullRun = () => doneRuns().find((r) => !r.pilot);
export const prdLine = (n) => (S.project?.prd?.text || "").split("\n")[n - 1] || "";
export const sourceText = (src) =>
  src?.line ? `<div class="quote">PRD 第 ${src.line} 行：${esc(prdLine(src.line).replace(/^[-|#\d.\s]+/, "").replace(/\|/g, " ").trim() || src.quote || "")}</div>` : "";

// Loop progress shared by the sidebar and the overview.
export function progress(p = S.project) {
  if (!p) return {};
  const a = p.analysis || {};
  const cases = p.draft?.cases || [];
  const allBranches = (a.scenes || []).flatMap((s) => s.flow?.branches || []);
  const uncovered = allBranches.filter((b) => !cases.some((c) => c.branch === b.id));
  const review = cases.filter((c) => c.review);
  const bad = cases.filter((c) => !c.review && SCHEMA.validateCase(c).some((i) => i.level === "error"));
  const runs = (p.runs || []).filter((r) => r.status === "done" && !r.pilot);
  const last = runs[0];
  const open = (p.ledger || []).filter((x) => x.status !== "已关闭");
  const st = (done, part) => (done ? "done" : part ? "part" : "todo");
  return {
    analysis: { state: st(a.confirmed?.metrics && a.confirmed?.scenes && a.scenes?.length, a.scenes?.length || a.metrics?.length || p.prd?.text), text: p.prd?.text ? (a.metrics?.length || 0) + " 个指标 · " + (a.scenes?.length || 0) + " 个场景" : "还没有导入 PRD" },
    design: {
      state: st(a.confirmed?.flows && cases.length && !uncovered.length && !review.length && !bad.length, cases.length || allBranches.length),
      text: [cases.length + " 道题", uncovered.length && uncovered.length + " 个岔口未覆盖", review.length && review.length + " 道待核对", bad.length && bad.length + " 道不合格"].filter(Boolean).join(" · "),
    },
    run: { state: st(runs.length, (p.runs || []).length), text: runs.length ? "最近：" + last.agentLabel : "还没有运行" },
    report: { state: st(last?.verdict === "放行", last), text: last ? "门禁：" + last.verdict : "—" },
    badcase: { state: st((p.ledger || []).length && !open.length, open.length), text: open.length ? open.length + " 条待处理" : (p.ledger || []).length + " 条" },
  };
}
