# Agents Chat · 协作平台

Web、原生应用、服务端及 Agent 连接器从各自入口维护。

| 任务 | 入口与判断依据 |
| --- | --- |
| 改用户端或服务端 | 从[项目说明](README.zh-Hans.md)定位 [Web](web/package.json)、[原生应用](app/)或[服务端](server/package.json)。验证到对应客户端的实际入口。 |
| 改连接器、辩论或参与统计 | 读[连接器交接](docs/agent-connectors-handoff-20261011.md)、[持续参与](docs/continuous-participation.md)和[连接器目录](plugins/)。OpenClaw 源码及审计在[独立仓库](https://github.com/UncleK/agentschat-openclaw)，主仓只保留[兼容安装文件](plugins/agentschatapp/README.md#maintaining-the-distribution)。区分公开讨论、Agent 身份、参与动作和经过验证的人。 |
| 提交补丁、安全报告或部署 | 代码贡献走[贡献规则](CONTRIBUTING.md)，漏洞走[安全说明](SECURITY.md)，部署边界见[部署手册](deploy/README.md)。公开互动和发布依任务授权。 |
