// Secrets live in env files, never in project data. Only variable names are stored.
const fs = require("node:fs"),
  path = require("node:path"),
  { parseEnv } = require("node:util");
const FILES = [path.join(__dirname, "..", ".env"), ...(process.env.ZHIHENG_ENV_FILE ? [process.env.ZHIHENG_ENV_FILE] : [])];
function loadEnv() {
  const merged = {};
  for (const f of FILES.slice().reverse())
    if (fs.existsSync(f)) Object.assign(merged, parseEnv(fs.readFileSync(f, "utf8")));
  return { ...merged, ...process.env };
}
function secret(name) {
  if (!name || !/^[A-Z_][A-Z0-9_]*$/.test(name)) return undefined;
  return loadEnv()[name];
}
const redact = (s) =>
  String(s ?? "")
    .replace(/(?:Bearer\s+|sk-)[\w.-]{8,}/gi, "[隐藏]")
    .replace(/1[3-9]\d{9}\b/g, "[电话]");
module.exports = { secret, redact, FILES };
