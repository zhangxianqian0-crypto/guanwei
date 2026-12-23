import { S, api, esc, toast } from "../core.js";
export default {
  title: "新建评测项目",
  render() {
    return `<div class="head"><div><h1>新建评测项目</h1><p class="desc">一个项目对应一个要评测的 Agent。创建后进入评测流水线：导入需求 → 拆解 · 出题 · 出标准 → 自动评测 → 报告与回流。AI 做完每一步都会停下来等你确认。</p></div></div>
<div class="card" style="max-width:640px"><div class="col">
<label class="f">项目名称<input id="newName" placeholder="例如：客服退款助手"></label>
<label class="f">一句话说明<textarea id="newDesc" rows="2" placeholder="这个 Agent 帮谁、完成什么任务"></textarea></label>
<div class="row"><span class="push"></span>${S.projects.length ? `<a href="#/${esc(S.projects[0].id)}/pipeline">取消</a>` : ""}<button class="primary" data-act="create">创建，开始导入需求 →</button></div>
</div></div>`;
  },
  actions: {
    async create() {
      const name = document.getElementById("newName").value.trim();
      if (!name) return toast("请填写项目名称", true);
      const p = await api("projects", { method: "POST", body: { name, description: document.getElementById("newDesc").value.trim() } });
      S.projects = await api("projects");
      location.hash = "#/" + p.id + "/pipeline/import";
    },
  },
};
