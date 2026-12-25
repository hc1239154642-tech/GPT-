# GPT 客户端助手（GPT Client Assistant）0.4.4

<sup>Windows Codex Desktop 辅助工具 · 开发候选 / TEST-ONLY · PR #1 Draft</sup>

GPT 客户端助手为 Windows 上的 Codex Desktop 工作流提供本地工具条、状态观测、巡检/交接、长期上下文记忆和 Codex App Server 团队线程编排。产品重点不是堆叠状态数字，而是让每项状态都有来源，让每次执行都有身份、回执和可追溯记录。

> **当前版本不是正式稳定发行版。** GitHub Actions 的 Linux/Windows 自动化与打包回归已通过；真实 Windows 用户环境中的 Codex Desktop、Codex CLI 登录、第三方 API 中转认证和多角色真实模型执行仍须在目标机器验收。

## 产品边界

助手使用两条彼此独立的宿主通道：

| 通道 | 负责什么 | 不代表什么 |
|---|---|---|
| CDP 页面观察 | 受支持页面的可见状态、路由与控件观测；受门禁保护的 UI 操作 | 不读取会话正文；页面空闲不等于任务完成；不推断账号 Token 或后台 Agent |
| Codex App Server | 本机 Codex CLI 的账号/额度/线程状态、thread/turn 回执及独立线程团队执行 | 不等于 ChatGPT 网页会话；不自动认定当前桌面前台线程就是某个 App Server thread |

数据字段必须保留值、状态、来源和观察时间。不可读取就明确显示不可读取；本地统计、CDP 观测、App Server 账号数据和用户输入不得互相冒充。

## 主要能力

- **状态与证据**：区分账号累计 Token、额度窗口、线程用量、本机遥测和上下文指标；不以本地线程累计填充账号累计。
- **功能门禁**：总开关与单项开关控制实际运行时动作，而不只是隐藏入口。
- **工具条与面板**：概览、团队、任务、设置为主要区域；低频工具与本地偏好集中管理，浮动面板可独立定位。
- **团队执行**：通过 Codex App Server 为角色创建独立线程；规划/研究并行，实施后再复审/测试；保存 threadId、turnId、角色报告和批次检查点。
- **失败恢复安全**：断线或重启后先核验既有线程/轮次；状态不确定时标记未核验，不自动重复派发副作用操作。
- **上下文工程**：长期记忆来源/信任治理、BM25 与可选 OpenAI-compatible Embeddings 混合检索、上下文预算和 taskId 隔离。
- **本地 PUA 模块**：用户显式启用后才注入提示词；不伪装真实子代理、Hook 或后台循环。

## 仓库结构

```text
GPT-/
├── README.md                         # 仓库唯一总入口
├── docs/                             # 项目、开发、安装、验收与发布文档
├── .github/workflows/ci-0.4.4.yml    # Linux + Windows 自动回归与打包
├── gpt-client-assistant-plugin-0.4.4-batch2.zip
└── source/gpt-client-assistant-plugin-0.4.4/
    ├── README.md                     # 产品功能与使用说明
    ├── ARCHITECTURE.md               # 架构、数据源和执行边界
    ├── desktop/                      # Windows 代理、App Server、UI、安装器
    ├── tests/                        # 插件、运行时与模拟 App Server 测试
    ├── skills/                       # 随插件提供的助手 Skill
    ├── SOURCE-MANIFEST-BASELINE.sha256
    └── SOURCE-MANIFEST.sha256
```

原始 Batch 2 ZIP 保留不变。展开源码以归档提交 `5df2177cbdbcea3cb195ac33c8af64c585de6aa9` 为基线；基线清单与当前清单分开保存。

## 文档导航

- [仓库开发规则](AGENTS.md)：基线、Skill、集中批次、测试和交付门禁。

- [文档索引](docs/README.md)
- [当前 Git 基线与 CI 证据](docs/CURRENT-BASELINE.md)
- [产品架构与数据边界](source/gpt-client-assistant-plugin-0.4.4/ARCHITECTURE.md)
- [产品功能与使用说明](source/gpt-client-assistant-plugin-0.4.4/README.md)
- [开发工作流](docs/DEVELOPMENT-WORKFLOW.md)
- [安装指南](docs/INSTALL.md)
- [使用指南](docs/USAGE.md)
- [验收标准与证据分层](docs/ACCEPTANCE-AND-VERIFICATION.md)
- [版本变化](docs/CHANGELOG.md)
- [0.4.4 本轮发布说明](docs/RELEASE-NOTES-0.4.4-2026-12-25.md)
- [原始产品验证记录](source/gpt-client-assistant-plugin-0.4.4/PRODUCT-VERIFICATION-0.4.4.md)

## 安装与配置

Windows 测试包解压后，按 [安装指南](docs/INSTALL.md) 执行。安装器负责助手及其 Node 运行环境，不负责替用户安装或登录 Codex CLI。团队执行要求本机已安装并登录 Codex CLI，且 App Server 可由助手进程启动。

第三方 API 中转配置沿用用户提供的 Base URL 与 API Key；密钥只用于认证，不得写入报告、日志、截图或版本库。不要把 CDP 页面观测误当作中转站 API 兼容性证明。

## 开发与测试

在源码目录 `source/gpt-client-assistant-plugin-0.4.4`：

```bash
node --test tests/*.test.mjs desktop/*.test.mjs
```

Windows PowerShell 打包与安装回滚测试：

```powershell
.\desktop\packaging\test-packaging.ps1
```

CI 对当前提交分别执行 Linux 和 Windows 全量 Node 回归、源码 SHA-256 清单校验；Windows 额外执行打包/回滚测试并构建 ZIP。自动化测试通过不等于真实宿主验收通过。

## 当前状态

- 当前开发分支：`work/gca-0.4.4-source-extract`
- 当前集成 PR：[#1](https://github.com/hc1239154642-tech/GPT-/pull/1)，Draft / OPEN，目标为冻结的 Batch 2 基线分支。
- 当前 HEAD、Actions、安装包身份和未完成宿主验收见 [CURRENT-BASELINE.md](docs/CURRENT-BASELINE.md)。
- 未完成真实 Windows Codex Desktop / App Server / API 中转实机验收前，不标记 Stable，不将 PR 合并到默认分支。
