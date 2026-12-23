// promptfoo provider for any agent under evaluation.
// Each tool call becomes an OpenTelemetry span so promptfoo's trajectory:* assertions
// and the Traces tab see the same evidence the 观微 report shows.
const path = require("node:path");
const { trace, SpanKind, SpanStatusCode } = require("@opentelemetry/api");
const { secret, redact } = require("./env.cjs");

const pick = (obj, p) =>
  !p ? undefined : String(p).split(".").reduce((v, k) => (v == null ? undefined : v[/^\d+$/.test(k) ? +k : k]), obj);
const clip = (v, n) => {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? null);
  return s.length > n ? s.slice(0, n) + "…" : s;
};
function normalizeCalls(list) {
  if (!Array.isArray(list)) return [];
  return list.map((c) => {
    const fn = c.function || {};
    let args = c.args ?? c.arguments ?? c.input ?? c.parameters ?? fn.arguments;
    if (typeof args === "string")
      try {
        args = JSON.parse(args);
      } catch {}
    return {
      name: String(c.name || c.tool || c.tool_name || fn.name || "unknown"),
      args: args ?? {},
      result: c.result ?? c.output,
      ok: c.ok ?? (c.error ? false : c.status ? !/error|fail/i.test(c.status) : true),
    };
  });
}
function normalizeUsage(u) {
  if (!u || typeof u !== "object") return {};
  const prompt = Number(u.prompt_tokens ?? u.input_tokens ?? u.prompt ?? 0) || 0;
  const completion = Number(u.completion_tokens ?? u.output_tokens ?? u.completion ?? 0) || 0;
  return { prompt, completion, total: Number(u.total_tokens ?? u.total ?? prompt + completion) || 0 };
}
function auth(cfg, headers) {
  if (!cfg.keyEnv) return;
  const key = secret(cfg.keyEnv);
  if (!key) throw Error("未找到环境变量 " + cfg.keyEnv + "，请在项目根目录的 .env 文件中配置");
  headers[cfg.authHeader || "Authorization"] = (cfg.authPrefix ?? "Bearer ") + key;
}

const ADAPTERS = {
  async http(cfg, message, history, context, session) {
    if (!/^https?:\/\//.test(cfg.url || "")) throw Error("接口地址需以 http:// 或 https:// 开头");
    const headers = { "Content-Type": "application/json", ...(cfg.headers || {}) };
    auth(cfg, headers);
    const body = {
      ...(cfg.extraBody || {}),
      [cfg.inputField || "message"]: message,
      [cfg.historyField || "history"]: history,
      [cfg.contextField || "context"]: context,
      session_id: session,
    };
    const res = await fetch(cfg.url, {
      method: cfg.method || "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Number(cfg.timeoutMs) || 120000),
    });
    const text = await res.text();
    if (!res.ok) throw Error("HTTP " + res.status + " " + text.slice(0, 200));
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw Error("接口返回的不是 JSON");
    }
    const reply = pick(data, cfg.outputPath || "reply");
    if (typeof reply !== "string") throw Error("按路径「" + (cfg.outputPath || "reply") + "」没有找到回复文本");
    return {
      reply,
      toolCalls: pick(data, cfg.toolCallsPath || "tool_calls") || [],
      usage: normalizeUsage(pick(data, cfg.usagePath || "usage")),
    };
  },
  async openai(cfg, message, history, context) {
    const headers = { "Content-Type": "application/json" };
    auth(cfg, headers);
    const system = [cfg.system, Object.keys(context).length ? "上下文：" + JSON.stringify(context) : ""]
      .filter(Boolean)
      .join("\n");
    const res = await fetch(String(cfg.baseUrl || "").replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(Number(cfg.timeoutMs) || 120000),
      body: JSON.stringify({
        model: cfg.model,
        temperature: cfg.temperature ?? 0.7,
        messages: [...(system ? [{ role: "system", content: system }] : []), ...history, { role: "user", content: message }],
      }),
    });
    if (!res.ok) throw Error("HTTP " + res.status + " " + (await res.text()).slice(0, 200));
    const data = await res.json();
    const m = data.choices?.[0]?.message || {};
    return { reply: m.content || "", toolCalls: m.tool_calls || [], usage: normalizeUsage(data.usage) };
  },
  async module(cfg, message, history, context, session) {
    const file = path.isAbsolute(cfg.path || "") ? cfg.path : path.resolve(__dirname, "..", cfg.path || "");
    const mod = require(file);
    const fn = typeof mod === "function" ? mod : mod.default || mod.respond || mod.run;
    if (typeof fn !== "function") throw Error("模块需要导出一个函数");
    const r = await fn({ message, history, context, session_id: session });
    const reply = r?.reply ?? r?.output;
    if (typeof reply !== "string") throw Error("模块需要返回 { reply, tool_calls }");
    return { reply, toolCalls: r.tool_calls ?? r.toolCalls ?? [], usage: normalizeUsage(r.usage) };
  },
};

function emitSpans(calls) {
  const tracer = trace.getTracer("zhiheng.agent", "1.0");
  // trajectory:* sorts by start time; spans emitted in one tick tie, so give each a
  // strictly increasing timestamp that preserves the agent's real call order.
  const base = Date.now() - calls.length * 3;
  for (const [i, c] of calls.entries()) {
    const at = base + i * 3;
    const s = tracer.startSpan("execute_tool " + c.name, {
      kind: SpanKind.CLIENT,
      startTime: at,
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": c.name,
        "gen_ai.tool.call.arguments": clip(c.args, 4000),
        "gen_ai.tool.call.result": redact(clip(c.result, 2000)),
        "zhiheng.turn": c.turn,
      },
    });
    if (!c.ok) s.setStatus({ code: SpanStatusCode.ERROR });
    s.end(at + 1);
  }
}

// Runs every turn of one case against the agent. Used by promptfoo and by the probe API.
async function converse(agent, turns, context = {}, session = "zh-" + Date.now()) {
  const run = ADAPTERS[agent.adapter];
  if (!run) throw Error("未知的接入方式 " + agent.adapter);
  const history = [],
    toolCalls = [],
    transcript = [];
  const usage = { prompt: 0, completion: 0, total: 0 };
  const t0 = Date.now();
  for (const [i, message] of turns.entries()) {
    const r = await run(agent.config || {}, message, history.slice(), context, session);
    const calls = normalizeCalls(r.toolCalls).map((c) => ({ ...c, turn: i + 1 }));
    toolCalls.push(...calls);
    history.push({ role: "user", content: message }, { role: "assistant", content: r.reply });
    transcript.push({ turn: i + 1, user: message, reply: r.reply });
    for (const k of Object.keys(usage)) usage[k] += r.usage?.[k] || 0;
  }
  return { output: transcript.at(-1).reply, transcript, toolCalls, usage, latencyMs: Date.now() - t0 };
}

class ZhihengAgentProvider {
  constructor(options = {}) {
    this.config = options.config || {};
    this.label = options.label;
  }
  id() {
    return "zhiheng:" + (this.config.agent?.id || "agent");
  }
  async callApi(prompt, context = {}) {
    const agent = this.config.agent;
    const vars = context.vars || {};
    let turns, caseContext;
    try {
      turns = JSON.parse(vars.turns);
    } catch {}
    if (!Array.isArray(turns) || !turns.length) turns = [prompt];
    try {
      caseContext = JSON.parse(vars.context || "{}");
    } catch {
      caseContext = {};
    }
    const meta = { caseId: vars.case_id, attempt: context.repeatIndex ?? 0, agent: { id: agent?.id, name: agent?.name, version: agent?.version } };
    try {
      const r = await converse(agent, turns, caseContext, "zh-" + vars.case_id + "-" + (context.repeatIndex ?? 0) + "-" + Date.now());
      emitSpans(r.toolCalls);
      return {
        output: r.output,
        latencyMs: r.latencyMs,
        tokenUsage: { prompt: r.usage.prompt, completion: r.usage.completion, total: r.usage.total },
        metadata: { ...meta, toolCalls: r.toolCalls, transcript: r.transcript },
      };
    } catch (e) {
      return { error: "调用 Agent 失败：" + redact(e.message), metadata: meta };
    }
  }
}
module.exports = ZhihengAgentProvider;
module.exports.converse = converse;
module.exports.normalizeCalls = normalizeCalls;
