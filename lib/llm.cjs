// Minimal OpenAI-compatible chat call shared by the judge and (later) PRD analysis.
const { secret } = require("./env.cjs");
async function chat(cfg, messages, { json = true, timeoutMs = 90000 } = {}) {
  if (!cfg?.model || !cfg?.baseUrl) throw Error("没有配置模型（项目设置）");
  const key = secret(cfg.keyEnv);
  if (!key) throw Error("未配置裁判模型密钥（环境变量 " + cfg.keyEnv + "）");
  const url = String(cfg.baseUrl).replace(/\/$/, "") + "/chat/completions";
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0,
        ...(json ? { response_format: { type: "json_object" } } : {}),
        messages,
      }),
    });
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    if (!res.ok) throw Error("模型接口 HTTP " + res.status);
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content || "";
    return { content: json ? JSON.parse(content) : content, usage: data.usage || {} };
  }
}
module.exports = { chat };
