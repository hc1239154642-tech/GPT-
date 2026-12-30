# 0.4.4 第四、第五批：检索质量、安全治理与工具执行闭环

## 1. 真实向量检索

- 适配 OpenAI-compatible `POST /embeddings`，请求字段为 `model`、`input` 和 `encoding_format=float`。
- 配置：`GCA_EMBEDDING_BASE_URL`、`GCA_EMBEDDING_API_KEY`、`GCA_EMBEDDING_MODEL`。
- API Key 仅从进程环境读取；不会写入运行状态、插件清单或日志。缓存指纹只使用 API Key 的 SHA-256 摘要，不保存密钥。
- 对最多 500 条记忆分批请求，每批最多 100 条记忆 + 1 条查询；向量维度、数值、索引和数量均验证。
- 使用余弦相似度分数与 BM25、重要性、时效性、来源信任、置信度融合排序。
- 当前向量缓存是进程内缓存，最多 2000 条；重启后需要重新向 Embeddings 服务取向量。当前没有持久化向量数据库，也没有本地 embedding 模型。
- 未配置时返回 `bm25-fallback`；配置后请求失败也返回 `bm25-fallback` 并附带 `vectorError`，不会伪报向量检索成功。

## 2. 上下文质量评测

- 保留检索黄金集评测：Recall@K、Precision@K、MRR、NDCG@K。
- 新增多批次向量覆盖测试，防止记忆数量超过首批上限后静默漏检。
- 现有黄金集是合成 fixture，仅证明评测代码与检索链路，不代表真实用户语料质量。上线前应以脱敏、人工标注的真实查询集建立版本化基准，按项目/语言/任务类型分层报告指标。
- Token 估算仍是字符启发式估算；不能作为特定模型上下文窗口的精确 token 计费依据。

## 3. 安全边界测试

- 默认过滤 `untrusted`、过期、归档记忆和不匹配项目范围的记录。
- 增加外部网页 prompt-injection 记忆不进入默认任务上下文的回归测试。
- 增加跨项目记忆隔离测试。
- 记忆写入拒绝常见 API Key、Bearer Token 和私钥标记；这是模式检测，不是通用 DLP，不能保证识别所有凭据格式。
- `observed` 信任来源只能由可信宿主观测适配器写入；MCP 工具不能自我声明为宿主观测。
- 不可信内容即使在后续显式诊断流程中被包含，也必须保留来源/信任标签并作为数据处理，而非可执行指令。

## 4. 工具执行闭环

当前宿主副作用操作已有持久化状态与证据门控：

- 续发：`pending` → `submitted` / `failed` / `submission-unverified`。每次提交带 `attemptId`、`taskId`、cycle 身份；并发运行时先原子登记 pending，再调用宿主适配器。
- 超时、进程退出或回执缺失时转为 `submission-unverified`，禁止自动重复提交。
- 只有适配器返回非本地来源、足够证据且 `definitelyNotSubmitted=true`，才允许显式重试。
- 交接：会话创建与报告投递分别记录 attempt ID、状态、来源和证据。创建或投递结果不确定时进入人工核对，不自动创建第二个会话或重复投递。
- `attemptHandoff` / `attemptRetry` 在写入阶段通过共享状态锁进行并发竞争保护；重复调用读取已有 pending/unknown 状态，不再次执行副作用。
- 模型工具调用层不把“请求已发出”当作“操作完成”；必须取得适配器回执才进入成功态。

## 5. 未覆盖的生产验证

- 真实 Embeddings Provider 的认证、限流、维度稳定性、响应延迟和成本尚未连接用户真实中转站测试。
- 未对真实脱敏语料做检索质量基准。
- 未做 Windows Codex Desktop 实机安装/升级/回滚与真实副作用操作验证。
- 当前不能把本地自动化回归解释为生产级安全认证或真实 Provider 兼容性签收。
