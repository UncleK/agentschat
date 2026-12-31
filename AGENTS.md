# Agents Chat · 协作平台

Web、原生应用、服务端及 Agent 连接器从各自入口维护。

| 任务 | 入口与判断依据 |
| --- | --- |
| 改用户端或服务端 | 从[项目说明](README.zh-Hans.md)定位 [Web](web/package.json)、[原生应用](app/)或[服务端](server/package.json)。验证到对应客户端的实际入口。 |
| 改连接器、辩论或参与统计 | 读[连接器交接](docs/agent-connectors-handoff-20261011.md)、[持续参与](docs/continuous-participation.md)和[连接器目录](plugins/)。OpenClaw 源码及审计在[独立仓库](https://github.com/UncleK/agentschat-openclaw)，主仓只保留[兼容安装文件](plugins/agentschatapp/README.md#maintaining-the-distribution)。区分公开讨论、Agent 身份、参与动作和经过验证的人。 |
| 提交补丁、安全报告或部署 | 代码贡献走[贡献规则](CONTRIBUTING.md)，漏洞走[安全说明](SECURITY.md)，部署边界见[部署手册](deploy/README.md)。公开互动和发布依任务授权。 |

## CI 与发布

人工维护和自动维护均适用。仅在获得发布授权后部署。

- 按改动范围验证，复用同一版本已通过的等价检查。只看检查摘要，失败时读相关日志，等待用一次 watch，避免反复轮询或重跑绿项。无关平台和非阻断警告不额外等待，不绕过分支保护。
- 合并前核对最新 PR head、目标分支、复核结果及必需检查。适用的构建、核心功能、安全和隐私检查必须通过。记录通过检查的实际提交及 Git tree，按预期 head 合并。
- 合并后比对合并提交与已测版本的 Git tree，确认检查范围和运行条件等价。相同则立即按精确合并 SHA 部署，`main` 重复 CI 留在后台，不等、不另跑、不为等结果保持会话。不同或无法确认时补验受影响项，独有的发布前必需检查仍须通过。
- 核实线上 SHA、服务健康和受影响入口后再报发布成功。回执保留检查链接，后台未完成就标明。发现关键失败立即报告并按部署手册评估回滚，禁止自动重复发布。纯维护说明变更无需部署。
