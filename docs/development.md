# 架构与本机 API

```mermaid
flowchart LR
  A[网页工作台] --> B[Node.js 本机服务]
  B --> C[需求导入与场景拆解]
  C --> D[确认并冻结评测集]
  D --> E[promptfoo 执行进程]
  E --> F[被测 Agent]
  F --> G[规则与模型判分]
  G --> H[人工复核与门禁]
  H --> I[失败案例与回归]
  I --> D
```

入口为 [server.cjs](../server.cjs)。页面由 [web/js](../web/js) 渲染。[pipeline.cjs](../lib/pipeline.cjs) 负责工作流，[compile.cjs](../lib/compile.cjs) 生成评测配置，[provider.cjs](../lib/provider.cjs) 处理多轮调用。调整指标时同时检查 [metrics.cjs](../lib/metrics.cjs) 和 [gate.cjs](../lib/gate.cjs)。

## 只读请求

默认地址为 http://127.0.0.1:17640 。先获取项目 ID，再查询运行记录。

```bash
curl -s http://127.0.0.1:17640/api/projects
curl -s http://127.0.0.1:17640/api/projects/demo-leave
curl -s http://127.0.0.1:17640/api/projects/demo-leave/runs
```

单次报告可通过 GET /api/projects/{项目ID}/runs/{运行ID} 读取。内部接口随界面演进，集成前请对照当前版本的路由。

## 测试

安装 Node.js 24 和 Python 3，运行 `npm ci`，再运行 `npm test`。测试包括文档解析、多轮适配、判分、流水线和端到端运行。只调试单元测试时可运行 `node --test test/unit.test.cjs`。
