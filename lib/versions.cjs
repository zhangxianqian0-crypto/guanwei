// Freezing the working draft into an immutable eval set version (the "ruler").
const { validateCase } = require("./schema.cjs");
const content = (c) => JSON.stringify({ t: c.title, s: c.scene, b: c.branch, y: c.type, set: c.set, u: c.turns, x: c.context, e: c.expected, k: c.checks });
function diff(prev, next) {
  const before = new Map((prev || []).map((c) => [c.id, c]));
  const after = new Map(next.map((c) => [c.id, c]));
  return {
    added: next.filter((c) => !before.has(c.id)).map((c) => c.id),
    removed: [...before.keys()].filter((id) => !after.has(id)),
    modified: next.filter((c) => before.has(c.id) && content(before.get(c.id)) !== content(c)).map((c) => c.id),
  };
}
function nextVersion(project) {
  const last = project.versions.at(-1)?.version;
  if (!last) return "1.0";
  const [a, b] = last.split(".").map(Number);
  return a + "." + ((b || 0) + 1);
}
function freeze(project, { version, note } = {}) {
  const cases = project.draft.cases;
  if (!cases.length) throw Object.assign(Error("评测集还没有用例"), { status: 400 });
  const bad = cases
    .map((c) => ({ id: c.id, errors: validateCase(c).filter((i) => i.level === "error") }))
    .filter((x) => x.errors.length);
  if (bad.length)
    throw Object.assign(Error("有 " + bad.length + " 道题不满足标准：" + bad.map((x) => x.id + "（" + x.errors[0].msg + "）").join("；")), {
      status: 400,
    });
  const v = String(version || nextVersion(project)).trim();
  if (!/^\d+\.\d+$/.test(v) || project.versions.some((x) => x.version === v))
    throw Object.assign(Error("版本号需形如 1.2，且不能重复"), { status: 400 });
  const changes = diff(project.versions.at(-1)?.cases, cases);
  if (project.versions.length && !changes.added.length && !changes.removed.length && !changes.modified.length)
    throw Object.assign(Error("和上一版相比没有变化"), { status: 400 });
  if (!String(note || "").trim()) throw Object.assign(Error("请写清这一版改了什么、为什么改"), { status: 400 });
  const entry = { version: v, note: String(note).trim(), createdAt: new Date().toISOString(), cases: structuredClone(cases), changes };
  project.versions.push(entry);
  return entry;
}
module.exports = { freeze, diff, nextVersion };
