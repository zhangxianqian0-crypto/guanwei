<div align="center">
<img src="web/logo.svg" alt="观微" width="96">

# 观微 · Guanwei

**把产品需求变成可重复执行的 Agent 测试，逐轮检查回答、工具调用和业务结果。**

[![CI](https://github.com/zhangxianqian0-crypto/guanwei/actions/workflows/ci.yml/badge.svg)](https://github.com/zhangxianqian0-crypto/guanwei/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-black)](LICENSE)
![Node.js](https://img.shields.io/badge/Node.js-24-333333)

[快速开始](#快速开始) · [如何读报告](#如何读报告) · [接入自己的 Agent](docs/guide.md) · [开发与 API](docs/development.md) · [更新记录](CHANGELOG.md)
</div>

![观微评测流水线，选择 Agent 版本并预估调用次数](docs/images/workbench.png)

## 为什么做这类评测

用户说「我想下周一请假」，助手回复「已提交」。它算对日期了吗？用户确认过吗？请假系统真的收到了申请吗？

观微把这三件事分开检查。你可以核对对话、查看工具入参和返回值，并让人工复核有争议的判分。内置的请假助手提供两个版本，方便用相同的题目验证修复效果。

## 快速开始

推荐 Node.js 24 和 npm。前端无需单独构建。首次启动会创建演示项目。

```bash
git clone https://github.com/zhangxianqian0-crypto/guanwei.git
cd guanwei
npm ci
npm start
```

打开 [本机工作台](http://127.0.0.1:17640/)，无需模型密钥就能体验一次规则评测。

1. 打开「请假助手（演示）」的「自动评测」，选择 v1，每题执行 1 次。
2. 将评分方式改为「只用规则」，点击「开始评测」。从报告中打开一道失败的题，核对日期和提交参数。
3. 换成 v2，保持评测集和次数一致。到「评测记录」对比两次结果。

**规则模式会跳过需要模型判断的语义问题。** 报告中的问号代表证据不足或待复核，不能直接据此决定上线。

## 从需求到回归

| 阶段 | 你可以做什么 | 留下的证据 |
| --- | --- | --- |
| 导入需求 | 粘贴文本，上传 Word，或读取有权限的飞书文档 | 需求原文 |
| 设计用例 | 审阅 AI 拆解的场景、对话和评分标准 | 可复用的评测集版本 |
| 自动评测 | 选择 Agent、评分方式和重复次数 | 每轮回答、工具轨迹和判分依据 |
| 复核与回归 | 纠正误判，记录失败原因，修复后再跑 | 人工复核记录、失败案例台账和版本对比 |

## 如何读报告

![演示项目只用规则运行后的待复核报告](docs/images/report.png)

如果一道题运行 3 次，通过了 2 次，它的单次通过率是 66.7%，满足 Pass@3（至少成功一次），未满足 Pass^3（三次都成功）。对于提交审批这类需要稳定执行的任务，尤其要看有没有偶发失败，以及是否触发一票否决项。

## 配置与边界

- **模型**　AI 拆解、出题、语义裁判和归因需要配置模型。默认读取 `AIHUBMIX_API_KEY`，也可在项目设置中更换兼容接口。详见[配置与接入](docs/guide.md)。
- **数据**　服务监听本机回环地址，项目默认存放在 `data/`。外部模型和被测 Agent 会收到相应输入，使用真实业务数据前请阅读[隐私说明](PRIVACY.md)。
- **部署**　适合单机使用。没有多租户隔离和公网登录保护。使用测试环境的 Agent，避免真实审批、发信或扣款。
- **开发**　运行 `npm test` 执行测试。参阅[架构与接口](docs/development.md)、[贡献指南](CONTRIBUTING.md)和[安全反馈](SECURITY.md)。

## 来源与许可

观微基于 [chusimin/zhiheng-agent-eval](https://github.com/chusimin/zhiheng-agent-eval/tree/eaeffec8b9027dd260c5cf1ddac98dfe31605e10) 开发，保留原作者版权声明，按 [MIT](LICENSE) 许可发布。此版本更新了品牌与界面、窄屏导航和调用量估算，并补充演示截图与开发文档。评测执行使用 [promptfoo](https://github.com/promptfoo/promptfoo)。
