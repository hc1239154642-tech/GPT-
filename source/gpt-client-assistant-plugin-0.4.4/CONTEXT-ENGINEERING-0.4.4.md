# 上下文工程与 Harness 演进（0.4.4 第一批）

## 当前实现范围

本轮把上下文能力从概念性说明落到可调用的本地模块，并保持现有 CDP 页面观察与 Codex App Server 执行边界不变。

- **Write**：语义、情景、程序三类长期记忆；每条记录保存来源、来源引用、信任级别、置信度、重要性、作用范围、创建/更新时间、过期时间和内容哈希。
- **Select**：默认过滤已归档、已过期、不可信以及不属于当前项目的记录；按 BM25 词项相关性、可选向量分数、时间新近性、重要性和来源信任排序。
- **Compress**：按优先级分配上下文预算，输出估算 Token 数、压缩/省略状态和原始证据引用。当前 Token 估算使用字符长度近似，不是模型专用 tokenizer。
- **Isolate**：任务状态只在请求的 `taskId` 与当前任务 ID 完全一致时加入；任务进度仍留在任务状态对象，不自动转写为长期记忆。项目记忆必须绑定 `projectId`。
- **Governance**：记忆写入拒绝明显 API Key、Bearer 凭据和私钥标记；外部/不可信内容必须显式标记 `untrusted`，默认不进入上下文；MCP 写入端不能自行声明 `observed`，该信任级别只留给可信宿主观测适配器；归档保留原始记录而非直接删除；显式 supersede 会保留旧版本并建立版本链。
- **Evaluation**：新增检索黄金查询集和 Recall@K、Precision@K、MRR、NDCG@K 指标计算工具，用于本地可重复评估。

## MCP 接口

- `assistant.context.memory.save`：写入记忆，必须显式给出 `trust` 和 `source`。
- `assistant.context.memory.search`：按查询检索长期记忆。
- `assistant.context.memory.archive`：按 ID 归档记忆。
- `assistant.context.memory.supersede`：在保留旧版本的前提下显式创建新版本。
- `assistant.context.build`：按任务 ID 组装、隔离并压缩上下文。

记忆保存在现有本地运行时状态文件中，与 `task`、`taskHistory` 分开。当前新写入容量上限为 500 条记录；达到上限时拒绝新写入，不静默丢弃旧记录；旧状态文件缺少该字段时自动迁移为空数组。

## 明确边界

- 当前没有内置 Embedding 模型、向量数据库或远程语义检索服务。`vectorScores` 是供后续检索适配器传入的可选评分接口；MCP 当前默认检索以 BM25 词项检索为主，不能宣称已经实现真实向量检索。
- 压缩使用字符/4 的 Token 近似，必须在接入具体模型 tokenizer 后才能称为精确 Token 预算。
- 记忆信任标记和凭据规则是纵深防御，不是完整 DLP；不能据此保证识别所有秘密。
- 本轮没有自动从 ChatGPT/Codex 对话正文采集记忆；只保存经 MCP 明确提交的内容。
- 本轮未实现多智能体自主反思写入、长期记忆自动合成、向量索引、记忆冲突自动裁决或断线任务自动恢复。版本链需要明确调用 supersede，不会自动推断两条陈述互相矛盾。

## 后续批次

1. 第二批：独立记忆仓储/索引、可替换 Embedding Provider、混合检索评测集、冲突与版本治理。
2. 第三批：Harness 工具注册/权限契约、工具调用状态机、超时后状态核验、Agent 运行状态与恢复检查点。
3. 第四批：上下文预算适配真实 tokenizer、压缩质量评测、跨任务/项目隔离回归、提示注入与数据泄露测试。
4. 第五批：Windows 安装升级回滚、Codex Desktop 与真实 Provider 实机协议验收、产品化交付。
