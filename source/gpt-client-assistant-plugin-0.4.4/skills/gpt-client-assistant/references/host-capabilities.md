# 宿主能力核验表（0.4.4）

| 能力 | 可接受证据 | 缺少时的处理 |
|---|---|---|
| ChatGPT/Codex 页面会话 ID | 新鲜 CDP 观测到的 URL 路由 ID 或页面 DOM 会话 ID，且位于可见会话集合 | 不生成本地 ID；没有证据或映射歧义时显示未关联 |
| Codex App Server 身份 | `thread/list`、`thread/loaded/list` 和 thread start 返回的真实 ID | 显示不可读取；不从页面猜测 |
| 运行状态 | App Server `thread/status/changed`、`turn/started`、`turn/completed` 或 CDP 可见控件观察 | 区分观测状态与任务完成；页面空闲不代表完成 |
| 账号累计 Token | `account/usage/read` 返回的 `summary.lifetimeTokens` | 不用最近 JSONL 会话累计代替 |
| 额度 | `account/rateLimits/read` 返回的窗口及重置字段 | 标记不可读取；不得推算 |
| 线程 Token 用量 | `thread/tokenUsage/updated` 通知 | 保留为线程数据；不冒充账号累计 |
| 模型/推理档位 | 已匹配线程返回模型/推理信息，或页面明确可见值 | 未匹配前台线程时不得称为当前前台模型 |
| 团队任务启动 | App Server `thread/start` 与 `turn/start` 的真实回执 | 不把本地角色配置视为已启动 |
| 团队任务完成 | 对应 thread/turn 的 `turn/completed` 回执 | 未收到时保留运行中/未核验，不标记完成 |
| 角色结果 | 对应角色 `agentMessage` 及写入的批次报告 | 不以共享简报或消息送达替代结果 |
| 失败和断线 | App Server 进程退出、连接错误、轮次错误或超时 | 将受影响角色降为未核验；不自动重复派发 |
| 项目文件写入范围 | 各角色的 workspaceWrite `writableRoots` | 无法约束写入目录时拒绝实施角色启动 |

App Server 服务于 Codex CLI。ChatGPT 网页、Codex 桌面前台窗口和 App Server 线程列表是不同身份域，只有存在可核验关联时才可合并显示。
