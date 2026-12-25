# GPT 客户端助手 0.4.4 第一批验证记录

## 基线

- 输入源码快照：`gpt-client-assistant-plugin-0.4.3`（无 `.git` 元数据，无法确认远程分支/HEAD）。
- 输入产品 ZIP SHA-256：`930d81553e3accb4c9ad378593a461b38c6bf9b6e4384d3d9f56bd698209f8f4`，与随包 `.sha256` 相符。
- 0.4.3 基线测试：227 项，226 PASS、0 FAIL、1 Windows-only SKIP。

## 本批新增范围

- 上下文工程模块：记忆记录、来源与信任、保留期限、检索排序、上下文压缩、任务隔离。
- 运行时记忆持久化与 MCP 接口。
- 版本更新到 0.4.4。

## 自动化测试（Linux 当前执行环境）

- `.mjs` 全量 `node --check`：通过。
- `plugin.json`、`mcp.json`、`desktop/actions.json` JSON 解析：通过。
- `node --test tests/*.test.mjs desktop/*.test.mjs`：259 项，258 PASS、0 FAIL、1 SKIP。
- 唯一跳过：Windows MCP batch launcher test（当前不是 Windows）。
- 新增上下文引擎/运行时/MCP 端到端测试覆盖：记忆来源与信任、凭据拒绝、过期/归档/项目范围过滤、任务隔离、CJK 预算估算、记忆持久化/去重/归档/容量上限/旧状态迁移、显式版本替代、并发写入，以及 MCP 工具调用。
- 检索黄金集：6 条合成文档、6 个标注查询；本地 BM25 回归在该小型合成集上的 Recall@3=1.0、Precision@3=0.333、MRR=1.0、NDCG@3=1.0。该数字只说明黄金测试用例命中，不代表生产检索质量。
- 团队 Harness 检查点：覆盖运行中任务中断标记为 `unverified`、threadId/turnId 保留、并行角色检查点无丢失、无自动重新派发。
- 0.4.3 源码目录与 0.4.3 产品 ZIP 解压内容逐文件比较：一致。

## 第二轮交叉审查修正

- 修正外部内容默认信任级别：未显式声明时归为 `untrusted`；MCP 调用不能伪造 `observed` 来源。
- 修正中英混合 Token 预算：CJK 字符单独计入估算，并在压缩时二分拟合预算，测试确认估算值不超限。
- 修正记忆容量行为：达到 500 条时拒绝新增，避免静默淘汰历史记忆。
- 新增真实 MCP `tools/call` 保存、检索、组装和版本替代测试。
- 新增团队批次原子检查点 `batch-state.json`；读取进程中断的运行中批次时改报 `unverified`，保留已有 threadId/turnId 并要求人工核验，不自动重派。并行检查点写入串行化。

## 未完成实机门禁

- Windows 安装/升级/卸载及 MCP batch launcher（当前环境无 PowerShell/Windows，未执行）。
- Codex Desktop 当前 Profile 与 App Server Provider/认证继承。
- 第三方 API 中转站 Responses、SSE、Tools、Structured Outputs、图像输入及错误语义。
- 真实模型 Tokenizer 下的预算准确性与压缩质量。
- 生产规模真实语料的检索质量评估；当前黄金集是合成小样本。
- Embedding Provider / 向量数据库集成与检索质量评测。

## 第四、第五批补充验证（当前）

- 新增 `desktop/embedding-provider.mjs`：OpenAI-compatible Embeddings 请求、超时、响应索引/向量维度/数值校验、余弦相似度。
- MCP `assistant.context.memory.search` 和 `assistant.context.build` 已连接 Embeddings Provider；成功返回 `hybrid-bm25-vector`，未配置或服务异常返回 `bm25-fallback` 与错误信息。
- 真实向量覆盖最多 500 条记忆，按每批 100 条记忆 + 查询发送；进程内缓存上限 2000 条。重启后缓存丢失并重新计算。
- API Key 只从环境变量读取；缓存隔离指纹对 Key 做 SHA-256，不保存原文。响应不返回密钥。
- 新增安全回归：外部 prompt-injection 不可信记忆默认排除；项目记忆不能跨项目进入上下文。
- 新增 MCP 端到端模拟 Embeddings 服务调用与 HTTP 503 降级测试。
- 工具执行闭环沿用已有状态机：续发/交接均先登记 pending 与 attemptId；超时或回执不确定进入 `submission-unverified` / `creation-unverified` / `delivery-unverified`，禁止自动重复副作用操作；显式重试要求适配器提供“确定未提交”证据。
- 最新全量回归：270 项，269 PASS、0 FAIL、1 Windows-only SKIP。
- 本批不声称真实第三方 Embeddings Provider、Windows PowerShell、Codex Desktop 或真实宿主副作用操作已验收。


## 当前集中整改批次验证（2026-12-25）

### 源码基线与交付

- 本轮不是对旧快照继续猜测修改：当前源码已从仓库提交 `5df2177cbdbcea3cb195ac33c8af64c585de6aa9` 中的 0.4.4 Batch 2 ZIP 展开到同仓库独立源码目录。
- 原始 ZIP 保留不变；`SOURCE-MANIFEST-BASELINE.sha256` 保留展开基线，`SOURCE-MANIFEST.sha256` 校验当前文件。
- 修改分支：`work/gca-0.4.4-source-extract`。PR #1 保持 Draft，未合并默认分支。

### 本轮功能修复与测试覆盖

- 功能总开关/单项开关：持久化、全局关闭、单项关闭、重新启用、实际运行时动作拒绝与巡检安全暂停。
- 状态栏：六项指标字段开关、重新注入后持久化、来源/范围/时间展示、账号累计 Token 不以本地线程值替代。
- 浮动 UI：更多工具面板打开/关闭/重开；累计记录默认折叠；面板独立位置持久化；标题栏拖动与按钮误触隔离；视口变化时边界重算。
- 团队：App Server 启动器发现、线程/轮次只读读取、历史分页、批次检查点核验、失败/中断状态保留、不自动重复派发。
- 安全：App Server 主动审批/权限请求不会被自动批准。
- MCP 长期记忆搜索与上下文组装也受 global/per-feature memory gate 保护；关闭时返回错误状态，不执行检索或 Embeddings 请求。

### 自动化证据

最终 CI HEAD：`12b27e7eb1208521dcbb8d2b0788ce49e24b1cad`（产品源码基线为 `0bd17d2130b9d7803a4628bb5ecfbe8196a0cfed`，后续更新仅涉及文档、清单与 CI 的 Git Blob 字节还原）。

| 检查 | 结果 |
|---|---|
| Linux 源码完整性清单 | PASS |
| Linux 全量 Node 回归 | 296 项：295 PASS、0 FAIL、1 Windows-only SKIP |
| Windows 源码完整性清单 | PASS |
| Windows 全量 Node 回归 | 296 项：296 PASS、0 FAIL、0 SKIP |
| Windows PowerShell / BAT 打包入口与安装回滚测试 | PASS |
| 更新包构建与归档校验 | PASS |

- 包含 95 个归档条目。
- ZIP SHA-256：`4D9CDA2A31AA106C50464C888B05F01E6A58DE72D78761BB44715A1810B63E05`。
- Actions artifact digest：`sha256:08aab968ef9000df1ae7a44a292bde5028d5d31f16028a05ebc8aa942c2ba68e`。

### 不能由 CI 代替的真实验收

- 用户实际 Windows 机器的 Codex Desktop 版本/Profile。
- 第三方 API 中转站 Base URL/API Key 对应的 Codex CLI 登录与认证继承。
- 本机 App Server 实际连接、账号额度字段可读性与数据新鲜度。
- 五角色真实独立线程的创建、turn/start、turn/completed、报告读取和失败隔离。
- 代理重启/断线后读取既有 thread/turn 并由用户决定是否重试。

因此本轮状态为 **源码和 CI 打包回归通过，真实宿主验收待目标机器执行**；不将模拟 App Server 测试写成真实桌面签收。
