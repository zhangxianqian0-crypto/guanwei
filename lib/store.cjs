// File-based storage: one project.json per project plus one file per run.
const fs = require("node:fs"),
  path = require("node:path"),
  { randomBytes } = require("node:crypto");
const { DEFAULT_GATE, DEFAULT_JUDGE, DEFAULT_ANALYZER } = require("./schema.cjs");
const ROOT = process.env.ZHIHENG_DATA || path.join(__dirname, "..", "data");
const DIR = path.join(ROOT, "projects");
const validId = (id) => typeof id === "string" && /^[a-z0-9][a-z0-9-]{1,40}$/.test(id);
const validRun = (id) => typeof id === "string" && /^run-[a-z0-9-]{6,40}$/.test(id);
const dir = (pid) => {
  if (!validId(pid)) throw Object.assign(Error("项目编号无效"), { status: 400 });
  return path.join(DIR, pid);
};
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const uid = (prefix) =>
  prefix + "-" + new Date().toISOString().slice(0, 10).replaceAll("-", "") + "-" + randomBytes(3).toString("hex");

function list() {
  if (!fs.existsSync(DIR)) return [];
  return fs
    .readdirSync(DIR)
    .filter((id) => validId(id) && fs.existsSync(path.join(DIR, id, "project.json")))
    .map((id) => read(path.join(DIR, id, "project.json")))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
function exists(pid) {
  return validId(pid) && fs.existsSync(path.join(dir(pid), "project.json"));
}
function get(pid) {
  if (!exists(pid)) throw Object.assign(Error("项目不存在"), { status: 404 });
  const p = read(path.join(dir(pid), "project.json"));
  // Fields added after a project was created.
  p.analyzer ??= { ...DEFAULT_ANALYZER };
  p.tools ??= [];
  p.ledger ??= [];
  p.pipeline ??= derivePipeline(p);
  return p;
}
function derivePipeline(p) {
  const cases = p.draft?.cases || [];
  const a = p.analysis || {};
  const st = (done, some) => ({ state: done ? "done" : some ? "review" : "todo" });
  return {
    consent: !!a.scenes?.length, // a person already sent this PRD to the model once
    import: st(!!p.prd?.text, false),
    analyze: st(a.confirmed?.scenes && a.confirmed?.flows, a.scenes?.length),
    cases: st(false, cases.length),
    checks: st(false, cases.some((c) => c.checks?.length)),
    run: { state: "todo" },
    report: { state: "todo" },
  };
}
function save(p) {
  p.updatedAt = new Date().toISOString();
  write(path.join(dir(p.id), "project.json"), p);
  return p;
}
function blankProject({ id, name, description = "" }) {
  return {
    id: id || uid("p").toLowerCase(),
    name,
    description,
    createdAt: new Date().toISOString(),
    prd: { name: "", text: "" },
    analysis: { metrics: [], scenes: [], questions: [], confirmed: {} },
    draft: { cases: [] },
    versions: [],
    agents: [],
    judge: { ...DEFAULT_JUDGE },
    analyzer: { ...DEFAULT_ANALYZER },
    tools: [],
    gate: { ...DEFAULT_GATE },
    ledger: [],
    calibration: [],
    pipeline: { consent: false, import: { state: "todo" }, analyze: { state: "todo" }, cases: { state: "todo" }, checks: { state: "todo" }, run: { state: "todo" }, report: { state: "todo" } },
  };
}
function create(input) {
  const name = String(input.name || "").trim();
  if (!name) throw Object.assign(Error("请填写项目名称"), { status: 400 });
  const p = blankProject({ ...input, name });
  if (exists(p.id)) throw Object.assign(Error("项目已存在"), { status: 409 });
  return save(p);
}
const runFile = (pid, rid) => {
  if (!validRun(rid)) throw Object.assign(Error("运行编号无效"), { status: 400 });
  return path.join(dir(pid), "runs", rid + ".json");
};
function saveRun(pid, run) {
  write(runFile(pid, run.id), run);
  return run;
}
function getRun(pid, rid) {
  const f = runFile(pid, rid);
  if (!fs.existsSync(f)) throw Object.assign(Error("运行不存在"), { status: 404 });
  return read(f);
}
function listRuns(pid) {
  const d = path.join(dir(pid), "runs");
  if (!fs.existsSync(d)) return [];
  return fs
    .readdirSync(d)
    .filter((f) => /^run-[a-z0-9-]+\.json$/.test(f))
    .map((f) => read(path.join(d, f)))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}
const configFile = (pid, rid) => path.join(dir(pid), "runs", rid + ".promptfooconfig.json");
module.exports = {
  ROOT,
  list,
  get,
  save,
  create,
  exists,
  blankProject,
  saveRun,
  getRun,
  listRuns,
  configFile,
  uid,
  write,
};
