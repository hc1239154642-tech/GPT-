# 当前开发基线与证据

> 本文件记录 2026-12-25 数据读取链路优化后的最新检查点。新会话仍须重新核对 Git HEAD、PR、Manifest 与 Actions。产品源码以冻结 Batch 2 展开基线为唯一来源，原始 ZIP 保持不变。

## 仓库与同一源码基线

| 项目 | 当前值 |
|---|---|
| 仓库 | `hc1239154642-tech/GPT-` |
| 默认分支 | `main`（未修改） |
| Batch 2 来源提交 | `5df2177cbdbcea3cb195ac33c8af64c585de6aa9` |
| 产品源码原始基线 | `b32cf0666eb8c53a4bacf12f0e0dffd633916eec` |
| 最新产品源码/测试提交 | `8799b9607d1403c0093b300c7ab4c59c87031b8e` |
| 开发分支 | `work/gca-0.4.4-source-extract` |
| PR | [#1](https://github.com/hc1239154642-tech/GPT-/pull/1) |
| PR base | `baseline/gca-0.4.4-batch2` |
| PR 状态 | OPEN / Draft，未合并 |

产品源码位于 `source/gpt-client-assistant-plugin-0.4.4/`。根目录文档后续更新不改变产品源码子树；原始 Batch 2 ZIP、基线 Manifest 和历史失败证据均保留。

## 最新完整自动化证据

- Workflow：GPT Client Assistant 0.4.4 regression
- Run：[#236 / 51965307757](https://github.com/hc1239154642-tech/GPT-/actions/runs/51965307757)
- checkout HEAD：`9841f3a9869579aab5413915e26820d49bf9b327`
- Linux 与 Windows 两个 Job 均 SUCCESS；两个 Job 均实际分配 Runner 并执行全部必需步骤。

| 检查 | 结果 |
|---|---|
| Linux 源码 Manifest | PASS |
| Linux Node 全量回归（Node 24） | 338 项：337 PASS、0 FAIL、1 Windows 专项 SKIP |
| Windows 源码 Manifest | PASS |
| Windows Node 全量回归（Node 24） | 338 PASS、0 FAIL、0 SKIP |
| Windows Node 全量回归（Node 26.15.1） | 338 PASS、0 FAIL、0 SKIP |
| Windows PowerShell / BAT / MCP launcher / runtime rollback | PASS |
| Windows 单层分发构建与 Artifact 上传 | PASS |

## 当前 TEST-ONLY 制品

- Artifact：`gpt-client-assistant-plugin-0.4.4-fixed-single-layer`
- [下载最新 0.4.4 单层 TEST-ONLY 包](https://github.com/hc1239154642-tech/GPT-/actions/runs/51965307757/artifacts/17918538882)
- Artifact ID：`17918538882`
- Artifact ZIP 大小：363,165 bytes
- Artifact ZIP SHA-256 / GitHub digest：`df971c6da63206b9e06336a6fba43fe5babd0826372705c35eb5e65d4ef13d86`
- 下载后实际读取核验：107 个 ZIP entries；根目录 23 项；CRC 全部通过；嵌套 ZIP=0。
- 产品包内 `SOURCE-MANIFEST.sha256` 有 99 个条目，逐项回读校验无缺失、无哈希差异；菜单 UI 版本为 `0.4.4-feature-center-5`。
- Artifact 创建时间：2026-12-25 11:06 UTC；预计过期：2027-01-08 11:06 UTC。

该 Artifact ZIP 本身就是可直接使用的单层分发结构：安装入口和资源直接位于 ZIP 根目录，无需再解开内层产品 ZIP。

## 2026-12-25 菜单栏与常用工具条信息架构调整（自动化通过，实机待验）

- 用户确认：功能按键可勾选显示在菜单栏；常用工具单独成条；各功能仍保留独立面板。
- 源码实现：`desktop/injector.mjs` 新增独立 `visibleFeatures` 本地偏好，复用既有 `gca-toolbar-appearance-v1` 持久化；“编辑菜单”复选项由唯一 `FEATURE_REGISTRY` 生成，隐藏入口不删除配置、历史或功能开关；重新注入后恢复显示选择。
- 菜单栏：工作台、团队、任务、记忆、PUA 五项功能入口可独立显示/隐藏，设置入口固定保留；每个入口仍映射到自己的视图。
- 常用工具条：保留会话选择、巡检、交接、状态、模型/权限；记忆和 PUA 面板导航从常用操作区移到菜单栏。
- 高级功能偏好默认收起；菜单可见性、总开关、单项执行开关、团队本地协作偏好、PUA 本地执行偏好分别保存，不互相代替。
- UI 版本升级为 `0.4.4-feature-center-5`，旧版工具栏会在新注入时替换。
- 回归新增：菜单项显示/隐藏/恢复、菜单偏好跨重新注入持久化、常用工具区不重复显示记忆/PUA、菜单可见性不改写功能执行开关。
- Run #181（`51775062671`）完整通过：Linux 320 项（319 PASS、1 Windows 专项 SKIP）；Windows Node 24 和 Node 26.15.1 全量回归步骤均 PASS；Linux/Windows Manifest、Windows 安装/回滚和单层分发构建均 PASS。
- 首轮 Run #174 暴露旧 UI 版本测试断言未同步；Run #179/#180 暴露 Manifest 哈希与 Runner 实际字节不一致。已按 Runner 实际哈希修正 Manifest，Run #181 完整通过。失败证据保留，未用历史 PASS 覆盖。
- 当前产品源码/测试/Manifest 检查点：`cafd87ed8e4c2c024da500b8c4520328d53cc6cc`。PR #1 仍 OPEN / Draft，未合并，main 未修改。
- **仍待真实宿主验收**：用户安装本次 TEST-ONLY 包后，实际点击“编辑菜单”，逐项隐藏/恢复五个入口，关闭并重新打开 Codex Desktop，确认菜单选择持久化；再核对功能执行开关仍独立生效。此前已确认 renderer 注入成功、工具栏可见可点击，但不代表本次菜单定制已 HOST_VERIFIED。

## 本轮面板稳定性修复

- UI 版本升级为 `0.4.4-context-ui-2`，安装新版时替换旧面板实例。
- 删除 `focusout` 无条件触发的延迟重绘；焦点移动不再触发面板重建。
- 后台状态变化不再替换当前打开的面板 DOM；展开行、输入状态和滚动位置不会被心跳刷新打断。
- 剩余时间、轮次和步骤在现有 DOM 节点中更新；其他快照数据变化显示刷新提示，由用户显式刷新或切换视图时更新。
- 同一面板入口再次点击改为刷新，不再把内容区折叠为空。
- 更多工具与状态视图共享一个浮动窗口锚点；切换内容、Composer 位置变化和后台心跳不再让窗口跳位。
- 新任务启动回执确认与面板渲染解耦，避免稳定面板策略阻断草稿清理。
- 新增回归覆盖：展开状态与节点身份、滚动位置、实时计数更新、显式刷新、同视图重复点击、工具视图后台更新、内容切换位置稳定及旧 UI 版本替换。

## 本轮 renderer 注入故障修复

- 用户目标机日志显示：Windows MSIX 激活成功、CDP 已连接，失败发生在 renderer 工具栏注入阶段：`ReferenceError: FEATURE_REGISTRY is not defined`（line 2548, column 30）。
- 根因：`installToolbar.toString()` 序列化函数后通过 CDP 在 renderer 全局作用域执行；ES Module 的导入绑定不会随函数源码序列化。函数体仍直接引用模块导入的 `FEATURE_REGISTRY` 与 `isFeatureIdEnabled`，导致 renderer 中出现未定义标识符。
- 修复：由 Node 端把 `FEATURE_REGISTRY` 显式序列化为第四个参数；注入函数内部通过该数据完成功能项渲染和启用判断，不再引用 renderer 中不存在的模块绑定。
- 新增回归：实际序列化注入函数，并在隔离 DOM/renderer 作用域执行，验证安装不再因模块作用域丢失而抛异常。
- Run #151 的 Linux 全量 Node、Windows Node 全量、Windows Node.js 26.15.1 全量、Windows 打包/安装回滚和单层分发构建均 PASS。
- 用户随后提供修复后的真实 Windows MSIX health.json：`lastInjectionStatus=installed`、`lastErrorCode=null`、`lastTickErrorPhase=null`、`lastTickErrorSummary=null`，CDP 已连接；用户确认工具栏可见且按钮可点击。该证据关闭 renderer 注入与工具栏基础显示/点击门禁（HOST_VERIFIED）。
- 同一日志中 `appServerConnected=false`，原因是 Codex CLI 未安装/未配置；这是独立 App Server 能力限制，不阻断 CDP 工具栏。
- 本次新增的功能开关/本地偏好与菜单入口联动尚未在目标机实测，仍需安装本次最新 TEST-ONLY 包后验证。

## 本轮宿主观测与 CLI 降级修复

- `createHostSnapshot()` 对 null/非对象观测数据、null/畸形控件和非字符串字段进行归一化；不再因 `controls` 中的 null 项读取 `.text` 而中断主循环。
- 新增空观测、畸形控件、非字符串字段的最小反例测试。
- Codex CLI 未安装/未配置时返回 `CLI_NOT_FOUND`，不再启动裸 `codex` 产生 `spawn codex ENOENT`；CDP 工具栏和本地功能不依赖 App Server。
- `health.json` 新增 `lastTickErrorPhase` 与脱敏 `lastTickErrorSummary`；可保留 renderer 注入、命令队列等被隔离故障的阶段信息。
- renderer 注入与只读页面观测分成 `renderer-toolbar-inject` / `renderer-read-only-observation` 两个阶段，便于定位 `app://-` 是注入失败还是观测失败。
- 团队独立线程不可用时显示 CLI 缺失/配置提示，不再笼统提示已安装并登录。

## 统一功能注册表与菜单联动

- `desktop/feature-gates.mjs` 是当前可执行功能的唯一注册表；稳定 ID、类别、实际效果、入口和命令契约由同一处定义。
- 五项功能开关与运行时命令门禁复用注册表；菜单操作入口按“总开关 × 单项开关”同步 `disabled`、`aria-disabled`、状态数据属性和关闭提示。
- 总开关关闭时，单项偏好仍可编辑；重新打开总开关后，按各单项保存值恢复对应菜单入口，避免总开关锁死单项配置。
- 团队本地协作偏好关闭时，团队菜单仍可进入设置以便重新启用，但团队执行派发按钮被门禁；菜单显示本地关闭状态。PUA 本地执行开关与 PUA 功能门禁保持分离，菜单同步显示本地开启/关闭状态。
- 已新增 DOM 回归覆盖：逐项关闭、总开关关闭、重新启用、团队本地协作偏好关闭/恢复、PUA 本地偏好状态和菜单按钮状态。
- 关闭功能不删除历史数据，重新开启不自动重派不确定任务；未形成执行闭环的向量数据库、语义重排序、自动调度和后台 Agent 规划项不伪装成可用开关。

## 既有功能范围

- 001–006：功能总开关与单项门禁、状态栏字段持久化及数据来源、更多工具面板、响应式操作入口、累计记录折叠、浮动面板拖动与边界约束。
- Codex App Server：CLI 启动器发现、既有 thread/turn 只读读取、历史分页、持久化批次核验；核验不自动重派。
- 账号用量：识别 `account/read` 的 `apiKey` 认证类型；API-key-only 不支持 `account/usage/read` 时明确显示不可读取原因，不以本机线程统计替代。
- 恢复身份：批次核验同时校验 threadId 和 turnId；thread/read 身份不匹配时标记 `unverified`，不核销为完成。

## 仍未关闭的真实宿主门禁

GitHub CI 使用自动化测试和模拟 App Server，不能代替目标机器验收。以下仍为 NOT_RUN / 待实机验证：

1. 新版菜单联动在目标机的真实点击验收：逐项关闭/开启巡检、团队、交接、记忆、PUA，关闭/开启总开关，切换团队本地协作与 PUA 本地执行偏好，确认菜单状态立即同步且可恢复。renderer 注入与工具栏基础显示/点击已由用户 health.json 和现场确认验证。
2. 第三方 API 中转站 Base URL/API Key 的 CLI 认证继承，以及真实 Responses、SSE、Tools、Structured Outputs 兼容性。
3. 目标机 Codex CLI 安装路径、登录状态、App Server 启动、重连与账号数据读取。
4. 真实账号额度、累计 Token、线程通知及字段来源/新鲜度；API-key-only 模式下账号累计 Token 按接口限制显示不可读取。
5. 五角色真实独立线程创建、turn 执行、完成回执、结果文件读取和权限沙箱。
6. 代理中断/重启后读取既有 thread/turn，由用户决定后续操作；不得自动重复派发不确定任务。
7. 目标机安装、升级、回滚、恢复官方客户端和真实 UI 验收。

**结论：Run #168 对应 HEAD `92cdadfa24e56c2bea3f213751cf09a063490cda` 的 Linux/Windows Manifest、Linux 319 项、Windows Node 24/26 各 319 项全量回归、Windows 安装回滚及 104 项单层分发构建均通过。renderer 注入与工具栏基础交互已由用户真实 Windows MSIX 日志确认；本轮菜单联动仍待目标机安装最新包后验收。PR 保持 OPEN / Draft，版本保持 TEST-ONLY，不标记 Stable。**

## 2026-12-25 数据读取链路优化（最新完整自动化证据）

- 当前产品源码/测试/Manifest 检查点：c5bfeda74bfbffc47a05e451e69e92646b10da8d；PR #1 仍 OPEN / Draft，未合并，main 未修改。
- **Codex App Server 启动器发现**：除显式 GCA_CODEX_COMMAND / CODEX_CLI_PATH、Windows 独立安装、CODEX_HOME 和 PATH 外，新增检查 Windows Codex Desktop 的版本化用户运行时缓存：%LOCALAPPDATA%/OpenAI/Codex/bin/<version>/codex.exe。按版本目录排序发现可执行文件；缓存目录不可读时继续其他发现路径，不中断 CDP 工具栏。
- **当前会话与 App Server 线程关联**：手动读取宿主状态时，先从当前 CDP 页面读取并保存 session/thread 身份，再请求 App Server；线程列表与当前页面身份精确匹配，不再先用过期快照查询。
- **本机 SQLite / Rollout**：线程候选扫描由最近 12 条扩展为有界 200 条；查询按实际 Schema 动态选择列，兼容缺少 archived、rollout_path、tokens_used 等字段的版本；数据库首次不可读后按 30 秒退避重试。缺失 Token 不再伪装为 0。
- **跨会话隔离**：有当前选定 Thread ID 时，SQLite 查询只选该线程；精确线程不存在时返回 SELECTED_THREAD_NOT_FOUND，不回退到其他最近线程；Rollout 内部 Thread ID 必须与数据库线程身份一致。精确匹配时置信度为 selected-thread-matched，不再标记成“最近线程未确认”。
- **状态面板解析**：上下文用量读取不再强制要求同一块状态面板必须同时存在额度行；上下文剩余比例、已用/总 Token 可独立保留，缺失的额度状态仍单独为 null。
- **不可读取原因**：模型/权限与巡检视图显示 App Server 连接错误码、本机数据库/Rollout 诊断；区分 CLI 缺失、App Server 超时/断连、数据库不可读、Schema 不兼容、无线程、Rollout 路径缺失、文件身份不匹配。账号级累计 Token 不会用本地线程 Token 代替。
- **完整自动化 Run #202**：https://github.com/hc1239154642-tech/GPT-/actions/runs/51778777593，checkout HEAD 99a90b6b7b37506ee818c7d660f31b7262607d9a。Linux 与 Windows Jobs 均 SUCCESS。
  - Linux Node 24：327 项，326 PASS、0 FAIL、1 Windows 专项 SKIP。
  - Windows Node 24：327 PASS、0 FAIL、0 SKIP。
  - Windows Node 26.15.1：327 PASS、0 FAIL、0 SKIP。
  - Linux/Windows SOURCE-MANIFEST、Windows 安装/回滚、BAT/PowerShell 启动器、单层分发构建与 Artifact 上传全部 PASS。
- **最新 TEST-ONLY Artifact**：Artifact ID 17845008749，352,579 bytes；Artifact SHA-256 / GitHub digest：d0da5e33560608de6d8d4650145bfbe1e84b3006858add2899738c020fc7da4e。
- 分发 ZIP SHA-256：340ED51C70B0040010F87D3504EC25088D67892CD773336A1CB60B7DBF09615F；104 entries、根目录 23 项、CRC 全通过、嵌套 ZIP=0；96 项 SOURCE-MANIFEST 逐项匹配无差异。根目录直接包含安装入口与资源，无内层产品 ZIP。
- 已实际下载 Artifact 并读取核验：文件大小 351,170 bytes；SHA-256 与 GitHub digest 一致；ZIP CRC 全通过；Manifest 96 项全部匹配。
- 下载：https://github.com/hc1239154642-tech/GPT-/actions/runs/51778036364/artifacts/17845267347

### 仍待目标机实测（不得以 CI 代替）

用户此前真实 Windows MSIX 日志确认 renderer 注入与 CDP 工具栏可用，但当时 appServerConnected=false 且 CLI 未配置。此次新增 Desktop 版本化运行时发现后，必须在用户机器安装本次 TEST-ONLY 包并重新核验：
1. health.json 中 appServerConnected、appServerCommandSource、appServerError；若 Desktop runtime cache 存在，应发现 desktop-runtime-cache 并尝试连接。没有找到时需保留具体失败原因，不能宣称已连接。
2. “模型/权限”面板中的 App Server 连接与连接诊断；“状态”面板中的本机遥测诊断。
3. 打开当前 Codex Desktop 会话后，确认前台 Thread ID 与 App Server selected thread 一致；本机指标置信度应为 selected-thread-matched，不能串到其他会话。
4. 对照真实模型、推理档位、权限、上下文占用、线程 Token、账号额度；API-key-only 认证下账号级累计用量仍按接口能力显示不可读取。
5. 关闭/重启 Codex Desktop 后再次读取，确认 App Server 连接重建、当前 Thread ID 重新关联、Rollout 追加数据能刷新。

**当前结论：数据读取链路源码与自动化回归已通过；真实目标机 App Server 连接、当前线程关联和真实字段一致性仍为 NOT_RUN，版本继续 TEST-ONLY，不标记 Stable。**

- 产品元数据与发布说明已同步本批次的 Desktop runtime 发现、精确线程遥测与真实宿主门禁；最新 Manifest 对应当前产品包。Run #202 [51778777593](https://github.com/hc1239154642-tech/GPT-/actions/runs/51778777593) 再次确认 Linux/Windows 全量回归与单层包通过。

---

## 2026-12-25 数据读取批次最终源码与制品收据（Run #205）

### 精确源码身份

- 产品源码/Manifest/健康诊断提交：`081e6ef32a316149c6cd5bb88148bcf25f6540e5`。
- PR #1：OPEN / Draft；base `baseline/gca-0.4.4-batch2`；未合并；main 未修改；原始 Batch 2 ZIP 未修改。
- 产品源码目录：`source/gpt-client-assistant-plugin-0.4.4/`；本轮无版本号升级，仍为 0.4.4 TEST-ONLY。

### 本批数据读取改动

- **Codex Desktop CLI 发现**：在现有 GCA/Codex 环境变量覆盖、Windows 独立安装、CODEX_HOME、PATH 之后，增加 Windows 用户级版本缓存目录发现：`%LOCALAPPDATA%\\OpenAI\\Codex\\bin\\<version>\\codex.exe`。目录不可读或不存在时继续其他候选，不中断 CDP 工具栏。
- **Health 诊断补齐**：health.json 现在包含 `appServerCommandSource` 和 `appServerLastError`，并纳入健康文件摘要；同时保留 `appServerConnected`、版本、最近事件时间和 App Server 失败原因。这样可以区分 CLI 未找到、发现了 Desktop runtime 但启动失败、App Server 已连接等情况。
- **线程身份隔离**：本机 SQLite 遥测接收当前宿主 session ID / 用户选择的 session ID，使用参数化精确线程查询；目标线程不存在时返回 `SELECTED_THREAD_NOT_FOUND`，不再静默回退到其他最近线程。
- **来源置信度**：SQLite Thread ID 与 Rollout session identity 精确一致时标记 `selected-thread-matched`；不匹配时不显示其他线程数据。账号累计用量与线程 Token 继续分离，API-key-only 不用线程累计冒充账号级数据。
- 既有数据读取路径还包括 App Server 多接口部分成功、当前页面身份与线程关联、SQLite/Rollout 有界候选扫描、Schema 可选列兼容、数据库重试、上下文用量与额度字段独立解析，以及不可读取原因诊断；这些不能被误写成目标机实测。

### Run #205 完整 CI

- Actions Run #205：`51778990649`，checkout commit 与上列源码提交一致；Linux、Windows Jobs 均 SUCCESS。
- Linux Node 24：327 项，326 PASS、0 FAIL、1 Windows-only SKIP。
- Windows Node 24：327 PASS、0 FAIL、0 SKIP。
- Windows Node 26.15.1：327 PASS、0 FAIL、0 SKIP。
- Linux/Windows SOURCE-MANIFEST 校验、Windows 安装/回滚、BAT/PowerShell 入口、单层分发构建与 Artifact 上传均 PASS。
- 中间失败保留：Run #201（`51778667765`）、#203（`51778926975`）、#204（`51778962601`）因同批文档/健康诊断修改后的 Manifest 哈希未正确同步而失败；已按 GitHub 实际文件字节重新计算并修正。不得使用这些失败 Run 的制品。Run #205 在同一最终提交上重新通过两平台 Manifest 与全量测试。

### 最终 TEST-ONLY 制品

- Artifact ID：`17845802702`。
- GitHub Artifact digest / ZIP SHA-256：`345c15ec0db3f92c93480c35e85aa1a13b3e0f0b2dfab62329319f155b07213f`。
- 大小：352,608 bytes；104 ZIP entries；根目录直接文件 23 项；CRC 全通过；嵌套 ZIP = 0；SOURCE-MANIFEST 96 项全部匹配。
- 已从本轮 Artifact 实际下载并回读核验，SHA 与 GitHub digest 一致；包内已包含 `appServerCommandSource` / `appServerLastError` 健康诊断字段。
- 下载：[Run #205 Artifact](https://github.com/hc1239154642-tech/GPT-/actions/runs/51778990649/artifacts/17845802702)。

### Skill / Data Flywheel 记录

- 已核对仓库 `AGENTS.md` 与 Software Development Audit Skill V1.13.0（Skill commit `6e19e6c8ab509c61ac0c74fb94e4224d05c79642`）。
- 反模式复盘：`ANTI-START-01/07/15` 按当前 HEAD、正式入口和最新 Skill 执行；`ANTI-START-11/13/17` 本轮曾命中（先写源码后补做预检、同批源码/测试/Manifest 分散提交），作为流程缺陷保留，不标记 PASS。后续相关修改优先集中到一个 Git Tree/Commit，先完成预检，再触发完整 CI。
- 失败处理遵循 `ANTI-FAIL-19`：逐项核对实际 Runner、steps 与可读日志；Manifest 失败归因为构建清单，不误判成产品测试失败，修复后用新提交重新完整运行。
- 交付按 `ANTI-DELIVERY-01/05/18/19` 分层：精确提交构建、实际下载回读、Manifest/CRC/SHA/单层 ZIP 已验证；真实目标机仍 NOT_RUN。
- Data Flywheel 检索命中 `FLY-SKILL-001`（同批相关修改原子提交）与 `FLY-JS-001`（正式入口接线）候选记录；按本项目证据复核适用性，未提升为通用 PASS；`NEW_ANTI_PATTERN=NONE`。
- 本会话没有可调用的真实子代理启动能力，未将普通工具调用或独立检查冒充子代理并行。

### 仍待用户 Windows 主机验收

此前实机日志仍是 `appServerConnected=false`、`Codex CLI 未安装或未配置`。本轮只证明 Windows Desktop runtime 目录发现与数据关联逻辑的自动化契约通过，不证明用户机器存在可执行且已登录的 Desktop runtime。

安装本包并启动 Codex Desktop 后，下一份 health.json 应重点核对：

1. `appServerCommandSource`：预期能发现时为 `desktop-runtime-cache`；未发现时为 `CLI_NOT_FOUND`。
2. `appServerConnected`、`appServerLastError`、`appServerError`：区分未发现、启动失败、协议错误和成功连接。
3. 当前页面 session/thread ID 与 App Server selected thread 一致；本机遥测只有身份匹配时才显示 `selected-thread-matched`。
4. 逐项对照模型/推理档位、权限、上下文占用、线程 Token、账号额度；API-key-only 账号级累计用量仍应按接口能力显示不可读取。
5. 重启 Codex Desktop 后验证 App Server 重连和当前线程重新关联。

**结论：源码、Manifest、Linux/Windows Node 24/26 全量回归、Windows 安装回滚和最终单层测试包均通过；目标机 App Server 连接与真实数据一致性尚未验收。继续保持 PR OPEN / Draft、TEST-ONLY，不标记 Stable。**

---

## 当前 PR HEAD 精确复验与最终可下载制品（Run #207）

- Run #207：`51779253184`，checkout PR HEAD `65d9879230c170caaf3daf08d1a91da75bcf866b`；该 HEAD 的产品源码子树仍为 `081e6ef32a316149c6cd5bb88148bcf25f6540e5`，其余为基线/证据文档同步。
- Linux 与 Windows Jobs 均 SUCCESS；Linux Node 24 为 327 项（326 PASS、0 FAIL、1 Windows-only SKIP）；Windows Node 24 与 Node 26.15.1 各 327 PASS、0 FAIL、0 SKIP；两平台 Manifest、Windows 安装/回滚、单层分发构建与 Artifact 上传均 PASS。
- 当前 PR HEAD Artifact ID：`17846332996`；352,608 bytes；Artifact SHA-256 / GitHub digest：`acc2d7468eb4f3fd2c3781cde0f404b6caf2d5b8018762ed6148251edd11bf83`。
- 已实际下载该 Artifact 并回读：104 ZIP entries、根目录直接文件 23 项、CRC 全通过、嵌套 ZIP=0、SOURCE-MANIFEST 96 项全部匹配；包内确认包含 `desktop-runtime-cache`、`SELECTED_THREAD_NOT_FOUND`、`appServerCommandSource` 与 `appServerLastError`。
- [下载当前 PR HEAD 单层 TEST-ONLY 包](https://github.com/hc1239154642-tech/GPT-/actions/runs/51779253184/artifacts/17846332996)。

本节之后若仅更新根目录动态基线/证据文档，不改变产品源码子树；真实 Windows Codex Desktop/App Server 连接与数据一致性仍必须由目标机安装后确认，不得用 Run #207 代替。

## 2026-12-25 多 Provider 历史配置与模型发现

- 新增 `desktop/codex-provider-manager.mjs`：合并读取 Codex `config.toml` 中多个 Provider 与本机 `gca-provider-profiles.json` 历史记录（最多 50 条）。
- 模型/权限面板可新增 Provider 配置、保存当前配置到历史、选择历史配置切换；切换通过原子更新 Codex `config.toml` 的 `model_provider`、模型及对应 Provider section，保留其他 Provider 配置。
- 历史只保存 Provider ID/名称/Base URL/环境变量名称/Responses 协议/默认模型/可选 usage URL；不保存 API Key、静态 Header、URL 查询参数。切换后 Codex Desktop 可能需重启以重新加载配置和环境变量。
- 新增只读 `GET /models` 探测，区分缺少密钥、鉴权拒绝、端点不支持、限流、超时、网络错误和无模型返回；模型列出不代表已验证可调用。`usage_url` 目前只记录元数据，不声称已实现通用 Usage/Billing 接口。
- Run #229（`51797656037`）对应当前产品 HEAD：Linux 332 项（331 PASS、0 FAIL、1 Windows-only SKIP）；Windows Node 24 与 Node 26.15.1 各 332 PASS、0 FAIL、0 SKIP；Windows 安装/回滚、单层 ZIP 构建及 Artifact 上传均 PASS。
- TEST-ONLY Artifact `17853546027`：359,855 bytes，SHA-256 `99fcfe22fb97832ff916568beb07c223eb474cb3bab7192dbd579d1d04d50fa8`；106 ZIP entries、23 个根目录文件、CRC PASS、嵌套 ZIP=0、98 项 Manifest 全匹配。
- 真实用户 Windows 环境的 Provider 切换、API Key 环境变量继承、实际 `/models` 返回和 Responses/SSE/Tools 兼容性仍 NOT_RUN；不得把 CI Mock 当作真实中转站验收。

---

## 2026-12-26 Windows MSIX 激活失败与修复（本轮）

### 用户实机失败证据

- Node.js：v26.13.1（`C:\Program Files\nodejs\node.exe`）。
- MSIX：`OpenAI.Codex_26.1218.5643.0_x64__2p2nqsd0c76g0`；AUMID：`OpenAI.Codex_2p2nqsd0c76g0!App`。
- 用户已核实包内入口 `...\app\ChatGPT.exe` 存在；失败发生在 `IApplicationActivationManager.ActivateApplication`，HRESULT `0x80070002`；尚未进入 CDP 轮询或 renderer 注入。
- 用户日志确认启动器没有尝试修改/绕过 WindowsApps 权限；此安全约束继续保留。

### 静态根因定位与修复方向

- 旧实现通过 `Type.GetTypeFromCLSID` + `Activator.CreateInstance` 创建 COM 激活管理器，未显式指定 COM 激活上下文；微软当前 MSIX 文档建议短生命周期启动器使用 `CLSCTX_LOCAL_SERVER` 创建 ApplicationActivationManager（[Microsoft Learn](https://learn.microsoft.com/windows/apps/desktop/modernize/package-identity-overview)）。
- 将 MSIX 应用发现、Manifest Application Id、COM 激活与 Shell fallback 统一到 `desktop/packaging/common.ps1`，避免工具条启动与恢复官方客户端使用两套 COM 声明。
- 新 COM 实现显式调用 `CoCreateInstance(..., CLSCTX_LOCAL_SERVER, ...)`；激活失败时输出 HRESULT、包身份、Manifest executable、Start Apps 精确 AUMID 和近期 AppModel-Runtime/TWinUI 事件。
- COM 失败且未发现现存 ChatGPT 进程时，才允许通过 Windows Shell `shell:AppsFolder\<AUMID>` 请求官方 MSIX 启动；不传递命令行参数、不直接启动 WindowsApps EXE、不改 ACL。该回退不能保证 CDP 参数传递；没有 CDP 就明确退出，不注入。
- 本轮测试与 CI 通过后，才更新准确 Commit/Run/Artifact；真实目标机使用当前 MSIX 版本重测仍为 NOT_RUN，不能以 CI 替代。

## 2026-12-26 Windows MSIX 激活故障整改收据（Run #234）

- 真实用户故障：Node.js v26.13.1；MSIX `OpenAI.Codex_26.1218.5643.0_x64__2p2nqsd0c76g0`；AUMID `OpenAI.Codex_2p2nqsd0c76g0!App`；Manifest executable 已由用户核实存在；旧 COM 激活在 `ActivateApplication` 返回 `0x80070002`，失败发生在 CDP 之前。
- 旧启动器与恢复脚本各自重复声明 COM 激活器，且使用 `Type.GetTypeFromCLSID` + `Activator.CreateInstance`，没有显式指定激活上下文。
- 修复：将 MSIX 包/Manifest 应用身份发现、COM 激活和 Shell fallback 统一到 `desktop/packaging/common.ps1`；通过 `CoCreateInstance(..., CLSCTX_LOCAL_SERVER, ...)` 创建 ApplicationActivationManager；应用身份来自 PackageFamilyName + Manifest Application Id，选择不唯一时拒绝猜测；Manifest executable 路径从实际属性解析。
- COM 失败时输出 HRESULT、PackageFullName、InstallLocation、Manifest executable 存在性、Get-StartApps 精确 AUMID 及最近 AppModel-Runtime/TWinUI 事件。只有确认 ChatGPT 进程不存在时才允许 Explorer `shell:AppsFolder\\<AUMID>` 安全回退；Shell fallback 不传 CDP 参数，CDP 未就绪时不注入。没有直接启动 WindowsApps EXE、没有提权或改 ACL。
- 将 COM Interop 定义抽为可单独初始化函数；Windows packaging CI 实际执行 `Add-Type` 编译验证，不触发真实 MSIX 启动。日志包含 `MSIX activation COM interop compile: PASS`。
- 新增 6 项 MSIX 启动/身份/回退回归测试；当前产品源码提交 `8799b9607d1403c0093b300c7ab4c59c87031b8e`。
- Run #234 `51964772963`：Linux 338 项（337 PASS、0 FAIL、1 Windows-only SKIP）；Windows Node 24 与 Node 26.15.1 各 338 PASS、0 FAIL、0 SKIP；Windows Manifest、PowerShell 语法、COM Interop 编译、安装/回滚、单层分发构建与 Artifact 上传均 PASS。
- Artifact `17917913955`：363,165 bytes，SHA-256 `cdbba0c0c4801c46996177ead9062206be1bc38993f9dc6e5d37d7aba530e197`；已下载核验 107 entries、23 个根目录文件、CRC PASS、嵌套 ZIP=0、99 项 Manifest 全匹配。
- 过程失败保留：Run #232/#233 因源码 Manifest 哈希不匹配失败；按 Runner 实际 SHA-256 修正后，Run #234 在当前检查点完整通过。未用失败 Run 制品。
- Skill：Software Development Audit Skill V1.13.0，main commit `8a6c02710ae949cced791cace92f835462da2d42`；本轮执行 ANTI-FAIL-01/03/06/07/09/19 与交付前身份核对。
- 真实 Windows Codex Desktop 当前 MSIX 上的 COM 激活、CDP 9222 建立、工具条注入仍 HOST NOT_RUN；CI 只证明 COM Interop 可编译、脚本契约和安装包，不证明目标机激活已修复。继续保留 TEST-ONLY。

### 当前 PR HEAD 精确复验（Run #235）

- 当前 PR HEAD：`1e9ecf84e13199dba6012d1e10b8c1b6883dc9ec`；产品源码/Manifest 检查点仍为 `8799b9607d1403c0093b300c7ab4c59c87031b8e`，本次只同步根目录基线收据。
- Run #235 `51965066473` 在该 PR HEAD 上重新执行：Linux 338 项（337 PASS、0 FAIL、1 Windows-only SKIP）；Windows Node 24 与 Node 26.15.1 各 338 PASS、0 FAIL、0 SKIP；COM Interop 编译、安装/回滚和单层分发构建均 PASS。
- 当前 PR HEAD Artifact ID `17918364279`：363,165 bytes，SHA-256 `e25ce614a5a75624765004c371b3fcfe1960ea98fb125a427db7131995bfa707`；已下载核验 107 entries、23 根目录文件、CRC PASS、嵌套 ZIP=0、99 项 Manifest 全匹配。
- Runner 内部产品分发 ZIP SHA-256：`EB229CD3D01E42B36BDF827E5E4BFEE5039B685AB1122FDE0BEE6BDA3721845A`；与 GitHub Artifact 下载 ZIP digest 分开记录，不混用。
- 当前 PR HEAD 的 Windows 实机 COM 激活仍 HOST NOT_RUN；CI 编译和脚本回归不代表用户目标 MSIX 已经启动成功。

### 当前 PR HEAD 再次精确复验（Run #236）

- 当前 PR HEAD：`9841f3a9869579aab5413915e26820d49bf9b327`；产品源码/Manifest 检查点仍为 `8799b9607d1403c0093b300c7ab4c59c87031b8e`。
- Run #236 `51965307757`：Linux 338 项（337 PASS、0 FAIL、1 Windows-only SKIP）；Windows Node 24 与 Node 26.15.1 各 338 PASS、0 FAIL、0 SKIP；Windows Manifest、PowerShell、COM Interop 编译、安装/回滚、单层分发构建均 PASS。
- Artifact ID `17918538882`：363,165 bytes，SHA-256 `df971c6da63206b9e06336a6fba43fe5babd0826372705c35eb5e65d4ef13d86`；已下载核验 107 entries、23 根目录文件、CRC PASS、嵌套 ZIP=0、99 项 Manifest 全匹配。
- Runner 产品分发 ZIP SHA-256：`0FBD32CA239A36B4EAFC62066897330C18CD9CC56DA924CD6B3447CD49966666`；与下载 Artifact digest 是不同层级的 ZIP 身份。
- 当前目标机 COM 激活和 CDP 实机结果仍 HOST NOT_RUN。


## 2026-12-26 MSIX 原生错误码诊断与分发 BAT 去重收据（Run #241）

- 用户实机新增证据：`IApplicationActivationManager` 外层报告 `0x80131501`，但 AppModel-Runtime Event 207/4 报告底层 `0x80070002`；Event 4 描述为“准备应用凭据时找不到指定文件”。Manifest 中 `app\ChatGPT.exe` 存在、AUMID 与 `Get-StartApps` 一致。当前不能将外层 .NET `SystemException` HRESULT 当成 COM 原生失败码，也不能仅凭 Event 4 断定缺失的是 EXE。
- **激活诊断修正：** COM Interop 不再用 `Marshal.ThrowExceptionForHR` 抛出并丢失调用阶段的原始结果；改为返回 `CoCreateInstance`、`ActivateApplication` 两个原生 HRESULT、阶段及 PID，再由 PowerShell 明确判断。异常链单独输出，不再以外层包装码覆盖原生码。
- **MSIX 现场证据扩展：** 诊断输出 PackageStatus、Manifest 中 Logo/Image 资源文件存在性、PackageDependency 最低版本与当前用户注册状态；按包 FullName/FamilyName/Name 过滤 AppModel-Runtime、TWinUI、AppXDeploymentServer、AppxPackaging 事件。没有修改 WindowsApps ACL、没有直接执行包内 EXE，也没有绕过 Windows 激活接口。
- **分发 BAT 去重：** 根目录五个用户入口 BAT 是唯一用户入口；打包时移除 `desktop/packaging` 中的五个同名副本，保留内部 `mcp-server.bat`。分发版 `SOURCE-MANIFEST.sha256` 同步剔除已不随包分发的五个源目录 BAT 记录，并在生成 ZIP 前逐条核验剩余 Manifest 文件存在性和 SHA-256。
- **失败与修正留痕：** Run #238（`51967241580`）Windows 打包测试发现测试自身双引号字符串插值错误；Run #239（`51967465147`）发现中间版打包脚本语法错误（`Unexpected token '@echo'`）。两次失败均保留，未使用其制品；完整重写打包脚本并增加 staged Manifest 回读校验后，Run #240 通过。随后补入 AppXDeploymentServer/AppxPackaging 事件来源，最终以 Run #241 验证。
- **当前 PR HEAD：** `a0a8277b2630994fc54e7ab16e635984d91da0ba`；分支 `work/gca-0.4.4-source-extract`；PR #1 仍 OPEN / Draft，Base `baseline/gca-0.4.4-batch2`；未合并 main，原始 Batch 2 ZIP 未修改。
- **Run #241：** [51967953976](https://github.com/hc1239154642-tech/GPT-/actions/runs/51967953976) 在上述精确 HEAD 执行成功。Linux Node 24：342 项（341 PASS、0 FAIL、1 Windows-only SKIP）；Windows Node 24：342 PASS、0 FAIL、0 SKIP；Windows Node 26.15.1：342 PASS、0 FAIL、0 SKIP。Windows PowerShell 语法、MSIX COM Interop 编译及原生 HRESULT 契约、安装/回滚、分发 Manifest 逐文件哈希、单层 ZIP 构建和 Artifact 上传均 PASS。
- **Run #241 Artifact：** ID `17920220563`；365,343 bytes；GitHub Artifact SHA-256 `e049c0618ad35bacf141ddc302fb33f306d1f6ddab39589c8fce6e5d218971f7`；[下载入口](https://github.com/hc1239154642-tech/GPT-/actions/runs/51967953976/artifacts/17920220563)。已下载回读核验：103 ZIP entries、23 个根目录直接文件、CRC PASS、嵌套 ZIP=0、分发 Manifest 95 项全部存在且 SHA-256 匹配；五个用户入口 BAT 均在根目录，`desktop/packaging` 下五个同名副本均不存在。Runner 内部产品 ZIP SHA-256 为 `E8324829D34975F033EFEC68D783CA8F17EA57119AD6C353D75A5742644287F6`，与 GitHub Artifact ZIP digest 分开记录。
- **真实宿主门禁仍 NOT_RUN：** CI 证明 COM 声明可编译、原生 HRESULT 保留契约通过及测试包结构正确，不证明用户的 MSIX `OpenAI.Codex_26.1218.5643.0` 已能成功创建进程。Microsoft 文档说明 `0x80070002` 属于 `ERROR_FILE_NOT_FOUND`，Manifest 引用的资源缺失是应检查的可能原因，并建议查看 AppXDeployment 日志；这不是对本机根因的确认：[MSIX deployment troubleshooting](https://learn.microsoft.com/windows/msix/desktop/managing-your-msix-deployment-troubleshooting)、[Windows app package troubleshooting](https://learn.microsoft.com/windows/win32/appxpkg/troubleshooting)。
- **下一步真实验证：** 用户安装本次 TEST-ONLY 包后运行 `启动助手.bat`，提供完整新日志，重点核对 `CoCreateInstance` / `ActivateApplication` 原生 HRESULT、Manifest resource 缺失项、dependency 注册/版本，以及匹配该 Package 的 AppModel-Runtime / AppXDeploymentServer / AppxPackaging 事件；再确认 ChatGPT 进程、127.0.0.1:9222 与工具条注入。若仍为 `0x80070002`，依据具体缺失资源或部署事件继续定位，不重复安装同一旧包，不把 Shell fallback 请求当成启动成功。
- **Skill / 数据飞轮：** Software Development Audit Skill V1.13.0，main commit `8a6c02710ae949cced791cace92f835462da2d42`；本批复用 ANTI-START-01/02/04/11/15、ANTI-FAIL-01/03/06/09/12/13/19、ANTI-DELIVERY-01/02/03；NEW_ANTI_PATTERN=NONE。实际 CI 失败首错、最小修复和精确 Run 身份已记录于本收据。


## 2026-12-26 源码层 BAT 去重与最终构建验收（Run #246）

- 用户指出解压目录根目录与 `desktop/packaging` 同时存在五个同名 BAT。上一轮仅在生成分发目录时移除副本，源码树仍保留五个副本；本轮纠正为**从生产源码树直接删除** `一键安装.bat`、`启动助手.bat`、`配置与诊断.bat`、`恢复官方客户端.bat`、`卸载.bat`。源码树 `desktop/packaging` 现在只保留内部 MCP 启动器 `mcp-server.bat`。
- 根目录五个 BAT 继续由 `build-distribution.ps1` 生成，映射到对应 PowerShell 安装/启动/诊断/恢复/卸载脚本。源 Manifest 删除五条 BAT 记录并刷新受改动测试文件哈希。
- Windows 包装测试现在接收已经生成的 `-DistributionRoot`，逐个核验五个根目录 BAT 的 `%~dp0` 相对路径、PowerShell 调用目标和 ASCII 编码，并断言源码 `desktop/packaging` 不再存在这五个副本。CI 顺序调整为先构建分发目录，再执行 Windows 安装/回滚测试。Node 布局测试也检查源码副本不存在。
- **最终 PR HEAD：** `1d88ed5c0d50be9b07a17c07e81fe14e16503cc0`；PR #1 OPEN / Draft，Base `baseline/gca-0.4.4-batch2`；未合并 main，原始 Batch 2 ZIP 未修改。
- **Run #246：** [51970497785](https://github.com/hc1239154642-tech/GPT-/actions/runs/51970497785)，精确 HEAD `1d88ed5c0d50be9b07a17c07e81fe14e16503cc0`，全部 jobs SUCCESS。Linux Node 24：342 项（341 PASS、0 FAIL、1 Windows-only SKIP）；Windows Node 24：342 PASS、0 FAIL、0 SKIP；Windows Node 26.15.1：342 PASS、0 FAIL、0 SKIP。Windows 构建单层分发、Manifest 95 项校验、PowerShell 11 个脚本语法、COM Interop 编译/native HRESULT contract、安装回滚、5 个根目录 BAT 路径与编码检查、MCP PATH 隔离及便携 Node SHA 核验全部 PASS。
- **Run #246 Artifact：** ID `17920399419`，365,671 bytes，GitHub Artifact SHA-256 `27f09d9eb7fa9e5af2fc8350455791ecd32285699688221a9f57f653ae569075`；[下载](https://github.com/hc1239154642-tech/GPT-/actions/runs/51970497785/artifacts/17920399419)。下载回读：103 entries、CRC PASS、嵌套 ZIP=0、六个 BAT 恰为五个根目录用户入口 + `desktop/packaging/mcp-server.bat`，没有五个重复副本；Manifest 95 项全部存在且 SHA-256 匹配。Runner 内部产品 ZIP SHA-256 `A7D937D06B3622779D6D2218C3245CFA17C59A794AA6BA4013C4CC06F8F81DA7`，与 GitHub Artifact digest 分开记录。
- **失败与修正：** Run #243（`51969949720`）和 #244（`51970047796`）在源码 Manifest 哈希校验阶段失败，原因是删除 BAT 和改动测试文件后没有同步刷新测试文件哈希；Run #245（`51970172787`）的 Node 回归及分发构建通过，但 Windows 打包测试发现新增 BAT 目标路径断言使用了双反斜杠，导致实际单反斜杠目标不匹配。已分别刷新 Manifest 和修正目标/正则字面量；未使用失败运行制品。Run #246 对精确最终 HEAD 全量通过。
- **MSIX 实机激活仍未关闭：** 用户此前日志中的外层 HRESULT `0x80131501` 与 AppModel-Runtime Event 207/4 底层 `0x80070002` 仍不能单凭现有日志锁定缺失文件/资源。新包保留 CoCreateInstance / ActivateApplication 原生 HRESULT，增加包资源、依赖、Package 状态和 AppX 部署事件诊断。CI 只证明 COM Interop 可编译与诊断契约通过，真实目标机启动、CDP 9222 和工具条注入仍 HOST NOT_RUN。用户下一次测试必须使用 Run #246 新包，不能继续用旧目录里的旧包。
