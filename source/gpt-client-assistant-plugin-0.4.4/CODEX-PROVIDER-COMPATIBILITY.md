# Codex 第三方 API Provider 兼容性说明（0.4.4）

## 已实现的本机诊断

- 读取 `CODEX_HOME/config.toml`；未设置时读取用户目录 `~/.codex/config.toml`。
- 只读取 `model_provider`、`model`、`openai_base_url` 和 `[model_providers.<id>]` 下的 `name`、`base_url`、`env_key`、`wire_api`、`usage_url`。
- Base URL 会去掉 userinfo、查询参数和 fragment；不会读取/返回 `experimental_bearer_token`、静态 Header 值、API Key 值或其他凭据。
- 只检查 `env_key` 对应变量是否在助手进程环境中存在，不显示变量内容。
- 当前 Codex 源码中的 `WireApi` 只接受 `responses`，并明确拒绝旧的 `chat` 配置；因此配置为 Responses 只是必要条件，不代表第三方中转站的实现已通过真实兼容性测试。
- `usage_url` 只显示是否配置，不会自行发起收费请求，也不会伪造额度或使用量数据。

## 多 Provider 历史配置与模型发现（本批新增）

- 面板可读取当前 `config.toml` 中的多个 `[model_providers.<id>]`，并在用户级 Codex 配置目录维护最多 50 条本机历史 Provider 元数据。
- 可新增 Provider 历史记录、保存当前 Provider 元数据、选择历史记录切换；切换会原子更新 `config.toml` 的 `model_provider`、默认模型和对应 Provider section，保留其他 Provider section 与无关配置。
- 历史文件为 `gca-provider-profiles.json`，仅保存 Provider ID、名称、Base URL、环境变量名称、Responses 协议、默认模型及可选 usage URL；不保存 API Key、静态 Header 或 URL 查询参数。
- 切换后 Codex Desktop 可能仍使用启动时加载的配置/环境变量，必要时重启 Codex Desktop 及其 App Server 进程后生效；助手不会宣称已经热切换当前正在运行的模型请求。
- “读取当前 Provider 模型”只对当前 Provider 发起只读 `GET /models`，使用其 `env_key` 对应环境变量作为 Bearer 认证。区分缺少密钥、鉴权拒绝、端点不支持、限流、超时、网络错误和模型列表为空；模型 ID 列出不等于该模型已验证可调用。
- 当前只支持 Codex 的 `responses` wire API；不提供 `chat` 选项。可选 `usage_url` 仅记录为 Provider 元数据，尚未实现通用 Usage/Billing 解析器。

## App Server 账号累计用量限制

- App Server 的 `account/read` 会报告当前认证类型；API Key 登录会返回 `account.type = "apiKey"`。
- `account/usage/read` 的账号 Token 活动汇总要求由 Codex 服务支持的认证；官方接口明确不支持 API-key-only 和 Bedrock 认证。因此，第三方中转站使用 API Key 时，账号累计 Token 可能不可读取，这是认证/接口能力边界，不等同于 Responses、SSE 或 Tools 协议不兼容。
- 助手将该字段保留为“不可读取”，并说明 API Key 登录限制；不会用本机 Rollout 的线程 Token 总量替代账号级累计用量。TPS、缓存命中率和上下文占用仍按线程范围及原始来源单独展示。


## 继承和 Profile 边界

Codex 官方基础配置文档说明，用户配置位于 `~/.codex/config.toml`，CLI 与 IDE 扩展共用配置层；项目级 `.codex/config.toml` 只在项目可信时加载，配置优先级高于用户配置。命名 Profile 文件位于 `$CODEX_HOME/<profile>.config.toml`，需通过 `--profile` 选择。本产品启动 `codex app-server` 时继承助手进程的 `process.env`，但没有传递 `--profile` 参数，也不会读取 Profile 文件。因此：

- 默认 Provider/Base URL/模型配置可从用户级 Codex 配置读取。
- 若用户桌面端使用非默认 Profile，必须确认其 Provider 设置也存在于 App Server 实际读取的 `CODEX_HOME/config.toml`；本助手不会假定桌面端选择自动传递给独立 CLI 子进程。
- `env_key` 对应变量如果不在助手进程环境中，诊断会显示“本进程未发现”；这不等同于证明 Codex 所有认证来源均失效。
- 不复制 API Key 到助手配置，不要求用户重复输入密钥。

## 团队模型继承

团队角色调用 `thread/start` 时，只有显式提供模型才写入 `model` 字段；未指定时由 Codex App Server 按当前 CLI Provider/默认模型配置处理。此行为保留 Codex 自己的 Provider 认证和路由，不另造一份 API Key 或 Base URL。若实际 App Server 所用 Profile 与桌面端不同，所有团队角色都可能继承错误 Provider，因此诊断页显示 Profile 边界提醒。

## 官方参考

- Codex 基础配置与配置优先级：[config-basic](https://developers.openai.com/zh-Hans/docs/config-file/config-basic)。
- Provider 字段、`env_key`、`usage_url` 和 `WireApi` 定义：[OpenAI Codex `model-provider-info`](https://github.com/openai/codex/blob/main/codex-rs/model-provider-info/src/lib.rs)。当前源码只接受 `wire_api = "responses"`，并明确拒绝 `chat`。

## 尚未通过的真实协议门禁

需要在用户实际的第三方中转站和 Windows Codex 桌面环境完成，当前 Linux 自动化环境不能代替：

1. Responses 请求的成功响应与模型路由。
2. SSE 流式返回、断流恢复和取消。
3. Tools/function calling 的参数与结果往返。
4. Structured Outputs / JSON Schema 约束。
5. 图像输入（若中转站声称支持）。
6. 限流、超时、鉴权错误、余额不足等错误语义。
7. App Server 启动时继承正确的 Base URL、模型、Profile 和认证来源。
8. 团队多角色是否全部落在同一 Provider/模型配置下。

在这些检查完成前，界面只能显示“配置已读取/协议待验证”，不得显示“中转站已完全兼容”。
