// Shell: routing, sidebar in loop order, delegated events.
import { S, hooks, api, esc, toast, save, flush, setPath, readInput, closeDrawer } from "./core.js";
import pipeline from "./pages/pipeline.js";
import report from "./pages/report.js";
import badcase from "./pages/badcase.js";
import versions from "./pages/versions.js";
import agents from "./pages/agents.js";
import settings from "./pages/settings.js";
import create from "./pages/create.js";

const PAGES = { pipeline, report, badcase, versions, agents, settings, new: create };
// Old addresses land on the matching pipeline stage.
const LEGACY = { overview: ["pipeline"], analysis: ["pipeline", "design"], flow: ["pipeline", "design"], design: ["pipeline", "design"], cases: ["pipeline", "design"], checks: ["pipeline", "design"], run: ["pipeline", "run"] };
const page = () => PAGES[S.route.page] || pipeline;
const LOGO = `<img src="/logo.svg" width="32" height="32" alt="">`;
const ICON = {
  pipeline: "M4 5h4v4H4zM10 7h4M16 5h4v4h-4zM18 9v6M16 15h4v4h-4zM14 17h-4M4 15h4v4H4z",
  report: "M3 3v18h18M8 16v-4M13 16V6M18 16V9",
  badcase: "M12 4l9 16H3zM12 10v4M12 17h.01",
  versions: "M3 12a9 9 0 1 0 2-6L3 8M3 3v5h5M12 7v5l4 2",
  agents: "M5 7h14v12H5zM12 7V3M9 12h.2M15 12h.2M9 16h6M2 11v4M22 11v4",
  settings: "M4 7h16M4 17h16M9 4v6M15 14v6",
};
const icon = (k) => `<svg viewBox="0 0 24 24"><path d="${ICON[k]}"/></svg>`;

function parse() {
  const [, pid, name, ...rest] = location.hash.split("/");
  const p = name ? decodeURIComponent(name) : "pipeline";
  const args = rest.map(decodeURIComponent);
  if (LEGACY[p]) {
    const [page, stage] = LEGACY[p];
    return { pid: pid ? decodeURIComponent(pid) : null, page, arg: stage || null, arg2: args[0] || null };
  }
  return { pid: pid ? decodeURIComponent(pid) : null, page: p, arg: args[0] || null, arg2: args[1] || null };
}
async function route() {
  await flush();
  closeDrawer();
  page().leave?.();
  const r = parse();
  try {
    if (!S.projects.length || r.pid === "new") S.projects = await api("projects");
    if (r.pid === "new") {
      S.route = { pid: "new", page: "new", arg: null };
      S.project = null;
      return render();
    }
    if (!r.pid || !S.projects.some((p) => p.id === r.pid)) {
      location.replace(S.projects.length ? "#/" + S.projects[0].id + "/pipeline" : "#/new");
      return;
    }
    if (!S.project || S.project.id !== r.pid || r.page === "pipeline") S.project = await api("projects/" + r.pid);
    S.route = r;
    render();
    window.scrollTo(0, 0);
  } catch (e) {
    document.getElementById("page").innerHTML = `<div class="empty"><h3>加载失败</h3><p>${esc(e.message)}</p><p>请确认观微服务正在运行。</p></div>`;
  }
}

function side() {
  const p = S.project,
    cur = S.route.page;
  const link = (name, label, status = "") =>
    `<a href="#/${p.id}/${name}" class="${cur === name ? "on" : ""}">${icon(name)}<span>${esc(label)}</span>${status}</a>`;
  const pl = p?.pipeline || {};
  const running = p?.aiRunning || pl.run?.state === "running";
  const waiting = ["analyze", "cases", "checks", "report"].some((k) => pl[k]?.state === "review");
  const pipeStatus = running ? '<span class="st part">处理中</span>' : waiting ? '<span class="st wait" title="有一步等你确认">待确认</span>' : "";
  const open = (p?.ledger || []).filter((x) => x.status !== "已关闭").length;
  document.getElementById("side").innerHTML =
    `<div class="brand">${LOGO}观微</div>` +
    `<div class="projectPick"><select id="projectSelect" aria-label="切换项目">${S.projects
      .map((x) => `<option value="${esc(x.id)}" ${p && x.id === p.id ? "selected" : ""}>${esc(x.name)}</option>`)
      .join("")}</select><a href="#/new">＋ 新建评测项目</a></div>` +
    (p
      ? `<nav><div class="label">工作导航</div>${link("pipeline", "评测流水线", pipeStatus)}${link("report", "评测记录")}${link("badcase", "Bad Case 台账", open ? `<span class="st wait">${open}</span>` : "")}<div class="label">留档与配置</div>${link("versions", "版本与留档")}${link("agents", "Agent 接入")}${link("settings", "项目设置")}</nav>`
      : "") +
    `<footer><small class="faint">观微 · 本机运行，数据只存在这台电脑上</small></footer>`;
}
function top() {
  const pg = page();
  document.body.classList.toggle("haspipe", S.route.page === "pipeline");
  document.getElementById("top").innerHTML = S.project
    ? `<span>观微</span>/<span>${esc(S.project.name)}</span>/<b>${esc(pg.title)}</b><span class="push"></span><span class="saved"></span>`
    : `<span>观微</span>/<b>新建评测项目</b>`;
}
function body() {
  document.getElementById("page").innerHTML = page().render();
  page().mount?.();
}
export function render() {
  side();
  top();
  body();
}
hooks.render = render;
hooks.refresh = () => {
  const y = window.scrollY;
  // Keep the scroll position of the workbench columns across re-renders.
  const cols = [...document.querySelectorAll("[data-scroll]")].map((el) => [el.dataset.scroll, el.scrollTop]);
  body();
  side();
  for (const [k, t] of cols) {
    const el = document.querySelector(`[data-scroll="${k}"]`);
    if (el) el.scrollTop = t;
  }
  window.scrollTo(0, y);
};
function parts() {
  const pg = page();
  if (!pg.parts) return;
  document.querySelectorAll("[data-part]").forEach((el) => {
    const fn = pg.parts[el.dataset.part];
    if (fn) el.innerHTML = fn(el.dataset);
  });
}

document.addEventListener("click", async (ev) => {
  const el = ev.target.closest("[data-act]");
  if (!el || el.disabled) return;
  if (ev.target.closest("input,textarea,select") && !ev.target.matches("[data-act]")) return;
  const act = el.dataset.act;
  if (act === "closeDrawer") return closeDrawer();
  const fn = page().actions?.[act];
  if (!fn) return;
  ev.preventDefault();
  try {
    await fn(el, ev);
  } catch (e) {
    if (!e.shown) toast(e.message, true);
  }
});
document.addEventListener("input", (ev) => {
  const el = ev.target;
  if (el.dataset.path && S.project) {
    let v;
    try {
      v = readInput(el);
      el.classList.remove("invalid");
    } catch {
      el.classList.add("invalid");
      return;
    }
    setPath(el.dataset.path, v);
    page().onInput?.(el);
    save(el.dataset.path.split(".")[0]);
  } else page().onInput?.(el, ev);
});
document.addEventListener("change", async (ev) => {
  const el = ev.target;
  if (el.id === "projectSelect") {
    location.hash = "#/" + el.value + "/overview";
    return;
  }
  if (page().onChange?.(el, ev) === true) return;
  if (el.dataset.path && (el.tagName === "SELECT" || el.type === "checkbox")) {
    await flush();
    hooks.refresh();
  } else if (el.dataset.path) {
    parts();
    side();
  }
});
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") closeDrawer();
});
window.addEventListener("hashchange", route);
route();
