# 当前开发基线与证据

> 本文件记录 2026-12-25 renderer 注入作用域与单层分发包修复后的最新检查点。新会话仍须重新核对 Git HEAD、PR、Manifest 与 Actions。产品源码以冻结 Batch 2 展开基线为唯一来源，原始 ZIP 保持不变。

## 仓库与同一源码基线

| 项目 | 当前值 |
|---|---|
| 仓库 | `hc1239154642-tech/GPT-` |
| 默认分支 | `main`（未修改） |
| Batch 2 来源提交 | `5df2177cbdbcea3cb195ac33c8af64c585de6aa9` |
| 产品源码原始基线 | `b32cf0666eb8c53a4bacf12f0e0dffd633916eec` |
| 最新产品源码/测试提交 | `b9a9e78467bed9cca55390914928d32434a1ec13` |
| 开发分支 | `work/gca-0.4.4-source-extract` |
| PR | [#1](https://github.com/hc1239154642-tech/GPT-/pull/1) |
| PR base | `baseline/gca-0.4.4-batch2` |
| PR 状态 | OPEN / Draft，未合并 |

产品源码位于 `source/gpt-client-assistant-plugin-0.4.4/`。根目录文档后续更新不改变产品源码子树；原始 Batch 2 ZIP、基线 Manifest 和历史失败证据均保留。

## 最新完整自动化证据

- Workflow：GPT Client Assistant 0.4.4 regression
- Run：[#131 / 51744974042](https://github.com/hc1239154642-tech/GPT-/actions/runs/51744974042)
- checkout HEAD：`ffb27fd27044122e2ce7ca624a221e8f0db2262c`
- Linux 与 Windows 两个 Job 均 SUCCESS。

| 检查 | 结果 |
|---|---|
| Linux 源码 Manifest | PASS |
| Linux Node 全量回归（Node 24） | PASS |
| Windows 源码 Manifest | PASS |
| Windows Node 全量回归（Node 24） | PASS |
| Windows Node 全量回归（Node 26.15.1） | PASS |
| Windows PowerShell / BAT / MCP launcher / runtime rollback | PASS |
| Windows 单层分发包构建、根入口检查、嵌套 ZIP=0、CRC 读取校验 | PASS |

本轮新增 Windows Node.js 26.15.1 完整回归步骤，覆盖用户实际运行时版本；Windows 安装/回滚和 95 项 ZIP 完整读取也在同一 Run 通过。

## 当前 TEST-ONLY 制品

- Artifact：`gpt-client-assistant-plugin-0.4.4-fixed-single-layer`
- [下载 0.4.4 单层 TEST-ONLY 包](https://github.com/hc1239154642-tech/GPT-/actions/runs/51752421885/artifacts/17835955227)
- Artifact ID：`17835955227`
- Artifact ZIP 大小：344,702 bytes
- Artifact SHA-256 / GitHub digest：`76769528be6847de8c28ed49330255428d975e186ff53d606440143244a7a1aa`
- 下载后实际读取核验：104 个 ZIP entries；CRC 全部通过；ZIP 内嵌 ZIP 数量为 0。
- ZIP 根目录直接包含五个 BAT 启动入口、`README-安装说明.md`、`plugin.json`、`mcp.json`、`server.mjs`，以及 `desktop`、`assets`、`skills`、`tests` 资源目录。
- Artifact 创建时间：2026-12-25 08:07 UTC；预计过期：2027-01-08 08:07 UTC。

该 artifact 是 GitHub Actions 直接打包上传分发目录得到的最终 ZIP；不需要先解开一个外层 ZIP 再寻找产品 ZIP。下载包 CRC、SHA-256 和根目录结构已在本轮实际读取验证。
 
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
- 用户目标机 Codex Desktop 尚未收到修复后 health.json；因此真实 MSIX renderer 注入状态仍为 NOT_RUN，不能标记 HOST_VERIFIED。
- Codex CLI 缺失仍是独立 App Server 限制，不阻断 CDP 工具栏本地功能。

## 本轮宿主观测与 CLI 降级修复

- `createHostSnapshot()` 对 null/非对象观测数据、null/畸形控件和非字符串字段进行归一化；不再因 `controls` 中的 null 项读取 `.text` 而中断主循环。
- 新增空观测、畸形控件、非字符串字段的最小反例测试。
- Codex CLI 未安装/未配置时返回 `CLI_NOT_FOUND`，不再启动裸 `codex` 产生 `spawn codex ENOENT`；CDP 工具栏和本地功能不依赖 App Server。
- `health.json` 新增 `lastTickErrorPhase` 与脱敏 `lastTickErrorSummary`；可保留 renderer 注入、命令队列等被隔离故障的阶段信息。
- renderer 注入与只读页面观测分成 `renderer-toolbar-inject` / `renderer-read-only-observation` 两个阶段，便于定位 `app://-` 是注入失败还是观测失败。
- 团队独立线程不可用时显示 CLI 缺失/配置提示，不再笼统提示已安装并登录。

## 统一功能注册表增量

- `desktop/feature-gates.mjs` 成为当前可执行功能的唯一注册表；稳定 ID、类别、定位、实际效果、入口和命令契约由同一处定义。
- 工具栏单项勾选项由注册表动态生成，界面显示功能类别、名称和具体效果；功能 ID 校验、运行时门禁和命令映射复用注册表，不再分别维护功能名单。
- 当前可独立启停的五项真实能力：巡检与任务管理、团队协作、交接与恢复、记忆与上下文、PUA 执行策略。每项显示实际效果说明。
- PUA 命令门禁与本地 PUA 提示词注入开关保持独立；关闭功能不删除历史数据，重新开启不自动重派不确定任务。
- 未形成执行闭环的向量数据库、语义重排序、自动调度和后台 Agent 规划项不伪装成可用开关。

## 既有功能范围

- 001–006：功能总开关与单项门禁、状态栏字段持久化及数据来源、更多工具面板、响应式操作入口、累计记录折叠、浮动面板拖动与边界约束。
- Codex App Server：CLI 启动器发现、既有 thread/turn 只读读取、历史分页、持久化批次核验；核验不自动重派。
- 账号用量：识别 `account/read` 的 `apiKey` 认证类型；API-key-only 不支持 `account/usage/read` 时明确显示不可读取原因，不以本机线程统计替代。
- 恢复身份：批次核验同时校验 threadId 和 turnId；thread/read 身份不匹配时标记 `unverified`，不核销为完成。

## 仍未关闭的真实宿主门禁

GitHub CI 使用自动化测试和模拟 App Server，不能代替目标机器验收。以下仍为 NOT_RUN / 待实机验证：

1. 用户实际 Windows Codex Desktop 版本、Profile、CDP 连接和面板交互。
2. 第三方 API 中转站 Base URL/API Key 的 CLI 认证继承，以及真实 Responses、SSE、Tools、Structured Outputs 兼容性。
3. 目标机 Codex CLI 安装路径、登录状态、App Server 启动、重连与账号数据读取。
4. 真实账号额度、累计 Token、线程通知及字段来源/新鲜度；API-key-only 模式下账号累计 Token 按接口限制显示不可读取。
5. 五角色真实独立线程创建、turn 执行、完成回执、结果文件读取和权限沙箱。
6. 代理中断/重启后读取既有 thread/turn，由用户决定后续操作；不得自动重复派发不确定任务。
7. 目标机安装、升级、回滚、恢复官方客户端和真实 UI 验收。

**结论：Run #131 对应当前产品源码的 Linux/Windows Manifest、Node 24 与 Windows Node 26.15.1 全量回归、Windows 安装回滚和 95 项打包均通过；真实 Codex Desktop 宿主验收仍未关闭。版本保持 TEST-ONLY / Draft，不标记 Stable。**
