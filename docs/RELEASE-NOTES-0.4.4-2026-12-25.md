# GPT 客户端助手 0.4.4 — 2026-12-25 开发候选说明

## 本轮数据读取链路修复（2026-12-25）

- Windows 自动发现 Codex Desktop 用户级 CLI 版本缓存；保留环境变量、独立安装、CODEX_HOME 与 PATH 兼容路径。
- 本机 SQLite/Rollout 遥测按宿主会话 ID/用户选中会话精确关联，不再将“最近线程”指标冒充当前线程；无匹配时显示明确原因码。
- 账号累计用量与线程 Token 独立，API-key-only 的账号用量限制继续明确显示。
- Run #199：Linux 327 项（326 PASS、1 Windows-only SKIP）；Windows Node 24 与 Node 26.15.1 各 327 PASS；Windows 安装/回滚与单层分发构建 PASS。
- Run #199 TEST-ONLY Artifact 已核验 104 项、CRC 全通过、无嵌套 ZIP、96 项 Manifest 全匹配；最新身份见仓库根目录 `docs/CURRENT-BASELINE.md`。

<sup>状态：Draft / TEST-ONLY；不是正式稳定发行</sup>

## 本轮面板稳定性整改

- 将 UI 版本升级为 `0.4.4-feature-center-3`，新版启动时替换旧 UI 实例。
- 删除 `focusout` 无条件延迟重绘，避免焦点移动造成整块面板重新创建。
- 后台状态更新不再替换当前打开的面板 DOM，保留展开行、滚动位置和用户输入状态。
- 剩余时间、轮次和步骤在现有节点内更新；其他快照数据变化以“刷新 •”提示，由用户显式刷新，避免后台心跳闪烁。
- 重复点击当前视图改为刷新，不再折叠内容区。
- 更多工具与状态视图共享浮动窗口锚点，避免切换视图或 Composer 重排时跳动。
- 新任务启动回执处理与面板渲染分离，保留原有草稿确认行为。

## 本轮宿主观测与 CLI 降级修复

- 修复宿主观测快照遇到 null 控件时读取 `.text` 导致代理主循环失败的问题；空/畸形 observation 和非字符串字段安全降级。
- 新增 null 控件、错误控件类型、null observation 和畸形 metadata 的回归反例。
- Codex CLI 缺失时返回 `CLI_NOT_FOUND` 并停止尝试启动裸 `codex`；App Server 属于可选能力，不阻断 CDP 工具栏和本地功能。
- `health.json` 新增 `lastTickErrorPhase` / `lastTickErrorSummary`，renderer 注入和命令处理的可恢复故障会保留阶段与脱敏摘要。
- 将 renderer toolbar 注入与 read-only 页面观测分成独立诊断阶段，分别标记 `renderer-toolbar-inject` / `renderer-read-only-observation`。
- 团队独立线程功能在 CLI 缺失时给出准确提示及本地配置入口。

## 其他既有整改

- 全局总开关和单项功能开关进入实际运行时门禁。
- 状态栏字段开关持久化；来源、统计范围、观察时间分开呈现；账号累计 Token 不以本机线程数据替代。
- “更多工具与本地偏好”面板真实打开、关闭、重开；主要功能入口集中并支持响应式换行。
- 累计记录默认折叠；浮动面板标题栏拖动、位置记忆和视口边界约束。
- Codex CLI 启动器发现覆盖显式环境变量、Windows 独立安装位置、CODEX_HOME 和 PATH。
- App Server 支持既有 thread/read、turn 历史分页和持久化批次只读核验；不自动重新派发不确定角色。
- threadId/turnId 双重身份核验；不匹配时标记 `unverified`。
- API-key-only 认证不支持账号用量接口时明确显示不可读取原因。

## 统一功能注册表增量

- 以唯一注册表定义功能 ID、分类、定位、实际效果、菜单入口和命令契约。
- 五项已接入能力由注册表自动生成独立勾选项，并在界面显示类别、名称和具体效果说明。
- 功能开关、运行时 ID 校验和命令门禁复用同一注册表；关闭不删除历史，重新开启不自动重派。
- 未实现闭环的规划能力不展示为空开关。

## 自动化回归

权威结果见仓库 [CURRENT-BASELINE.md](../../docs/CURRENT-BASELINE.md)：

- Linux Node 24 全量回归：PASS；源码 Manifest：PASS。
- Windows Node 24 全量回归：PASS；源码 Manifest：PASS。
- Windows Node 26.15.1 全量回归：PASS（与目标用户运行时版本一致）。
- Windows PowerShell/BAT/MCP launcher/runtime rollback：PASS。
- ZIP 生成及 95 个条目完整读取：PASS。

## 最新制品

- GitHub Actions Run：[#131](https://github.com/hc1239154642-tech/GPT-/actions/runs/51744974042)
- Artifact：`gpt-client-assistant-plugin-0.4.4-fixed`
- [下载最新 TEST-ONLY 包](https://github.com/hc1239154642-tech/GPT-/actions/runs/51744974042/artifacts/17831833419)
- 产品 ZIP SHA-256：`9754007759D5F5CAC62B3570328B573FBE20001B64EE34EBEA275FB4268C8BEB`
- GitHub Artifact digest：`sha256:1291fdcf737b122fe7935bf507333364f4bf6ac5e2028a6aa5c6a2a35cd43894`

## 未完成的发布门禁

- 真实 Windows Codex Desktop/CDP UI 验收，尤其是面板展开、持续刷新、视图切换和拖动位置；本轮新增 health 诊断字段需在用户目标机回读，以进一步确认 `app://-` renderer 注入失败的具体原因。
- 目标机 Codex CLI 登录、App Server 启动和断线重连。
- 第三方 API 中转站 Base URL/API Key 的实际认证继承与 Responses/SSE/Tools 兼容。
- 真实账号级用量、线程回执和五角色模型执行。
- 真实代理重启后的线程核验、人工恢复与完整安装回退流程。

CI 的面板测试使用离线 DOM 夹具，CI 全绿不能代替真实 Windows Codex Desktop 的实机交互验收。API-key-only 登录不能读取 App Server 的账号累计 Token 汇总，界面会显示不可读取原因，不以线程累计替代。以上实机事项没有回执前，0.4.4 保持 TEST-ONLY / Draft，不标记 Stable。
