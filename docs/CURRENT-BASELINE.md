# 当前开发基线与证据

> 本文件记录 2026-12-25 renderer 注入作用域与单层分发包修复后的最新检查点。新会话仍须重新核对 Git HEAD、PR、Manifest 与 Actions。产品源码以冻结 Batch 2 展开基线为唯一来源，原始 ZIP 保持不变。

## 仓库与同一源码基线

| 项目 | 当前值 |
|---|---|
| 仓库 | `hc1239154642-tech/GPT-` |
| 默认分支 | `main`（未修改） |
| Batch 2 来源提交 | `5df2177cbdbcea3cb195ac33c8af64c585de6aa9` |
| 产品源码原始基线 | `b32cf0666eb8c53a4bacf12f0e0dffd633916eec` |
| 最新产品源码/测试提交 | `92cdadfa24e56c2bea3f213751cf09a063490cda` |
| 开发分支 | `work/gca-0.4.4-source-extract` |
| PR | [#1](https://github.com/hc1239154642-tech/GPT-/pull/1) |
| PR base | `baseline/gca-0.4.4-batch2` |
| PR 状态 | OPEN / Draft，未合并 |

产品源码位于 `source/gpt-client-assistant-plugin-0.4.4/`。根目录文档后续更新不改变产品源码子树；原始 Batch 2 ZIP、基线 Manifest 和历史失败证据均保留。

## 最新完整自动化证据

- Workflow：GPT Client Assistant 0.4.4 regression
- Run：[#168 / 51764487205](https://github.com/hc1239154642-tech/GPT-/actions/runs/51764487205)
- checkout HEAD：`92cdadfa24e56c2bea3f213751cf09a063490cda`
- Linux 与 Windows 两个 Job 均 SUCCESS；两个 Job 均实际分配 Runner 并执行必需步骤。

| 检查 | 结果 |
|---|---|
| Linux 源码 Manifest | PASS |
| Linux Node 全量回归（Node 24） | 319 项：318 PASS、0 FAIL、1 Windows 专项 SKIP |
| Windows 源码 Manifest | PASS |
| Windows Node 全量回归（Node 24） | 319 项：319 PASS、0 FAIL、0 SKIP |
| Windows Node 全量回归（Node 26.15.1） | 319 项：319 PASS、0 FAIL、0 SKIP |
| Windows PowerShell / BAT / MCP launcher / runtime rollback | PASS；11 个 PowerShell 脚本、5 个 BAT 入口 |
| Windows 单层分发包构建 | PASS；104 项、根入口齐全、嵌套 ZIP=0 |

本轮在 Linux、Windows Node 24、Windows Node 26.15.1 上执行完整测试；Manifest、Windows 安装回滚、启动器 PATH 隔离和 Node 26.15.1 运行时兼容性均通过。

## 当前 TEST-ONLY 制品

- Artifact：`gpt-client-assistant-plugin-0.4.4-fixed-single-layer`
- [下载最新 0.4.4 单层 TEST-ONLY 包](https://github.com/hc1239154642-tech/GPT-/actions/runs/51764487205/artifacts/17839458124)
- Artifact ID：`17839458124`
- Artifact ZIP 大小：346,125 bytes
- Artifact ZIP SHA-256 / GitHub digest：`c12edb5e7113888c24379fda2ff1e6cd4fb25e27da9ca9a756b280d2aff09a29`
- 产品分发 ZIP SHA-256：`AA68A43C1999B51AEFD48156E5BAA8500125D806ECD587360898D1FDFF493D1E`
- 构建核验：104 个 ZIP entries；根目录 12 项；`DISTRIBUTION_LAYOUT=single-layer`；嵌套 ZIP=0。
- ZIP 根目录直接包含五个 BAT 启动入口、`README-安装说明.md`、`plugin.json`、`mcp.json`、`server.mjs`，以及 `desktop`、`assets`、`skills` 资源目录。
- Artifact 创建时间：2026-12-25 09:40 UTC；预计过期：2027-01-08 09:40 UTC。

该 artifact 是 GitHub Actions 直接打包上传分发目录得到的最终单层 ZIP；无需解开外层 ZIP 再寻找产品 ZIP。Windows 构建步骤已回读 104 项并确认无嵌套 ZIP。
 
## 2026-12-25 菜单栏与常用工具条信息架构调整（本批验证中）

- 需求确认：五项可执行功能（巡检、团队、交接、记忆、PUA）可分别勾选是否显示在菜单栏；常用操作独立成工具条；不以菜单可见性替代功能执行开关。
- 源码实现：`desktop/injector.mjs` 新增独立 `visibleFeatures` 本地偏好，复用既有 `gca-toolbar-appearance-v1` 持久化；“编辑菜单”弹层按统一 `FEATURE_REGISTRY` 生成复选项，隐藏入口不删除配置、历史或功能开关；重启/重新注入读取已保存显示状态。
- 导航：菜单栏固定保留设置，五项功能入口分别映射到工作台、团队、任务、记忆、PUA 独立视图；常用工具条收敛为会话选择、巡检、交接、状态、模型/权限；记忆与 PUA 导航从常用操作区移出。
- 高级偏好默认收起；总开关、单项执行开关、菜单显示偏好、团队本地协作和 PUA 本地提示词偏好仍保持独立语义。
- 版本标记升级为 `0.4.4-feature-center-5`，确保已安装旧 UI 在下一次注入时替换。
- 新增/调整 DOM 回归：菜单项显示/隐藏/恢复、菜单偏好跨重新注入持久化、常用工具区不再重复显示记忆/PUA、执行开关不被菜单显示状态覆盖。
- 首轮 Run #174（`51774720095`）实际执行 Linux/Windows 测试，Manifest 均通过；两平台各 1 项失败，根因均为旧 UI 版本替换测试仍断言 `feature-center-4`。已在后续测试提交 `3c325fd708618b776488023835ed25f9e5216a7b` 更新为 `feature-center-5`；最终回归尚待新 Run 证实。
- 当前源码检查点（含 Manifest）：`8e17e0b486d65bbf7a3157ab1df958333654069a`；PR 继续 Draft / OPEN，未合并，main 未修改。真实 Windows Codex Desktop 的新菜单点击、勾选和持久化仍需目标机验收，不以 DOM/CI 替代。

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
