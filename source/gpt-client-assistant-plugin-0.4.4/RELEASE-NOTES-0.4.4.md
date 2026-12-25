# GPT 客户端助手 0.4.4（开发中）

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
