// ⑥ 报告与门禁：能不能上线、哪里不行、证据在哪。
import { S, api, esc, pct, ms, fmtTime, toast, go, tag, setTag, layerTag, judgeTag, statusDot, statusTag, dots, bar, verdictCls, drawer, closeDrawer, hooks, doneRuns, latestFullRun, sceneById, nextId, save } from "../core.js";
let attempt = 0,
  openCase = null,
  loading = null,
  rowFilter = "全部";
const run = () => S.run;
const targetId = () => S.route.arg || latestFullRun()?.id || doneRuns()[0]?.id;
const caseOf = (id) => S.project.versions.find((v) => v.version === run().suiteVersion)?.cases.find((c) => c.id === id);
const icon = { pass: "✓", fail: "×", pending: "?" };

function gateCard(r) {
  const g = r.gate;
  const opts = doneRuns().filter((x) => x.id !== r.id && !x.pilot);
  return `<div class="gate"><div class="verdict ${verdictCls(g.verdict)}"><small>门禁结论</small><strong>${esc(g.verdict)}</strong><small>${g.verdict === "放行" ? "四条门禁全部满足" : g.verdict === "拦下" ? "至少一条门禁没过" : "有待核项，需人工复核"}</small></div>
<ul>${g.items.map((i) => `<li><span class="ic ${i.status}">${icon[i.status]}</span><div class="grow"><b>${esc(i.name)}</b><br><small>${esc(i.detail)}</small></div></li>`).join("")}
<li><span class="ic pending" style="visibility:hidden"></span><div class="row grow"><small>对比基线</small><select id="baseline"><option value="">不对比</option>${opts
    .map((x) => `<option value="${x.id}" ${x.id === g.baselineRunId ? "selected" : ""}>${esc(x.agentLabel)} · v${esc(x.suiteVersion)} · ${fmtTime(x.createdAt)}${x.suiteVersion !== r.suiteVersion ? "（尺子不同）" : ""}</option>`)
    .join("")}</select></div></li></ul></div>`;
}
function breakdown(title, data, label = (k) => k) {
  const rows = Object.entries(data || {});
  return `<div class="card"><h3>${title}</h3><table class="tbl gap-s"><thead><tr><th></th><th class="num">题</th><th class="num">单次通过率</th><th class="num">Pass^k</th><th></th></tr></thead><tbody>${rows
    .map(([k, v]) => `<tr><td>${esc(label(k))}</td><td class="num">${v.cases}</td><td class="num">${pct(v.passRate)}</td><td class="num">${pct(v.passHatK)}</td><td style="width:70px">${bar(v.passHatK)}</td></tr>`)
    .join("")}</tbody></table></div>`;
}
function rows(r) {
  const tests = { 全部: () => true, 未全过: (x) => !x.allPass, 一票否决: (x) => x.veto, 待核: (x) => x.pending, 不稳定: (x) => x.anyPass && !x.allPass };
  const list = r.summary.rows.filter(tests[rowFilter]);
  return `<div class="chips" style="margin:10px 0">${Object.keys(tests)
    .map((k) => `<button class="${rowFilter === k ? "on" : ""}" data-act="rowFilter" data-v="${k}">${k} ${r.summary.rows.filter(tests[k]).length}</button>`)
    .join("")}</div>
<div class="tblwrap"><table class="tbl"><thead><tr><th>用例</th><th>评测集</th><th>题型</th><th>${r.k} 次结果</th><th>首要问题</th></tr></thead><tbody>${list
    .map(
      (x) => `<tr class="click" data-act="case" data-id="${x.id}"><td><b>${esc(x.id)}</b> ${esc(x.title)}<small>${esc(sceneById(x.scene)?.name || "")}</small></td><td>${setTag(x.set)}</td><td>${tag(x.type)}</td><td>${dots(x.attempts)}</td><td>${x.veto ? tag("一票否决", "red") + " " : ""}${x.firstIssue ? esc(x.firstIssue.text) + (x.firstIssue.status === "待核" ? " " + tag("待核", "amber") : "") : '<span class="faint">—</span>'}</td></tr>`,
    )
    .join("") || '<tr><td colspan="5" class="mut">没有符合条件的用例</td></tr>'}</tbody></table></div>`;
}
function caseDrawer() {
  const r = run(),
    c = caseOf(openCase);
  const atts = r.results.filter((x) => x.caseId === openCase).sort((a, b) => a.attempt - b.attempt);
  const a = atts[attempt] || atts[0];
  if (!a) return;
  const body = `${c ? `<div class="row">${setTag(c.set)}${tag(c.type)}<small>${esc(sceneById(c.scene)?.name || "")}${c.branch ? " · 岔口 " + esc(c.branch) : ""}</small></div><p class="mut gap-s"><b>预期行为</b>　${esc(c.expected || "未填写")}</p>` : ""}
<div class="tabs gap-s">${atts.map((x, i) => `<button class="${x === a ? "on" : ""}" data-act="attempt" data-i="${i}">${statusDot(x.status)} 第 ${i + 1} 次</button>`).join("")}</div>
<div class="row">${statusTag(a.status)}<small>耗时 ${ms(a.latencyMs)} · token ${a.tokens?.total || "—"} · 工具调用 ${a.toolCalls.length} 次</small></div>
${a.error ? `<div class="note red gap-s">${esc(a.error)}</div>` : ""}
<div class="section-title">检查项</div>
${a.checks
  .map(
    (k) => `<div class="checkres">${statusDot(k.status)}<div class="grow"><div class="row" style="gap:6px">${layerTag(k.layer)}${judgeTag(k.judge)}<b>${esc(k.text)}</b></div><div class="why">${esc(k.reason || "")}</div>${k.quote ? `<div class="quote">证据：${esc(k.quote)}</div>` : ""}</div></div>`,
  )
  .join("")}
<div class="section-title">对话</div>
${(a.transcript.length ? a.transcript : [{ turn: 1, user: c?.turns?.[0], reply: a.output }]).map((t) => `<div class="turn"><div class="u">用户：${esc(t.user)}</div><div class="a">${esc(t.reply)}</div></div>`).join("")}
<div class="section-title">工具调用轨迹</div>
${a.toolCalls.map((t, i) => `<details class="toolcall"><summary>${i + 1}. <code>${esc(t.name)}</code> ${esc(JSON.stringify(t.args)).slice(0, 160)}${t.ok === false ? " " + tag("失败", "red") : ""}</summary><pre>参数 ${esc(JSON.stringify(t.args, null, 2))}\n返回 ${esc(JSON.stringify(t.result, null, 2))}</pre></details>`).join("") || '<p class="mut">没有工具调用记录。</p>'}`;
  const bad = a.status !== "通过";
  drawer(
    esc(openCase + " · " + (c?.title || "")),
    body,
    `${bad ? `<button class="primary" data-act="toLedger">记入 Bad Case 台账</button>` : ""}<button data-act="editChecks">修改这道题的检查项 →</button>`,
  );
}
function onePager(r) {
  const s = r.summary,
    g = r.gate;
  const v = S.project.versions.find((x) => x.version === r.suiteVersion);
  const agent = S.project.agents.find((a) => a.id === r.agentId);
  const base = g.baselineRunId ? doneRuns().find((x) => x.id === g.baselineRunId) : null;
  const failed = g.items.filter((i) => i.status !== "pass" && i.key !== "cost");
  const challenge = s.bySet?.挑战集;
  return [
    `# ${r.agentLabel} 评测报告`,
    `评测集 v${r.suiteVersion} · 每题 ${r.k} 次 · ${r.judgeMode === "rules" ? "仅规则裁判" : "规则 + LLM 裁判（" + r.judgeModel + "）"} · ${fmtTime(r.finishedAt)}`,
    ``,
    `一句话结论：${g.verdict === "放行" ? "过门，可以上线" : g.verdict === "拦下" ? "不能上线：" + failed.map((i) => i.detail).join("；") : "待复核：" + failed.map((i) => i.detail).join("；")}`,
    `关键数字：通过 ${s.passed}/${s.attempts}（${pct(s.passRate)}）${base ? "，上一版 " + pct(base.passRate) : ""} · ${r.k} 次全过 ${Math.round((s.passHatK || 0) * s.cases)}/${s.cases} 道 · 平均耗时 ${ms(s.latency.avg)} · 平均 token ${s.tokens.avg ? Math.round(s.tokens.avg) : "没测"}`,
    `尺子：评测集 v${r.suiteVersion}，${v?.note || "没有版本说明"}`,
    `Agent 改了什么：${agent?.note || "没填写"}`,
    `退步和风险：${g.regressions.length ? "退步 " + g.regressions.length + " 道（" + g.regressions.map((x) => x.id).join("、") + "）" : base ? "没有退步" : "没有基线，退步没测"} · 待核 ${s.pending} 次 · 挑战集${challenge ? " Pass^k " + pct(challenge.passHatK) : "没测"}`,
    `下一步：${g.verdict === "放行" ? "上线后每天巡检黄金集，低于 85% 报警" : "把失败的题记入 Bad Case，先排除尺子问题，再修 Agent，用同一版评测集回测"}`,
  ].join("\n");
}
export default {
  title: "评测记录",
  render() {
    const id = targetId();
    if (!id) return `<div class="head"><h1>评测记录</h1></div><div class="empty"><h3>还没有完成的评测</h3><p>在评测流水线里跑完第一轮后，记录会出现在这里。</p><button class="primary" data-act="toRun">去评测流水线 →</button></div>`;
    if (run()?.id !== id) {
      if (loading !== id) {
        loading = id;
        api("projects/" + S.project.id + "/runs/" + id)
          .then((r) => {
            S.run = r;
            attempt = 0;
            hooks.refresh();
          })
          .catch((e) => toast(e.message, true));
      }
      return `<div class="empty">正在加载报告…</div>`;
    }
    const r = run(),
      s = r.summary;
    if (r.status !== "done") return `<div class="empty"><h3>这次运行${esc(r.status)}</h3><p>${esc(r.error || "")}</p></div>`;
    const g = r.gate;
    return `
<div class="head"><div class="grow"><h1>评测记录</h1><p class="desc">${esc(r.agentLabel)} · 评测集 v${esc(r.suiteVersion)} · 每题 ${r.k} 次 · ${r.judgeMode === "rules" ? "仅规则裁判" : "规则 + LLM 裁判（" + esc(r.judgeModel) + "）"} · ${fmtTime(r.finishedAt)}${r.caseIds ? " · 试跑" : ""}</p></div>
<select id="runPick">${doneRuns()
      .map((x) => `<option value="${x.id}" ${x.id === r.id ? "selected" : ""}>${esc(x.agentLabel)} · v${esc(x.suiteVersion)} · ${fmtTime(x.createdAt)}${x.pilot ? " · 试跑" : ""}</option>`)
      .join("")}</select>
<button data-act="onePager">一页报告</button><a class="btn" href="/api/projects/${S.project.id}/runs/${r.id}/config">导出评测配置</a></div>
${gateCard(r)}
<div class="tiles gap">
<div class="tile"><small>单次通过率</small><strong>${pct(s.passRate)}</strong><small>${s.passed} / ${s.attempts} 次</small></div>
<div class="tile"><small>Pass@${r.k} · 能力上限</small><strong>${pct(s.passAtK)}</strong><small>至少过 1 次</small></div>
<div class="tile"><small>Pass^${r.k} · 稳定性</small><strong>${pct(s.passHatK)}</strong><small>${r.k} 次全过</small></div>
<div class="tile"><small>待核 / 错误</small><strong>${s.pending} / ${s.errors}</strong><small>计入分母</small></div>
<div class="tile"><small>平均耗时</small><strong>${ms(s.latency.avg)}</strong><small>P95 ${ms(s.latency.p95)}</small></div>
<div class="tile"><small>平均 token</small><strong>${s.tokens.avg ? Math.round(s.tokens.avg) : "—"}</strong><small>${s.cost ? "花费 $" + s.cost.toFixed(4) : "未报告花费"}</small></div></div>
${
  g.baselineRunId && g.comparable
    ? `<div class="cards c2 gap"><div class="card"><h3>退步 · ${g.regressions.length}</h3><p class="mut">上一版次次通过，这一版没有。</p>${g.regressions.map((x) => `<div class="row"><a href="#" data-act="case" data-id="${x.id}">${esc(x.id)} ${esc(x.title)}</a><span class="push"></span>${dots(x.before)} → ${dots(x.after)}</div>`).join("") || '<p class="faint">没有退步</p>'}</div>
<div class="card"><h3>进步 · ${g.improvements.length}</h3><p class="mut">上一版没有次次通过，这一版做到了。</p>${g.improvements.map((x) => `<div class="row"><a href="#" data-act="case" data-id="${x.id}">${esc(x.id)} ${esc(x.title)}</a><span class="push"></span>${dots(x.before)} → ${dots(x.after)}</div>`).join("") || '<p class="faint">没有</p>'}</div></div>`
    : ""
}
<div class="cards c3 gap">${breakdown("按评测集", s.bySet)}${breakdown("按题型", s.byType)}${breakdown("按场景", s.byScene, (k) => sceneById(k)?.name || k)}</div>
${s.topFailures.length ? `<div class="card gap"><h3>挂得最多的检查项</h3><p class="mut">按失败次数排序。先怀疑尺子：题、规则、裁判写对了吗？再看是 Agent 哪一层的问题。</p><table class="tbl gap-s"><tbody>${s.topFailures.map((f) => `<tr><td>${layerTag(f.layer)}</td><td>${esc(f.text)}</td><td class="num">${f.count} 次</td><td>${f.cases.map((id) => `<a href="#" data-act="case" data-id="${id}">${esc(id)}</a>`).join(" ")}</td></tr>`).join("")}</tbody></table></div>` : ""}
<div class="card gap"><div class="row"><h2>逐题结果</h2><small class="faint">点一行看对话、工具轨迹和每条检查的判分依据</small></div><div data-part="rows">${rows(r)}</div></div>`;
  },
  parts: { rows: () => rows(run()) },
  onChange(el) {
    if (el.id === "runPick") {
      go("report", el.value);
      return true;
    }
    if (el.id === "baseline") {
      api("projects/" + S.project.id + "/runs/" + run().id + "/baseline", { method: "POST", body: { baselineRunId: el.value || null } })
        .then(async (r) => {
          S.run = r;
          S.project = await api("projects/" + S.project.id);
          hooks.refresh();
        })
        .catch((e) => toast(e.message, true));
      return true;
    }
  },
  actions: {
    toRun: () => go("pipeline"),
    rowFilter(el) {
      rowFilter = el.dataset.v;
      document.querySelector('[data-part="rows"]').innerHTML = rows(run());
    },
    case(el) {
      openCase = el.dataset.id;
      const atts = run().results.filter((x) => x.caseId === openCase).sort((a, b) => a.attempt - b.attempt);
      attempt = Math.max(0, atts.findIndex((x) => x.status !== "通过"));
      caseDrawer();
    },
    attempt(el) {
      attempt = +el.dataset.i;
      caseDrawer();
    },
    editChecks() {
      closeDrawer();
      go("pipeline", "checks", openCase);
    },
    toLedger() {
      const r = run(),
        c = caseOf(openCase);
      const a = r.results.filter((x) => x.caseId === openCase).sort((x, y) => x.attempt - y.attempt)[attempt];
      const firstBad = a.checks.find((k) => k.status !== "通过" && k.layer !== "质量诊断") || a.checks.find((k) => k.status !== "通过");
      S.project.ledger ??= [];
      if (S.project.ledger.some((x) => x.runId === r.id && x.caseId === openCase && x.attempt === a.attempt)) return toast("这一条已经在台账里了");
      const entry = {
        id: nextId("CASE-", S.project.ledger, 3),
        createdAt: new Date().toISOString(),
        source: "离线评测",
        runId: r.id,
        agentLabel: r.agentLabel,
        suiteVersion: r.suiteVersion,
        caseId: openCase,
        attempt: a.attempt,
        input: (c?.turns || []).join(" / "),
        behavior: (a.output || a.error || "").slice(0, 400),
        tools: a.toolCalls.map((t) => t.name + " " + JSON.stringify(t.args)).join("；").slice(0, 600),
        judgment: a.status === "待核" ? "待确认" : "错",
        failedCheck: firstBad ? firstBad.text + (firstBad.reason ? "（" + firstBad.reason.slice(0, 120) + "）" : "") : "",
        category: "",
        cause: "",
        route: "",
        status: "待处理",
        newCases: [],
        note: "",
      };
      S.project.ledger.push(entry);
      save("ledger");
      closeDrawer();
      toast("已记入台账 " + entry.id + "，去 ⑦ Bad Case 回流里归因");
    },
    onePager() {
      const text = onePager(run());
      drawer(
        "一页评测报告",
        `<p class="mut">只写结果里有的数字，没测的写"没测"。可以直接复制发给团队。</p><pre id="onePager">${esc(text)}</pre>`,
        `<button class="primary" data-act="copyOnePager">复制</button>`,
      );
    },
    async copyOnePager() {
      await navigator.clipboard.writeText(document.getElementById("onePager").textContent);
      toast("已复制");
    },
  },
};
