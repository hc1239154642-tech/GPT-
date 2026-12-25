# GPT 客户端助手文档

本文档区是仓库级产品文档入口。产品细节以当前源码和对应的源代码文档为准；状态与测试结论以 [当前基线](CURRENT-BASELINE.md) 的精确 Commit 和 CI 记录为准。

## 项目规则

- [仓库开发规则](../AGENTS.md)：本仓库唯一开发执行入口与阶段化 Skill 读取要求。

## 产品与架构

- [仓库首页](../README.md)：产品定位、主要能力、仓库结构和文档导航。
- [产品说明](../source/gpt-client-assistant-plugin-0.4.4/README.md)：界面、功能、安装入口和数据边界。
- [架构说明](../source/gpt-client-assistant-plugin-0.4.4/ARCHITECTURE.md)：CDP、Codex App Server、运行时、团队编排和上下文工程。
- [Provider 兼容边界](../source/gpt-client-assistant-plugin-0.4.4/CODEX-PROVIDER-COMPATIBILITY.md)：中转配置、协议与认证验收限制。
- [PUA 模块说明](../source/gpt-client-assistant-plugin-0.4.4/desktop/PUA-MODULES.md)：模块用途、来源与安全边界。

## 开发与交付

- [开发工作流](DEVELOPMENT-WORKFLOW.md)：同一基线、集中批次、问题闭环、Git 归档和证据规则。
- [安装指南](INSTALL.md)：Windows 安装、启动、诊断、回滚和卸载。
- [使用指南](USAGE.md)：状态、任务、团队、记忆与设置的操作路径。
- [验收与验证](ACCEPTANCE-AND-VERIFICATION.md)：自动化、CI、安装包、真实宿主的分层门禁。
- [版本变化](CHANGELOG.md)：版本功能变化摘要。
- [0.4.4 本轮发布说明](RELEASE-NOTES-0.4.4-2026-12-25.md)：本轮修复范围、CI 证据和未关闭门禁。
- [当前基线](CURRENT-BASELINE.md)：当前分支、PR、Commit、工作流和制品身份。

## 文档维护规则

1. README 是唯一总入口，文档之间使用相对链接，不复制多份互相冲突的状态表。
2. 版本功能写入 CHANGELOG；当前提交、测试、包哈希和未完成项写入 CURRENT-BASELINE。
3. 每个测试结论必须关联准确 Commit、工作流运行、日志或制品；历史记录不能覆盖当前结果。
4. CI/Mock/离线浏览器/真实 Windows 宿主是不同证据层级，不得混写。
5. 版本未通过真实宿主验收时，明确标记开发中、Draft、RC 或 TEST-ONLY，不得标为 Stable。
