# GPT 客户端助手 0.4.4 第一批验证记录

## 2026-12-25 数据读取链路专项验证

- Windows CLI 发现支持 Codex Desktop 用户级版本缓存目录；目录不可读时继续其他候选路径。
- 本地遥测接收当前宿主/用户选择的线程身份，SQLite 通过参数化 `id = ?` 精确查找；不匹配时不回退其他最近线程。
- 精确命中且 Rollout session identity 一致时，遥测置信度为 `selected-thread-matched`；不匹配时返回 `SELECTED_THREAD_NOT_FOUND`。
- App Server 账号级使用量和本机线程级 Token 不互相代替。
- Run #199：Linux 327 项（326 PASS、1 Windows-only SKIP）；Windows Node 24 与 Node 26.15.1 各 327 PASS；Windows 安装/回滚与单层分发构建 PASS。
- Artifact ID `17845267347`，351,170 bytes，SHA-256 `1f8b5b9edd024c186b5c3add21544811c0b719980e406f7052b2cb28f4a41342`；104 entries、CRC PASS、嵌套 ZIP=0、96 项 Manifest 全部匹配。
- 目标机 Codex Desktop runtime cache 是否存在、可执行或已登录仍待 HOST_VERIFIED；安装后需核对 health.json 的 `appServerConnected` 与实际数据来源。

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
- App Server 团队执行测试夹具拒绝未设置 `approvalPolicy=never`、`sandbox=workspace-write`、非空 writableRoots 或 `networkAccess=false` 的角色线程/轮次请求。

### 自动化证据

最终 CI HEAD：`3f4e7037d48177ef258380f16e12245bdb86472f`。

| 检查 | 结果 |
|---|---|
| Linux 源码完整性清单 | PASS |
| Linux 全量 Node 回归 | 296 项：295 PASS、0 FAIL、1 Windows-only SKIP |
| Windows 源码完整性清单 | PASS |
| Windows 全量 Node 回归 | 296 项：296 PASS、0 FAIL、0 SKIP |
| Windows PowerShell / BAT 打包入口与安装回滚测试 | PASS |
| 更新包构建与归档校验 | PASS |

- 包含 95 个归档条目。
- ZIP SHA-256 以最终 GitHub Actions 打包日志为准。
- Actions artifact digest 以对应 GitHub Actions artifact 元数据为准。

### 不能由 CI 代替的真实验收

- 用户实际 Windows 机器的 Codex Desktop 版本/Profile。
- 第三方 API 中转站 Base URL/API Key 对应的 Codex CLI 登录与认证继承。
- 本机 App Server 实际连接、账号额度字段可读性与数据新鲜度。
- 五角色真实独立线程的创建、turn/start、turn/completed、报告读取和失败隔离。
- 代理重启/断线后读取既有 thread/turn 并由用户决定是否重试。

因此本轮状态为 **源码和 CI 打包回归通过，真实宿主验收待目标机器执行**；不将模拟 App Server 测试写成真实桌面签收。


---

## 当前集中整改批次权威更新（2026-12-25，覆盖本文件此前的旧 HEAD/测试数字）

### 精确基线

- 来源归档提交：`5df2177cbdbcea3cb195ac33c8af64c585de6aa9`。
- 原始 Batch 2 ZIP 保留；展开源码位于 `source/gpt-client-assistant-plugin-0.4.4/`。
- 开发分支：`work/gca-0.4.4-source-extract`。
- 本次核验 HEAD：`e51f5fc13af50127f30438c55d8f9469d404b46d`。
- PR #1：OPEN / Draft，base 为 `baseline/gca-0.4.4-batch2`，未合并 main。

### 当前 CI（以该 HEAD 对应工作流为准）

- Run #76：`51722847948`，push 触发，Linux 和 Windows 两个 Job 均 SUCCESS。
- Linux：源码 Manifest PASS；296 tests，295 PASS、0 FAIL、1 Windows 专项 SKIP。
- Windows：源码 Manifest PASS；296 tests，296 PASS、0 FAIL、0 SKIP。
- Windows PowerShell 打包/安装回滚测试 PASS；ZIP 构建和 95 个归档条目读取校验 PASS。
- ZIP SHA-256：`4E5B8DE6839473616042387DEE6D3D03D41DEEE6C584C82FECE351AFE4A5939B`。
- Artifact digest：`sha256:ec31558cf146dcd3739a9d1a893c15a065df143d7f9cc78b754cd2e6dc39e60b`。

此前记录中的 259/270/296 等测试数字属于不同提交；不得把它们混为同一轮结果。后续有新提交时，以新 HEAD 对应的 Actions 为准。

### 本轮未关闭事项

CI 的 App Server 测试使用模拟服务，不等于真实 Codex Desktop、真实 CLI 登录或真实 API 中转站验收。目标机 CDP、Provider 认证继承、App Server 真实线程/轮次、真实五角色执行、代理重启后的人工核验恢复仍为 NOT_RUN/待实机验证。当前保持 TEST-ONLY / Draft。


---

## 2026-12-25 当前权威验证更新（覆盖此前旧 HEAD/测试数字）

### 同一基线

- Batch 2 来源提交：`5df2177cbdbcea3cb195ac33c8af64c585de6aa9`。
- 产品源码基线：`b32cf0666eb8c53a4bacf12f0e0dffd633916eec`。
- 开发分支：`work/gca-0.4.4-source-extract`；当前 HEAD：`3b4769c53c44f420af04df06e5e78af9d528772e`。
- PR #1 OPEN / Draft；默认分支 main 未修改；原始 Batch 2 ZIP 未修改。

### 当前 CI 与制品

- Run #87：Linux 299 tests，298 PASS / 0 FAIL / 1 Windows 专项 SKIP。
- Windows 299 tests，299 PASS / 0 FAIL / 0 SKIP。
- Manifest 两端 PASS；Windows PowerShell / BAT / MCP launcher / runtime rollback PASS。
- ZIP 95 entries；SHA-256 `17BFB9F55E6DA24C43EB8FA9CBC841F21CE3EA8137FEB8AE13D1C2E827649282`。
- Artifact ID `17825671469`；digest `sha256:51acd2a9ad73efcda5f237f1c355d370d482ca27334968feba282a7e5d108ffa`。

### 新增数据真实性与恢复身份检查

- `account/read` 返回 `account.type = "apiKey"` 时，运行时识别为 API Key 认证；API-key-only 不支持 `account/usage/read` 的限制会在账号累计 Token 字段解释。
- 不用 Rollout 线程累计替代账号累计 Token；其他线程级指标继续显示原始来源、范围和观察时间。
- 团队检查点核验必须同时匹配请求的 threadId 和 turnId；thread 身份不一致时即使 turnId 相同也标记 `unverified`。
- 核验是只读操作，不自动恢复、重派或重复提交角色。

### 未关闭实机门禁

自动化 App Server 使用测试夹具。目标机真实 Codex Desktop/Profile、CLI 认证继承、第三方 Provider 协议、App Server 连接、五角色线程执行、结果读取与代理重启恢复仍待用户 Windows 环境验证。当前状态仍是源码/CI/Windows 打包自动化通过，真实宿主验收 NOT_RUN，产品保持 TEST-ONLY / Draft。


## 2026-12-25 最新 CI 与 API Key 用量说明

本节覆盖此前引用的旧 HEAD/旧 Run 收据。当前产品源码与仓库文档位于同一开发分支 `3b4769c53c44f420af04df06e5e78af9d528772e`。

- Run #87 / `51727114190`：Linux 299 tests（298 PASS、0 FAIL、1 Windows 专项 SKIP）；Windows 299 tests（299 PASS、0 FAIL、0 SKIP）。
- 两平台 SOURCE-MANIFEST 校验 PASS；Windows PowerShell/BAT/Node.js runtime 安装回滚和 ZIP 构建 PASS。
- 产品 ZIP：95 entries；SHA-256 `17BFB9F55E6DA24C43EB8FA9CBC841F21CE3EA8137FEB8AE13D1C2E827649282`；Artifact digest `sha256:51acd2a9ad73efcda5f237f1c355d370d482ca27334968feba282a7e5d108ffa`。
- App Server `account.type=apiKey` 被识别为 API Key-only 认证；账号累计 Token 不填充本地线程累计值，明确说明 `account/usage/read` 在 API Key-only 登录下不可用。

真实 Codex Desktop、真实中转站认证继承、真实账号用量、五角色独立线程和目标机安装回滚仍待实机验证。当前保持 TEST-ONLY / Draft。


---

## 当前证据索引

本文件中的旧 HEAD、CI 次数、测试数字和 Artifact 摘要仅作为历史记录，不再作为当前验收结论。当前产品源码/包提交、Manifest、Linux/Windows 回归结果、ZIP SHA-256、GitHub Artifact digest 与未关闭的实机门禁，统一以仓库根目录 `docs/CURRENT-BASELINE.md` 为准。每次交付前必须按该文件所指向的最新 Actions Run 重新核对，不得沿用本文件中的历史制品链接。


## 2026-12-25 最新 CI 与 API Key 用量说明

本节覆盖此前引用的旧 HEAD/旧 Run 收据。当前产品源码与仓库文档位于同一开发分支 `8743249c7855df40e34dc5f1fb55d8cc8c986a52`。

- Run #90 / `51727569445`：Linux 299 tests（298 PASS、0 FAIL、1 Windows 专项 SKIP）；Windows 299 tests（299 PASS、0 FAIL、0 SKIP）。
- 两平台 SOURCE-MANIFEST 校验 PASS；Windows PowerShell/BAT/Node.js runtime 安装回滚和 ZIP 构建 PASS。
- 产品 ZIP：95 entries；SHA-256 `4AEEC70C9D2A48A901DA99ECE3C165FF12658CEFF9677323A2C5AFAB62DC55F5`；Artifact digest `sha256:70b219935a9ae142c77742494193e1d85d029aa152903b9ec86f5797190b6d21`。
- App Server `account.type=apiKey` 被识别为 API Key-only 认证；账号累计 Token 不填充本地线程累计值，明确说明 `account/usage/read` 在 API Key-only 登录下不可用。

真实 Codex Desktop、真实中转站认证继承、真实账号用量、五角色独立线程和目标机安装回滚仍待实机验证。当前保持 TEST-ONLY / Draft。


## 2026-12-25 最新 CI 与 API Key 用量说明

本节覆盖此前引用的旧 HEAD/旧 Run 收据。当前产品源码与仓库文档位于同一开发分支 `47a58583b82c21844cb1644c6a3583a881ccd0bc`。

- Run #97 / `51727992972`：Linux 300 tests（299 PASS、0 FAIL、1 Windows 专项 SKIP）；Windows 300 tests（300 PASS、0 FAIL、0 SKIP）。
- 两平台 SOURCE-MANIFEST 校验 PASS；Windows PowerShell/BAT/Node.js runtime 安装回滚和 ZIP 构建 PASS。
- 产品 ZIP：95 entries；SHA-256 `14FE63D3F299A056F33EF8BA9D2FD15F188AA475CC41AD0C574B714F6AE8D3DF`；Artifact digest `sha256:a035e2c3191fc5b5cded36c33118954e7d682c7074a6004bebbfc29967f7e92b`。
- App Server `account.type=apiKey` 被识别为 API Key-only 认证；账号累计 Token 不填充本地线程累计值，明确说明 `account/usage/read` 在 API Key-only 登录下不可用。
- 面板拖动期间的宿主心跳刷新不再重置用户坐标；操作层重挂载有幂等保护。

真实 Codex Desktop、真实中转站认证继承、真实账号用量、五角色独立线程和目标机安装回滚仍待实机验证。当前保持 TEST-ONLY / Draft。


## 2026-12-30 0.4.1 continued-fix 选择性回灌专项

### 审核结论

- 0.4.1 交付包 SHA-256：`63742f388ced4a678c93b1915c4db3c37ea6d8ba31987956b52a0d9b53d5e327`；69 个归档文件，CRC PASS。
- 0.4.1 的团队派发适配器在 0.4.4 中已被更严格的来源会话核验、唯一持久派发标记、取消信号与并发防护覆盖；旧版本不得覆盖新版。
- 0.4.1 的启动器/COM 激活实现较旧，不能替换 0.4.4 当前 MSIX 激活与诊断；五个用户 BAT 位于 `desktop/packaging`，不符合当前源码去重规则。
- 0.4.1 的静态布局参考不替代 0.4.4 当前 injector 的真实运行时布局；未以旧 HTML 覆盖新版。

### 实际回灌

- 恢复 Rollout 轮次隔离：新轮次开始后拒绝旧 `turn_id` 的迟到用量和事件记录。
- 新轮次开始时清除上一轮完成 TPS，避免空轮次沿用旧速度。
- 增加两项针对性回归测试；保留 0.4.4 当前精确线程选择、Rollout identity match、SQLite schema 兼容与缺失值处理。
- 本地 Linux 全量回归：344 项，343 PASS、0 FAIL、1 Windows-only SKIP。此结果不是 Windows 打包或目标机实测证据；最终以合并提交对应 GitHub Actions 结果为准。
