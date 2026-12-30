# GPT 客户端助手 0.4.4（开发中）

## 2026-12-25 数据读取链路与线程身份隔离整改

- Windows App Server 启动器发现新增 Codex Desktop 用户级版本缓存路径：`%LOCALAPPDATA%\\OpenAI\\Codex\\bin\\<version>\\codex.exe`；目录不可读或不存在时继续尝试其他已配置启动器。
- 本地 SQLite/Rollout 遥测按当前宿主会话 ID 或用户选择的会话 ID 精确读取；指定线程不存在时返回 `SELECTED_THREAD_NOT_FOUND`，不静默回退到另一个最近线程。
- 只有线程 ID 与 Rollout 身份一致时才将置信度标记为 `selected-thread-matched`。
- 账号级用量、线程级 Token、本机遥测严格分离；API-key-only 不可读取账号累计用量时不以线程数据填充。
- 自动化测试、Manifest、制品与目标机实测门禁以仓库根目录 `docs/CURRENT-BASELINE.md` 为准；真实 Windows Codex Desktop/App Server 连接仍需目标机安装后确认。

## 第一批已实现

- 新增 `desktop/context-engine.mjs`：记忆记录规范、来源/信任治理、保留期限、BM25 检索排序、可选向量分数融合、上下文压缩和任务隔离组装。
- 运行时新增独立 `contextMemories` 集合，和当前任务状态及任务历史分开持久化。
- 新增 MCP 工具：长期记忆保存、检索、归档、显式版本替代和按 taskId 组装上下文。
- 新增检索黄金集评估函数：Recall@K、Precision@K、MRR、NDCG@K。
- 记忆默认不信任；保存接口要求显式提供 trust 和 source；默认检索排除不可信、过期和已归档记录。
- 明显凭据/私钥写入拒绝；项目记忆要求绑定 projectId；MCP 写入不能自我标记为宿主 observed；容量满时拒绝写入而不静默淘汰旧记录。
- 版本号更新为 0.4.4。

- Codex 团队任务新增原子批次检查点 `batch-state.json`，记录 thread/turn 与阶段结果；进程重启后运行中状态标记为 `unverified`，不自动重派。

## 当前限制

没有内置 Embedding 模型/向量数据库；Token 预算是字符长度近似；尚未做真实模型质量评测、Windows 实机和第三方 Provider 协议验收。当前版本处于开发批次，不是最终发布包。

## 第四、第五批新增

- 新增 `desktop/embedding-provider.mjs`：真实调用 OpenAI-compatible Embeddings API，校验向量维度/索引/有限数值，按 100 条记忆分批覆盖最多 500 条记录，使用余弦相似度与 BM25 混合排序。
- Embedding API 配置只从 `GCA_EMBEDDING_BASE_URL`、`GCA_EMBEDDING_API_KEY`、`GCA_EMBEDDING_MODEL` 环境变量读取；API Key 不写入文件或响应。进程内向量缓存最多 2000 条，重启后会重新生成。
- MCP 搜索和上下文组装实际调用 Embeddings 服务；未配置或请求失败时明确回退 BM25，并返回 `retrieval.mode` 与 `vectorError`。
- 增加 MCP 端到端 Embeddings 请求测试、服务失败降级测试、多批次覆盖测试、prompt-injection 过滤测试和跨项目隔离测试。
- 新增 `CONTEXT-QUALITY-SECURITY-TOOL-EXECUTION-0.4.4.md`，记录质量评估、安全边界与工具执行闭环证据。
- 工具执行沿用既有持久化 pending/confirmed/unknown 状态与 attemptId 防重机制；不确定结果不自动重试，只有外部适配器证明“确定未提交”才允许显式重试。

## 第四、第五批回归

- `node --test tests/*.test.mjs desktop/*.test.mjs`：270 项，269 PASS、0 FAIL、1 Windows-only SKIP。
- 新增真实 Embeddings API 模拟服务的 MCP 端到端调用验证；这证明 API 适配和降级分支工作，不代表真实第三方 Provider 已通过兼容验收。
- Windows PowerShell 安装/打包测试、真实 Codex Desktop 与真实 Provider 测试仍未执行。


## 当前集中整改批次（2026-12-25）

- 功能总开关与 monitor/team/handoff/memory/PUA 单项开关连接实际运行时门禁；关闭功能不只是隐藏入口，配置入口仍可用于重新启用。
- “更多工具与本地偏好”打开真实面板；会话选择、巡检、交接、状态、模型/权限、记忆和 PUA 入口集中为响应式操作行；功能开关、复杂度、PUA 模块和参数收纳在折叠配置区。
- 累计团队记录默认折叠；浮动面板独立保存位置，标题栏可拖动，交互按钮不触发拖动；窗口变化时重新定位并限制在视口内。
- 状态栏指标可通过悬停/键盘聚焦查看来源、统计范围和观察时间；状态面板保留完整字段来源。账号累计 Token 只有真实 App Server 账号级数据可用时才展示，不以本地线程累计替代。
- Codex CLI 启动器支持环境变量覆盖、Windows 独立安装位置、CODEX_HOME 和 PATH 探测，并展示实际启动器来源。
- 新增 App Server 既有 thread/turn 只读核验和分页历史读取；“核验最近批次（不重派）”核对持久化身份及轮次状态，不自动重复派发。
- 对 App Server 主动提出的审批/权限请求采取拒绝或明确标记不支持，不自动授予权限。
- MCP 的长期记忆检索与上下文组装也执行 memory 功能门禁；总开关或记忆单项关闭时直接拒绝请求，不会绕过 UI 开关继续调用 Embeddings。
- App Server 团队线程与轮次测试夹具现在强制验证 `approvalPolicy=never`、`workspace-write`、明确 writableRoots 且 `networkAccess=false`，防止网络权限或写入范围回归。

### 当前 CI 证据

- 最终 CI HEAD：`3f4e7037d48177ef258380f16e12245bdb86472f`。
- Linux：296 项，295 PASS、0 FAIL、1 Windows-only SKIP。
- Windows：296 项，296 PASS、0 FAIL、0 SKIP。
- Windows 打包、安装回滚及完整性清单校验：PASS。
- 95 个归档条目；ZIP SHA-256 以最终 GitHub Actions 打包日志为准。
- CI artifact digest 以对应 GitHub Actions artifact 元数据为准。

### 仍需真实宿主验收

上述结果证明当前源码回归与 Windows CI 打包流程通过，不等于目标机器真实 Codex Desktop/App Server、第三方 API 中转认证、实际团队多线程执行已验收。真实 Windows 主机仍需验证 CLI 登录/认证继承、独立角色线程创建、turn/completed 回执、结果读取与断线后人工核验恢复。


---

## 2026-12-25 当前基线勘误与权威 CI 收据

本节取代本文件之前引用的旧 HEAD `3f4e7037d48177ef258380f16e12245bdb86472f` 和旧 296 项回归收据。当前 HEAD 为 `e51f5fc13af50127f30438c55d8f9469d404b46d`，对应 Actions Run #76（`51722847948`）：Linux 296 tests / 295 PASS / 0 FAIL / 1 SKIP；Windows 296 tests / 296 PASS / 0 FAIL / 0 SKIP；Windows 打包回滚和 ZIP 完整性校验 PASS。当前 ZIP 为 95 entries，SHA-256 `4E5B8DE6839473616042387DEE6D3D03D41DEEE6C584C82FECE351AFE4A5939B`。真实 Windows Codex Desktop、CLI 登录、第三方中转认证和五角色真实执行仍未验收；保持 Draft / TEST-ONLY。


---

## 2026-12-25 当前权威收据（覆盖此前旧 HEAD 与测试数字）

- 当前源码/仓库 HEAD：`3b4769c53c44f420af04df06e5e78af9d528772e`；产品源码基线仍为 `b32cf0666eb8c53a4bacf12f0e0dffd633916eec`，来源归档提交仍为 `5df2177cbdbcea3cb195ac33c8af64c585de6aa9`。
- Actions Run #87：Linux 299 tests / 298 PASS / 0 FAIL / 1 Windows 专项 SKIP；Windows 299 tests / 299 PASS / 0 FAIL / 0 SKIP。
- Manifest 两端 PASS；Windows PowerShell 10 脚本、BAT 5 入口、MCP stdio PATH 隔离、Node runtime rollback 和官方 Node.js v26.15.1 包校验 PASS。
- ZIP 95 entries；SHA-256：`17BFB9F55E6DA24C43EB8FA9CBC841F21CE3EA8137FEB8AE13D1C2E827649282`。
- Artifact：`17825671469`；digest：`sha256:51acd2a9ad73efcda5f237f1c355d370d482ca27334968feba282a7e5d108ffa`。
- 新增 API-key-only 账号用量限制识别和 threadId/turnId 双重核验；不确定线程身份不会标记完成或自动重派。
- 真实 Windows Codex Desktop、CLI 登录、第三方 Provider 协议、真实五角色执行与恢复仍未验收；继续保持 Draft / TEST-ONLY。


## 2026-12-25 最新修复与构建收据

- API Key-only App Server 认证现在有明确状态识别；账号累计 Token 不可读取时说明 `account/usage/read` 的限制，不以本地线程统计冒充账号用量。
- Run #87 / `51727114190`：Linux 299 tests（298 PASS、0 FAIL、1 SKIP）；Windows 299 tests（299 PASS、0 FAIL、0 SKIP）。
- Windows 安装回滚和打包检查 PASS；产品 ZIP 95 entries，SHA-256 `17BFB9F55E6DA24C43EB8FA9CBC841F21CE3EA8137FEB8AE13D1C2E827649282`。
- Artifact digest：`sha256:51acd2a9ad73efcda5f237f1c355d370d482ca27334968feba282a7e5d108ffa`。
- 真实 Windows Codex Desktop、真实第三方 API 中转认证继承、App Server 多角色执行和目标机回滚仍未验收；本版本保持 TEST-ONLY / Draft。


---

## 当前证据索引

本文件中的旧 HEAD、CI 次数、测试数字和 Artifact 摘要仅作为历史记录，不再作为当前验收结论。当前产品源码/包提交、Manifest、Linux/Windows 回归结果、ZIP SHA-256、GitHub Artifact digest 与未关闭的实机门禁，统一以仓库根目录 `docs/CURRENT-BASELINE.md` 为准。每次交付前必须按该文件所指向的最新 Actions Run 重新核对，不得沿用本文件中的历史制品链接。


## 2026-12-25 最新修复与构建收据

- API Key-only App Server 认证现在有明确状态识别；账号累计 Token 不可读取时说明 `account/usage/read` 的限制，不以本地线程统计冒充账号用量。
- Run #90 / `51727569445`：Linux 299 tests（298 PASS、0 FAIL、1 SKIP）；Windows 299 tests（299 PASS、0 FAIL、0 SKIP）。
- Windows 安装回滚和打包检查 PASS；产品 ZIP 95 entries，SHA-256 `4AEEC70C9D2A48A901DA99ECE3C165FF12658CEFF9677323A2C5AFAB62DC55F5`。
- Artifact digest：`sha256:70b219935a9ae142c77742494193e1d85d029aa152903b9ec86f5797190b6d21`。
- 真实 Windows Codex Desktop、真实第三方 API 中转认证继承、App Server 多角色执行和目标机回滚仍未验收；本版本保持 TEST-ONLY / Draft。


## 2026-12-25 最新修复与构建收据

- API Key-only App Server 认证现在有明确状态识别；账号累计 Token 不可读取时说明 `account/usage/read` 的限制，不以本地线程统计冒充账号用量。
- 面板拖动期间阻止心跳刷新重置坐标；操作层重挂载避免重复搬移。
- Run #97 / `51727992972`：Linux 300 tests（299 PASS、0 FAIL、1 SKIP）；Windows 300 tests（300 PASS、0 FAIL、0 SKIP）。
- Windows 安装回滚和打包检查 PASS；产品 ZIP 95 entries，SHA-256 `14FE63D3F299A056F33EF8BA9D2FD15F188AA475CC41AD0C574B714F6AE8D3DF`。
- Artifact digest：`sha256:a035e2c3191fc5b5cded36c33118954e7d682c7074a6004bebbfc29967f7e92b`。
- 真实 Windows Codex Desktop、真实第三方 API 中转认证继承、App Server 多角色执行和目标机回滚仍未验收；本版本保持 TEST-ONLY / Draft。

## 2026-12-25 单层分发包修复

- 修正 GitHub Actions 的交付方式：不再把产品 ZIP 作为 artifact 文件上传（这会造成下载后需要再解一层）。
- 新增 `desktop/packaging/build-distribution.ps1`：从当前提交源码构建分发目录，在 ZIP 根目录生成五个可直接使用的 BAT 启动入口和安装说明，程序资源与源码同处该目录树。
- 构建门禁检查根目录入口、关键资源、禁止嵌套 ZIP，并读取 ZIP 全部文件流以触发 CRC 校验，记录文件数、归档条目数和 SHA-256。
- Actions artifact 直接上传分发目录内容；下载的 artifact ZIP 即最终单层包，不再包含第二个产品 ZIP。


## 2026-12-30 0.4.1 continued-fix 选择性回灌：遥测轮次隔离

- 对照 `gpt-client-assistant-plugin-0.4.1-continued-fix.zip` 与当前 0.4.4 唯一基线后，只回灌仍然有效且未被新版更严格实现覆盖的遥测修复：Rollout 中新一轮开始后，忽略带有旧 `turn_id` 的迟到 `token_usage_record` 和 `event_msg`，避免旧轮次污染当前轮次 TPS/Token 统计。
- 新轮次开始时清除上一轮已完成 TPS，避免新轮次尚无有效输出时继续显示旧速度。
- 新增两项回归：旧轮次迟到用量/耗时记录被忽略；空的新轮次清除上一轮 TPS。保留 0.4.4 已有的精确 selectedThreadId、SQLite schema 兼容、Rollout 身份校验和缺失值语义。
- 0.4.1 中的旧 COM 激活、重复 BAT、旧团队派发入口和旧 UI 结构未回灌：它们分别被 0.4.4 更新实现取代或不符合当前产品结构/打包约束。
- 本地全量 Node 回归：344 项，343 PASS、0 FAIL、1 Windows-only SKIP；真实 Windows 宿主、MSIX 激活、CDP 与 App Server 连接仍需 CI/目标机分别验收。
