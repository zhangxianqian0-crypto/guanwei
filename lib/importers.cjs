// Bring a PRD in: Feishu/Lark doc (through the local lark-cli, as the signed-in user),
// Word .docx, or plain text / Markdown.
const { execFile } = require("node:child_process");
const os = require("node:os"),
  path = require("node:path");
const fail = (msg, status = 400) => Object.assign(Error(msg), { status });
const PATHS = [path.join(os.homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
const { execFileSync } = require("node:child_process");
// Command-line tools ignore the macOS system proxy; pass it on explicitly when set.
let systemProxy;
function macProxy() {
  if (systemProxy !== undefined) return systemProxy;
  systemProxy = null;
  if (process.platform !== "darwin" || process.env.HTTPS_PROXY || process.env.https_proxy) return systemProxy;
  try {
    const out = execFileSync("/usr/sbin/scutil", ["--proxy"], { encoding: "utf8", timeout: 3000 });
    const get = (k) => out.match(new RegExp("\\b" + k + "\\s*:\\s*(\\S+)"))?.[1];
    if (get("HTTPSEnable") === "1" && get("HTTPSProxy")) systemProxy = "http://" + get("HTTPSProxy") + ":" + (get("HTTPSPort") || "80");
  } catch {}
  return systemProxy;
}
const env = (proxy) => ({
  ...process.env,
  PATH: [...PATHS, process.env.PATH || ""].join(":"),
  ...(proxy ? { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy } : {}),
});
function run(cmd, args, { input, timeout = 60000, proxy } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { env: env(proxy), timeout, maxBuffer: 30 * 1024 * 1024 }, (err, stdout, stderr) =>
      err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr }),
    );
    if (input != null) child.stdin.end(input);
  });
}
const decode = (s) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
// Feishu returns tables as one-line HTML. Turn each <tr> into its own Markdown row so
// the table is readable and every row can be cited by line number. rowspan is carried down.
function htmlTables(md) {
  return md.replace(/<table[\s\S]*?<\/table>/gi, (table) => {
    const rows = [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) =>
      [...m[1].matchAll(/<t([hd])([^>]*)>([\s\S]*?)<\/t[hd]>/gi)].map((c) => ({
        head: c[1].toLowerCase() === "h",
        span: Number(c[2].match(/rowspan="?(\d+)/i)?.[1] || 1),
        text: decode(c[3].replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").replace(/\|/g, "/").trim(),
      })),
    );
    if (!rows.length) return table;
    const carry = []; // column -> { text, left }
    const out = rows.map((cells) => {
      const line = [];
      let col = 0;
      for (const cell of cells) {
        while (carry[col]?.left > 0) line[col] = carry[col].text, carry[col].left--, col++;
        line[col] = cell.text;
        if (cell.span > 1) carry[col] = { text: cell.text, left: cell.span - 1 };
        col++;
      }
      while (carry[col]?.left > 0) line[col] = carry[col].text, carry[col].left--, col++;
      return line;
    });
    const width = Math.max(...out.map((r) => r.length));
    const fmt = (r) => "| " + Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ") + " |";
    const headed = rows[0].every((c) => c.head);
    return "\n" + [fmt(out[0]), "|" + "---|".repeat(width), ...out.slice(headed ? 1 : 0).map(fmt)].join("\n") + "\n";
  });
}
// Keep line structure (citations use line numbers) but drop markup the reader does not need.
function cleanMarkdown(md) {
  return (
    htmlTables(String(md || "").replace(/\r\n?/g, "\n"))
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<\/?(?:title|fragment|excerpt|callout|grid|column|quote-container|view|span|div|font|text)(?:\s[^>]*)?>/gi, "")
      .replace(/[ \t]+$/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n"
  );
}
const FEISHU = /^https:\/\/[\w.-]*(?:feishu\.cn|feishu\.net|larksuite\.com|larkoffice\.com)\/(?:docx|wiki|docs)\/[A-Za-z0-9_-]+/;
// lark-cli prints [WARN] lines and then a JSON error object on stderr.
const errorInfo = (raw) => {
  const text = String(raw || "")
    .split("\n")
    .filter((l) => !/^\[lark-cli\]/.test(l))
    .join("\n");
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  try {
    const j = JSON.parse(json);
    return { type: j.error?.type || "", code: j.error?.code, message: j.error?.message || j.msg || j.message || json };
  } catch {
    return { type: "", message: text.trim() || String(raw || "").trim() };
  }
};
const errorText = (raw) => errorInfo(raw).message;
async function fromFeishu(url) {
  url = String(url || "").trim();
  if (!FEISHU.test(url) && !/^[A-Za-z0-9]{20,40}$/.test(url))
    throw fail("请粘贴飞书文档链接（链接里有 /docx/ 或 /wiki/），或文档 token");
  const args = ["docs", "+fetch", "--doc", url, "--doc-format", "markdown", "--as", "user"];
  let out;
  try {
    try {
      out = await run("lark-cli", args, { proxy: macProxy() });
    } catch (e) {
      // A proxy that is down looks like a network error; try once without it.
      if (!macProxy() || e.code === "ENOENT" || errorInfo(e.stderr || e.stdout).type !== "network") throw e;
      out = await run("lark-cli", args, { proxy: null });
    }
  } catch (e) {
    if (e.code === "ENOENT") throw fail("本机没有安装 lark-cli，无法直接读取飞书文档。请在飞书里导出为 Word 或 Markdown 后上传。");
    const info = errorInfo((e.stdout || "").trim() || (e.stderr || "").trim() || e.message);
    const msg = String(info.message).slice(0, 240);
    if (info.type === "network") throw fail("连不上飞书（网络超时）。请检查网络或代理后重试。");
    if (/auth|login|token expired|unauthorized|99991/i.test(msg)) throw fail("飞书登录已失效，请在终端运行 lark-cli auth login 后重试。（" + msg + "）");
    if (/not found|3380002|invalid document/i.test(msg)) throw fail("找不到这篇文档：请确认链接完整，且你的飞书账号能打开它。");
    if (/permission|forbidden|no access|1770032/i.test(msg)) throw fail("你的飞书账号没有这篇文档的阅读权限。");
    throw fail("读取飞书文档失败：" + msg);
  }
  let j;
  try {
    j = JSON.parse(out.stdout);
  } catch {
    throw fail("lark-cli 返回的不是 JSON");
  }
  if (j.ok === false) throw fail("读取飞书文档失败：" + errorText(JSON.stringify(j)).slice(0, 300));
  const doc = j.data?.document || {};
  const text = cleanMarkdown(doc.content);
  if (text.trim().length < 10) throw fail("这篇飞书文档没有可读的正文");
  return {
    name: (text.match(/^#\s+(.+)$/m)?.[1] || "飞书文档").trim().slice(0, 80),
    text,
    source: { type: "feishu", url, revision: doc.revision_id ?? null, fetchedAt: new Date().toISOString() },
  };
}
async function fromDocx(name, base64) {
  if (!base64 || base64.length > 20_000_000) throw fail("Word 文件为空或超过 15 MB");
  let out;
  try {
    out = await run("python3", ["-I", path.join(__dirname, "docx2md.py")], { input: base64 });
  } catch (e) {
    throw fail("解析 Word 文件失败，请确认是 .docx 格式：" + String(e.stderr || e.message).split("\n").filter(Boolean).at(-1));
  }
  const text = cleanMarkdown(JSON.parse(out.stdout).text);
  if (text.trim().length < 10) throw fail("Word 文件里没有可读的正文");
  return { name: String(name || "Word 文档").replace(/\.docx$/i, "").slice(0, 80), text, source: { type: "docx", fetchedAt: new Date().toISOString() } };
}
function fromText(name, text) {
  const t = cleanMarkdown(text);
  if (t.trim().length < 10) throw fail("正文太短");
  return { name: String(name || t.match(/^#\s+(.+)$/m)?.[1] || "需求文档").trim().slice(0, 80), text: t, source: { type: "text", fetchedAt: new Date().toISOString() } };
}
module.exports = { fromFeishu, fromDocx, fromText, cleanMarkdown, htmlTables, errorInfo, FEISHU };
