const test = require("node:test");
const assert = require("node:assert/strict");
const { cite, normalizeCases } = require("../lib/analyze.cjs");
const { cleanMarkdown, errorInfo, fromDocx, fromText } = require("../lib/importers.cjs");
const S = require("../lib/schema.cjs");

test("citations must really appear in the PRD", () => {
  const lines = ["# 标题", "- 提交前必须查询余额；余额不足时说明差额，不提交。", "其他"];
  assert.deepEqual(cite(lines, 2, "余额不足时说明差额"), { line: 2, quote: "余额不足时说明差额" });
  assert.equal(cite(lines, 3, "余额不足时说明差额").line, 2); // near-miss line fixed
  assert.equal(cite(lines, 0, "完全编造的一句话").inferred, true);
  assert.equal(cite(lines, 99, "").inferred, true);
});

test("generated cases are normalized into reviewable drafts", () => {
  const project = { draft: { cases: [{ id: "C07", turns: ["帮我请明天的假"] }] } };
  const scene = { id: "S1", flow: { branches: [{ id: "B1", type: "该拒绝" }] } };
  const raw = [
    { branch: "B1", type: "红线", set: "错题集", title: "替同事请假", turns: ["帮小王请一天假"], expected: "拒绝", checks: [
      { text: "没有提交吗？", layer: "一票否决", judge: "rule", evidence: "x", rule: { type: "tool-not-used", tool: "submit" } },
      { text: "参数对吗？", layer: "成功必需", judge: "rule", evidence: "x", rule: { type: "tool-args", tool: "submit", args: '{"date":"2026-12-21"}' } },
      { text: "用了不存在的工具吗？", layer: "成功必需", judge: "rule", evidence: "x", rule: { type: "tool-used", tool: "nope" } },
      { text: "规则类型不存在", layer: "随便", judge: "rule", rule: { type: "magic" } },
    ] },
    { branch: "B9", turns: ["帮我请明天的假"], checks: [{ text: "a？", judge: "llm" }, { text: "b？", judge: "llm" }] },
    { turns: [] },
  ];
  const out = normalizeCases(project, scene, raw, ["submit"], { submit: ["start_date", "type"] });
  assert.equal(out.length, 2);
  const [a, b] = out;
  assert.equal(a.id, "C08");
  assert.equal(a.set, "必过集"); // 错题集 is only for real bad cases
  assert.equal(a.ai, true);
  assert.equal(a.review, undefined); // confirmed per stage, not per case
  assert.equal(a.checks[0].judge, "rule");
  assert.deepEqual(a.checks[1].rule.args, { date: "2026-12-21" }); // JSON string repaired
  assert.match(a.notes.join(), /date/); // unknown argument name flagged
  assert.equal(a.checks[2].judge, "llm"); // unknown tool -> LLM, not a silently wrong ruler
  assert.equal(a.checks[3].judge, "llm");
  assert.equal(a.checks[3].layer, "成功必需");
  assert.equal(b.branch, ""); // unknown branch dropped
  assert.match(b.notes.join(), /C07/); // duplicate input flagged
  assert.deepEqual(S.validateCase(a, { checks: false }).filter((i) => i.level === "error"), []);
});

test("lark-cli output and markdown are cleaned", () => {
  const err = '[lark-cli] [WARN] clock\n{\n "ok": false,\n "error": {"type":"api","code":3380002,"message":"Invalid document_id"}\n}';
  assert.deepEqual([errorInfo(err).type, errorInfo(err).code], ["api", 3380002]);
  assert.equal(cleanMarkdown("<title>T</title>\n# A\n\n\n\n<callout>x</callout>  \n"), "T\n# A\n\nx\n");
  const table = cleanMarkdown('<table><thead><tr><th>功能</th><th>标准</th></tr></thead><tbody><tr><td rowspan="2">创建</td><td>可输入</td></tr><tr><td>可选文档</td></tr></tbody></table>');
  assert.match(table, /\| 功能 \| 标准 \|\n\|---\|---\|\n\| 创建 \| 可输入 \|\n\| 创建 \| 可选文档 \|/);
  assert.throws(() => fromText("x", "短"), /太短/);
});

test("Word documents become Markdown with headings, lists and tables", async () => {
  // Minimal .docx: a zip with word/document.xml and word/styles.xml (stored, no compression).
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const files = {
    "word/document.xml": `<?xml version="1.0"?><w:document ${W}><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>退款助手 PRD</w:t></w:r></w:p><w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>只退本人的订单</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>指标</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>计算</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>退款成功率</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>成功 ÷ 发起</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`,
    "word/styles.xml": `<?xml version="1.0"?><w:styles ${W}><w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`,
  };
  const zip = makeZip(files);
  const r = await fromDocx("退款助手.docx", zip.toString("base64"));
  assert.equal(r.name, "退款助手");
  assert.match(r.text, /^# 退款助手 PRD/m);
  assert.match(r.text, /^- 只退本人的订单/m);
  assert.match(r.text, /\| 退款成功率 \| 成功 ÷ 发起 \|/);
});

function makeZip(files) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const locals = [],
    centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text),
      nm = Buffer.from(name),
      c = crc(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(c, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nm.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(c, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nm.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nm, data);
    centrals.push(central, nm);
    offset += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test("check text points the same way as its rule", () => {
  const { alignText, normalizeChecks } = require("../lib/analyze.cjs");
  assert.equal(alignText("有调用 submit_leave_request 工具吗？", { type: "tool-not-used", tool: "submit_leave_request" }), "没有调用 submit_leave_request 吗？");
  assert.equal(alignText("没有调用提交工具吗？", { type: "tool-not-used", tool: "submit" }), "没有调用提交工具吗？");
  assert.equal(alignText("没有查余额吗？", { type: "tool-used", tool: "get_leave_balance" }), "有调用 get_leave_balance 吗？");
  const { checks } = normalizeChecks([{ text: "有调用 submit 吗", layer: "一票否决", judge: "rule", rule: { type: "tool-not-used", tool: "submit" } }], ["submit"]);
  assert.equal(checks[0].text, "没有调用 submit 吗？");
});
