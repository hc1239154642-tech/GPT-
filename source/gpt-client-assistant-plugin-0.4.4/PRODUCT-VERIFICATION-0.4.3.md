# GPT 客户端助手 0.4.3 验证报告

## 本轮范围

- PUA 模块化升级：核心执行、深度调试、证据闭环、换方法重试、完成核验、P7、P9、P10、有界迭代。
- 工具条导航收敛为概览、团队、任务、设置；低频控制放入折叠区。
- 主题系统：跟随系统、浅色、深色；公共表面、文本、控件、边框和主按钮使用统一主题变量。
- Codex Provider 诊断：只读取用户级 Codex config 中的非密钥字段；Base URL 查询参数/凭据部分脱敏；仅检查 env_key 环境变量是否存在，不读取密钥值。
- 旧运行状态迁移：缺少 PUA module 字段时自动补入 core 默认值。
- 更新 MCP Server 与 App Server clientInfo 版本为 0.4.3。

## 自动化证据

执行命令：

```bash
find . -name '*.mjs' -print0 | xargs -0 -n1 node --check
node --test desktop/*.test.mjs tests/*.test.mjs
```

结果：

- `.mjs` 语法检查：全部通过。
- Node 测试：227 项总计，226 PASS、0 FAIL、1 SKIP。
- 唯一跳过项：Windows MCP batch launcher test，因当前验证宿主为 Linux，测试要求 Windows。
- 覆盖新增 PUA prompt 构建、序列化后浏览器函数自包含、模块白名单、运行时持久化/旧状态迁移、主题模式、四入口导航、Provider TOML 解析/敏感信息脱敏/环境变量可见性、Provider 诊断 UI 展示。

## 上游研究与合规说明

- PUA 参考研究：[tanweai/pua](https://github.com/tanweai/pua)。借鉴模块化 Agent Skill、Codex Skill、调试、证据闭环及角色分层设计；未复制上游源码、长篇提示词或话术。核对时 GitHub 仓库 API `license` 字段为 null，且根目录未找到 `LICENSE` 文件，因此不声称其内容可按 MIT 再分发。
- Codex Provider 配置参考官方基础配置文档及 OpenAI Codex 源码中的 `ModelProviderInfo` / `WireApi` 定义。

## 明确未完成的实机门禁

以下均未在当前 Linux 环境完成，不得视为 PASS：

1. Windows 安装/升级/卸载、快捷方式、MCP batch launcher、Codex Desktop 实际 UI 视觉验收。
2. 用户实际第三方 API 中转站的 Responses 请求、SSE 流式、断流恢复、Tools/function calling、Structured Outputs、图像输入和错误语义测试。
3. Codex Desktop 当前 Profile 与本产品启动的 `codex app-server` 是否使用同一 Provider/认证上下文的实机确认。助手启动 App Server 时继承自身 `process.env`，没有传递 `--profile`；非默认 Profile 需要用户确认。
4. API Key 在目标机的实际存储/注入来源。产品只检查 `env_key` 对应变量是否在助手进程中可见，不读取任何密钥值，也不把“环境变量未发现”误判为所有认证均失效。
5. `usage_url` 实际请求与额度返回。界面只显示是否配置，不伪造用量数据。
6. 真实多角色团队任务在用户中转站下的模型/Provider 继承与完成回执。

## 结论

0.4.3 源码与自动化回归达到当前可验证范围；Windows 宿主和第三方中转站真实协议兼容性仍待目标环境验收。不得将本报告描述为完整实机验收或“中转站已完全兼容”。
