import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { callRuntimeTool, getRuntimeTools } from '../desktop/runtime-tools.mjs';
import { AssistantRuntime } from '../desktop/runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const TEST_SESSION_ID = 'session-12345678';

async function seedVisibleSession(dataDir) {
  const runtime = new AssistantRuntime({ dataDir });
  await runtime.initialize();
  return runtime.recordHostObservation({
    openSessionIds: [TEST_SESSION_ID]
  }, { source: 'test-visible-session' });
}

async function createRpcClient({ packaged = false, dataDir: suppliedDataDir, seedSession = false } = {}) {
  const ownsDataDir = !suppliedDataDir;
  const dataDir = suppliedDataDir || await mkdtemp(path.join(os.tmpdir(), 'gca-mcp-test-'));
  if (seedSession) await seedVisibleSession(dataDir);
  const mcpConfig = JSON.parse(await readFile(path.join(root, 'mcp.json'), 'utf8')).mcpServers['gpt-client-assistant'];
  const child = packaged && process.platform === 'win32'
    ? spawn(mcpConfig.command, mcpConfig.args, { cwd: root, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GCA_DATA_DIR: dataDir } })
    : spawn(process.execPath, [path.join(root, 'server.mjs')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, GCA_DATA_DIR: dataDir }
  });
  const lines = createInterface({ input: child.stdout });
  const pending = [];
  lines.on('line', (line) => {
    const message = JSON.parse(line);
    const index = pending.findIndex((item) => item.id === message.id);
    if (index >= 0) pending.splice(index, 1)[0].resolve(message);
  });
  let id = 0;
  return {
    child,
    request(method, params = {}) {
      const requestId = ++id;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 15_000);
        pending.push({ id: requestId, resolve: (message) => { clearTimeout(timeout); resolve(message); }, reject });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params })}\n`);
      });
    },
    async close() {
      lines.close();
      child.stdin.end();
      if (!child.killed) {
        await Promise.race([
          new Promise((resolve) => child.once('exit', resolve)),
          new Promise((resolve) => setTimeout(resolve, 1500))
        ]);
      }
      if (child.exitCode === null && child.pid) child.kill();
      if (ownsDataDir) await rm(dataDir, { recursive: true, force: true });
    }
  };
}

test('plugin manifests and skill frontmatter are valid', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'plugin.json'), 'utf8'));
  const mcp = JSON.parse(await readFile(path.join(root, 'mcp.json'), 'utf8'));
  assert.equal(manifest.name, 'gpt-client-assistant');
  assert.equal(manifest.version, '0.4.4');
  assert.equal(mcp.mcpServers['gpt-client-assistant'].type, 'stdio');
  assert.equal(mcp.mcpServers['gpt-client-assistant'].command, 'cmd.exe');
  assert.deepEqual(mcp.mcpServers['gpt-client-assistant'].args, ['/d', '/s', '/c', 'desktop\\packaging\\mcp-server.bat']);
  const skill = await readFile(path.join(root, 'skills/gpt-client-assistant/SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: gpt-client-assistant\ndescription: .+\n---/);
});

test('toolbar actions are five unique prompt insertion actions', async () => {
  const config = JSON.parse(await readFile(path.join(root, 'desktop/actions.json'), 'utf8'));
  assert.equal(config.actions.length, 5);
  assert.equal(new Set(config.actions.map((action) => action.id)).size, 5);
  for (const action of config.actions) {
    assert.ok(action.label && action.title);
    assert.match(action.prompt, /^用 \$gpt-client-assistant/);
  }
});


test('local controls tool schema exposes the PUA module allowlist', () => {
  const tool = getRuntimeTools().find((item) => item.name === 'assistant.runtime.controls.set');
  assert.ok(tool);
  assert.deepEqual(tool.inputSchema.properties.puaModule.enum, ['core', 'debugging', 'evidence', 'again', 'done-check', 'p7', 'p9', 'p10', 'bounded-loop']);
  assert.equal(tool.inputSchema.additionalProperties, false);
});

test('MCP initialize and tools/list expose the mentions extension', async (t) => {
  const client = await createRpcClient();
  t.after(() => client.close());
  const init = await client.request('initialize', { protocolVersion: '2025-11-25' });
  assert.equal(init.result.serverInfo.version, '0.4.4');
  assert.equal(init.result.capabilities.extensions['openai/mentions'].searchTool, 'assistant.mentions.search');
  const list = await client.request('tools/list');
  assert.equal(list.result.tools[0].name, 'assistant.mentions.search');
  assert.ok(list.result.tools.some((tool) => tool.name === 'assistant.runtime.status'));
  assert.ok(list.result.tools.some((tool) => tool.name === 'assistant.runtime.workflow.status'));
  assert.ok(list.result.tools.some((tool) => tool.name === 'assistant.runtime.handoff.generate'));
  assert.ok(list.result.tools.some((tool) => tool.name === 'assistant.context.memory.save'));
  assert.ok(list.result.tools.some((tool) => tool.name === 'assistant.context.memory.search'));
  assert.ok(list.result.tools.some((tool) => tool.name === 'assistant.context.memory.archive'));
  assert.ok(list.result.tools.some((tool) => tool.name === 'assistant.context.memory.supersede'));
  assert.ok(list.result.tools.some((tool) => tool.name === 'assistant.context.build'));
  const retryTool = list.result.tools.find((tool) => tool.name === 'assistant.runtime.retry.record');
  const progressTool = list.result.tools.find((tool) => tool.name === 'assistant.runtime.progress.set');
  assert.equal(retryTool.inputSchema.properties.attemptId.type, 'string');
  assert.equal(progressTool.inputSchema.properties.evidence.minLength, 8);
});

test('MCP context tools save, retrieve and assemble isolated task context', async (t) => {
  const client = await createRpcClient();
  t.after(() => client.close());
  const saved = await client.request('tools/call', {
    name: 'assistant.context.memory.save',
    arguments: {
      kind: 'semantic',
      content: 'Use evidence-backed regression gates for releases',
      source: 'user-provided project rule',
      trust: 'user-provided',
      importance: 0.9
    }
  });
  assert.equal(saved.result.isError, false);
  const search = await client.request('tools/call', {
    name: 'assistant.context.memory.search',
    arguments: { query: 'evidence-backed regression' }
  });
  assert.equal(search.result.isError, false);
  assert.ok(JSON.stringify(search.result.structuredContent).includes('Use evidence-backed regression gates'));
  const context = await client.request('tools/call', {
    name: 'assistant.context.build',
    arguments: { taskId: 'non-current-task', query: 'release regression', budgetTokens: 256 }
  });
  assert.equal(context.result.isError, false);
  assert.equal(context.result.structuredContent.state.isolation.taskStateIncluded, false);
  const previousId = saved.result.structuredContent.state.contextMemories[0].id;
  const superseded = await client.request('tools/call', {
    name: 'assistant.context.memory.supersede',
    arguments: {
      previousId,
      kind: 'semantic',
      content: 'Use evidence-backed release verification and retain source links',
      source: 'user correction',
      trust: 'user-provided',
      importance: 0.95
    }
  });
  assert.equal(superseded.result.isError, false);
  const versions = superseded.result.structuredContent.state.contextMemories;
  assert.equal(versions.find((item) => item.id === previousId).status, 'archived');
  assert.equal(versions.find((item) => item.supersedesId === previousId).version, 2);
});

test('MCP workflow status exposes the local team stages and current orchestration summary', async (t) => {
  const client = await createRpcClient();
  t.after(() => client.close());
  const response = await client.request('tools/call', {
    name: 'assistant.runtime.workflow.status',
    arguments: {}
  });
  assert.equal(response.result.isError, false);
  const payload = response.result.structuredContent.state;
  assert.equal(payload.profile.id, 'codex-product-workflow');
  assert.deepEqual(payload.profile.roles.map((role) => role.id), ['planner', 'researcher', 'implementer', 'reviewer', 'tester']);
  assert.deepEqual(payload.profile.stages.map((stage) => stage.id), ['plan', 'research', 'implement', 'review', 'verify']);
  assert.equal(payload.profile.policies.inspection, 'selected-session-only');
  assert.equal(payload.summary.currentStage, 'plan');
  assert.equal(payload.summary.handoff.replyStatus, 'unavailable');
  assert.ok(Object.prototype.hasOwnProperty.call(payload, 'dynamicReport'));
});

test('MCP mentions search returns matching handoff item', async (t) => {
  const client = await createRpcClient();
  t.after(() => client.close());
  const response = await client.request('tools/call', {
    name: 'assistant.mentions.search',
    arguments: { query: '交接' }
  });
  const items = response.result.structuredContent.items;
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '失败后交接有效报告');
  assert.equal(items[0].type, 'resource_link');
});

test('server discovery advertises both supported protocol versions', async (t) => {
  const client = await createRpcClient();
  t.after(() => client.close());
  const response = await client.request('server/discover');
  assert.deepEqual(response.result.supportedVersions, ['2026-07-28', '2025-11-25']);
});

test('MCP runtime status reports unavailable host fields instead of sample metrics', async (t) => {
  const client = await createRpcClient();
  t.after(() => client.close());
  const response = await client.request('tools/call', { name: 'assistant.runtime.status', arguments: {} });
  const state = response.result.structuredContent.state;
  assert.equal(response.result.isError, false);
  assert.equal(state.host.sessionId.status, 'unavailable');
  assert.equal(state.host.model.status, 'unavailable');
  assert.equal(state.host.metrics.tokenUsage.status, 'unavailable');
  assert.equal(state.host.metrics.cacheHitRate.status, 'unavailable');
  assert.equal(state.controls.puaEnabled.status, 'local-only');
});

test('MCP monitor lifecycle persists the fixed five-minute and 1200-minute schedule', async (t) => {
  const client = await createRpcClient({ seedSession: true });
  t.after(() => client.close());
  const objective = await client.request('tools/call', {
    name: 'assistant.runtime.monitor.start',
    arguments: { objective: '检查安装包生产化闭环', selectedSessionId: TEST_SESSION_ID }
  });
  assert.equal(objective.result.isError, false);
  const state = objective.result.structuredContent.state;
  assert.equal(state.task.status, 'running');
  assert.equal(state.task.durationMs, 1200 * 60 * 1000);
  assert.equal(state.task.inspectionIntervalMs, 5 * 60 * 1000);
  assert.equal(Date.parse(state.task.deadlineAt) - Date.parse(state.task.startedAt), 1200 * 60 * 1000);
});

test('MCP team save persists five local role bindings without claiming connected host sessions', async (t) => {
  const client = await createRpcClient();
  t.after(() => client.close());
  const roles = [
    ['planner', '规划'],
    ['researcher', '研究'],
    ['implementer', '实施'],
    ['reviewer', '复审'],
    ['tester', '测试']
  ].map(([id, label], index) => ({ id, label, sessionId: `local-session-${index + 1}`, enabled: true }));
  const response = await client.request('tools/call', {
    name: 'assistant.runtime.team.save',
    arguments: { enabled: true, roles }
  });
  assert.equal(response.result.isError, false);
  const state = response.result.structuredContent.state;
  assert.equal(state.team.enabled.value, true);
  assert.equal(state.team.enabled.status, 'local-only');
  assert.equal(state.team.roles.length, 5);
  assert.equal(state.team.roles[0].sessionId.value, 'local-session-1');
  assert.equal(state.team.roles[0].availability.status, 'unavailable');
  assert.equal(state.team.currentSessionId.status, 'unavailable');
});

test('MCP retry recording uses evidence fields and leaves host handoff unconfirmed', async (t) => {
  const client = await createRpcClient({ seedSession: true });
  t.after(() => client.close());
  await client.request('tools/call', {
    name: 'assistant.runtime.monitor.start',
    arguments: { objective: '核验真实客户端交接', selectedSessionId: TEST_SESSION_ID }
  });
  let response;
  for (const evidence of ['第一次重试未见任务进展', '第二次重试仍无任务进展', '第三次重试结果仍然无效']) {
    response = await client.request('tools/call', {
      name: 'assistant.runtime.retry.record',
      arguments: { outcome: 'invalid', evidence }
    });
    assert.equal(response.result.isError, false);
  }
  const state = response.result.structuredContent.state;
  assert.equal(state.handoff.report.status, 'ready');
  assert.equal(state.handoff.report.verified, true);
  assert.equal(state.handoff.creation.status, 'unavailable');
  assert.equal(state.handoff.delivery.status, 'unavailable');
  assert.equal(state.handoff.reportDelivered, false);
});

test('MCP retry tool forwards attempt ID required by an adapter-confirmed submission', async () => {
  const attemptId = 'e3d1a6d0-8c9f-4c4d-b8fb-8b661c4e8123';
  const dispatched = [];
  const state = { task: { retryExecution: { attemptId, status: 'submitted' } } };
  const runtime = {
    async dispatch(action) {
      dispatched.push(action);
      return state;
    }
  };
  const retryTool = getRuntimeTools().find((item) => item.name === 'assistant.runtime.retry.record');
  assert.equal(retryTool.inputSchema.properties.attemptId.type, 'string');

  const response = await callRuntimeTool('assistant.runtime.retry.record', {
    outcome: 'progress',
    evidence: '桌面代理已回读对应续发后的有效结果',
    attemptId
  }, runtime);

  assert.equal(response.isError, false);
  assert.deepEqual(dispatched, [{
    type: 'retry.record',
    validProgress: true,
    evidence: '桌面代理已回读对应续发后的有效结果',
    source: 'user-provided-evidence',
    attemptId
  }]);
});

test('MCP retry progress evidence reaches the runtime and closes the matching submission', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'gca-mcp-retry-progress-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const runtime = new AssistantRuntime({
    dataDir,
    retryAdapter: {
      async submitRetry({ attemptId }) {
        return {
          status: 'submitted',
          source: 'test-cdp-user-message',
          evidence: `the client verified retry ${attemptId}`
        };
      }
    }
  });
  await runtime.initialize();
  await runtime.recordHostObservation({
    openSessionIds: [TEST_SESSION_ID]
  }, { source: 'test-visible-session' });
  await runtime.dispatch({
    type: 'task.start',
    objective: '测试 MCP 有效进展 evidence 数据链',
    selectedSessionId: TEST_SESSION_ID
  });
  await runtime.recordHostObservation({
    connection: true,
    sessionId: TEST_SESSION_ID,
    openSessionIds: [TEST_SESSION_ID],
    taskStatus: 'idle'
  }, { source: 'test-cdp' });
  await runtime.dispatch({
    type: 'retry.record',
    validProgress: false,
    reason: '有证据确认上次续发没有带来有效进展',
    source: 'user-provided-evidence'
  });
  const pending = await runtime.snapshot();
  const attemptId = pending.task.retryExecution.awaitingOutcomeAttemptId;
  assert.ok(attemptId);

  const response = await callRuntimeTool('assistant.runtime.retry.record', {
    outcome: 'progress',
    evidence: '用户核验当前任务已有明确有效进展并可继续完成',
    attemptId
  }, runtime);
  assert.equal(response.isError, false);
  assert.equal(response.structuredContent.state.task.retryExecution.status, 'idle');
  assert.equal(response.structuredContent.state.task.retryExecution.attempts[0].outcome, 'valid-progress');
});

test('MCP monitor start applies the optional objective in one runtime transition', async () => {
  const dispatched = [];
  const runtime = {
    async dispatch(action) {
      dispatched.push(action);
      return { task: { status: 'running', objective: action.objective } };
    }
  };
  const response = await callRuntimeTool('assistant.runtime.monitor.start', {
    objective: '同时启动巡检并保存目标',
    selectedSessionId: TEST_SESSION_ID
  }, runtime);

  assert.equal(response.isError, false);
  assert.deepEqual(dispatched, [{
    type: 'monitor.start',
    objective: '同时启动巡检并保存目标',
    selectedSessionId: TEST_SESSION_ID
  }]);
});

test('MCP task start archives a finished task and rejects replacement of an active task', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'gca-mcp-task-start-'));
  await seedVisibleSession(dataDir);
  const client = await createRpcClient({ dataDir });
  const runtime = new AssistantRuntime({ dataDir });
  await runtime.initialize();
  t.after(async () => {
    await client.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  const tool = getRuntimeTools().find((item) => item.name === 'assistant.runtime.task.start');
  assert.deepEqual(tool.inputSchema.required, ['objective', 'selectedSessionId']);
  assert.equal(tool.inputSchema.properties.objective.maxLength, 4000);
  assert.equal(tool.inputSchema.properties.selectedSessionId.minLength, 8);
  const started = await client.request('tools/call', {
    name: 'assistant.runtime.task.start',
    arguments: { objective: '第一项持续开发任务', selectedSessionId: TEST_SESSION_ID }
  });
  assert.equal(started.result.isError, false);
  const oldTaskId = started.result.structuredContent.state.task.taskId;

  const rejected = await client.request('tools/call', {
    name: 'assistant.runtime.task.start',
    arguments: { objective: '不能覆盖当前运行任务', selectedSessionId: TEST_SESSION_ID }
  });
  assert.equal(rejected.result.isError, true);

  await runtime.dispatch({ type: 'task.complete', confirmedBy: 'user' });
  const restarted = await client.request('tools/call', {
    name: 'assistant.runtime.task.start',
    arguments: { objective: '第二项独立开发任务', selectedSessionId: TEST_SESSION_ID }
  });
  assert.equal(restarted.result.isError, false);
  assert.equal(restarted.result.structuredContent.state.taskHistory.length, 1);
  assert.equal(restarted.result.structuredContent.state.taskHistory[0].task.taskId, oldTaskId);
  assert.equal(restarted.result.structuredContent.state.task.objective, '第二项独立开发任务');
});

test('MCP task start forwards explicit unresolved-operation review evidence', async () => {
  const dispatched = [];
  const runtime = {
    async dispatch(action) {
      dispatched.push(action);
      return { task: { status: 'running', objective: action.objective }, taskHistory: [] };
    }
  };
  const tool = getRuntimeTools().find((item) => item.name === 'assistant.runtime.task.start');
  assert.equal(tool.inputSchema.properties.acknowledgeUnresolvedOperations.type, 'boolean');
  assert.equal(tool.inputSchema.properties.reviewEvidence.minLength, 8);
  assert.equal(tool.inputSchema.allOf[0].then.required[0], 'reviewEvidence');
  const response = await callRuntimeTool('assistant.runtime.task.start', {
    objective: '人工核对后启动新的独立任务',
    selectedSessionId: TEST_SESSION_ID,
    acknowledgeUnresolvedOperations: true,
    reviewEvidence: '已经检查当前客户端的会话路由和消息状态'
  }, runtime);
  assert.equal(response.isError, false);
  assert.deepEqual(dispatched, [{
    type: 'task.start',
    objective: '人工核对后启动新的独立任务',
    selectedSessionId: TEST_SESSION_ID,
    acknowledgeUnresolvedOperations: true,
    reviewEvidence: '已经检查当前客户端的会话路由和消息状态'
  }]);
});

test('MCP progress schema and runtime reject empty evidence or empty item lists', async (t) => {
  const client = await createRpcClient();
  t.after(() => client.close());
  const progressTool = getRuntimeTools().find((item) => item.name === 'assistant.runtime.progress.set');
  assert.equal(progressTool.inputSchema.properties.evidence.minLength, 8);
  assert.equal(progressTool.inputSchema.anyOf.length, 2);
  assert.equal(progressTool.inputSchema.anyOf[0].properties.completedItems.minItems, 1);
  assert.equal(progressTool.inputSchema.anyOf[1].properties.pendingItems.minItems, 1);

  for (const arguments_ of [
    { completedItems: [], pendingItems: [], evidence: '' },
    { completedItems: [], pendingItems: [], evidence: '这段依据足够长' },
    { completedItems: ['已验证一项'], pendingItems: [], evidence: '短' }
  ]) {
    const response = await client.request('tools/call', {
      name: 'assistant.runtime.progress.set',
      arguments: arguments_
    });
    assert.equal(response.result.isError, true);
  }
  const status = await client.request('tools/call', { name: 'assistant.runtime.status', arguments: {} });
  assert.equal(status.result.structuredContent.state.task.progress.status, 'unavailable');
});

test('MCP progress record is labelled user-provided and reported with its provenance', async (t) => {
  const client = await createRpcClient();
  t.after(() => client.close());
  const response = await client.request('tools/call', {
    name: 'assistant.runtime.progress.set',
    arguments: {
      completedItems: ['校验安装包哈希'],
      pendingItems: ['执行客户端 GUI 验收'],
      evidence: '哈希与源 ZIP 一致，GUI 验收尚未运行'
    }
  });
  assert.equal(response.result.isError, false);
  assert.equal(response.result.structuredContent.state.task.progress.status, 'user-provided');
  assert.deepEqual(response.result.structuredContent.state.task.progress.completedItems, ['校验安装包哈希']);
  assert.deepEqual(response.result.structuredContent.state.task.progress.pendingItems, ['执行客户端 GUI 验收']);
});

test('MCP status exposes the dynamic closed-loop report after progress evidence', async (t) => {
  const client = await createRpcClient({ seedSession: true });
  t.after(() => client.close());
  const started = await client.request('tools/call', {
    name: 'assistant.runtime.task.start',
    arguments: { objective: '验证自动闭环和动态报告', selectedSessionId: TEST_SESSION_ID }
  });
  assert.equal(started.result.isError, false);
  const progress = await client.request('tools/call', {
    name: 'assistant.runtime.progress.set',
    arguments: {
      completedItems: ['核对选定会话巡检状态'],
      pendingItems: ['等待中断证据并按条件续发'],
      evidence: 'MCP 入口已记录当前闭环阶段和下一步动作'
    }
  });
  assert.equal(progress.result.isError, false);
  const report = progress.result.structuredContent.state.task.dynamicReport;
  assert.equal(report.taskId, started.result.structuredContent.state.task.taskId);
  assert.equal(report.selectedSessionId, TEST_SESSION_ID);
  assert.equal(report.completedItems[0].item, '核对选定会话巡检状态');
  assert.equal(report.completedItems[0].source, 'user-provided-progress');
  assert.equal(report.pendingItems[0].item, '等待中断证据并按条件续发');
  assert.match(report.nextAction, /巡检|续发|等待/);

  const status = await client.request('tools/call', {
    name: 'assistant.runtime.status',
    arguments: {}
  });
  const statusReport = status.result.structuredContent.state.task.dynamicReport;
  assert.deepEqual(statusReport.completedItems, report.completedItems);
  assert.deepEqual(statusReport.pendingItems, report.pendingItems);
  assert.equal(statusReport.handoff.reportDelivered, false);
});

test('MCP prior valid report is persisted with provenance and appears in a generated handoff', async (t) => {
  const client = await createRpcClient({ seedSession: true });
  t.after(() => client.close());
  const priorReport = '上一会话有效报告：源码审查与工具状态对齐已完成。尚未完成目标 ChatGPT GUI 实机验收，需要确认新对话路由和报告用户消息回执。';
  const saved = await client.request('tools/call', {
    name: 'assistant.runtime.report.set',
    arguments: { content: priorReport, evidence: '用户提供上一会话已完成事项及未完成验收记录' }
  });
  assert.equal(saved.result.isError, false);
  assert.equal(saved.result.structuredContent.state.task.validReport.status, 'user-provided');
  await client.request('tools/call', {
    name: 'assistant.runtime.monitor.start',
    arguments: { objective: '继续完成 ChatGPT 客户端 GUI 验收', selectedSessionId: TEST_SESSION_ID }
  });
  let response;
  for (const evidence of ['第一次重试未见可核验的 GUI 状态进展', '第二次重试仍没有新会话路由证据', '第三次重试仍无报告送达回执']) {
    response = await client.request('tools/call', {
      name: 'assistant.runtime.retry.record',
      arguments: { outcome: 'invalid', evidence }
    });
  }
  assert.equal(response.result.isError, false);
  assert.ok(response.result.structuredContent.state.handoff.report.content.includes(priorReport));
  assert.match(response.result.structuredContent.state.handoff.report.content, /上一会话有效报告：/);
});

test('Windows MCP batch launcher starts the packaged stdio server', async (t) => {
  if (process.platform !== 'win32') return t.skip('Windows batch launcher test requires Windows');
  const client = await createRpcClient({ packaged: true });
  t.after(() => client.close());
  const init = await client.request('initialize', { protocolVersion: '2025-11-25' });
  assert.equal(init.result.serverInfo.version, '0.4.4');
  const status = await client.request('tools/call', { name: 'assistant.runtime.status', arguments: {} });
  assert.equal(status.result.isError, false);
});

test('MCP and independent runtime processes share monitor and team writes without record loss', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'gca-cross-process-'));
  await seedVisibleSession(dataDir);
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const client = await createRpcClient({ packaged: process.platform === 'win32', dataDir });
  t.after(() => client.close());
  const started = await client.request('tools/call', {
    name: 'assistant.runtime.monitor.start',
    arguments: { objective: '验证 MCP 与桌面进程共享同一运行状态', selectedSessionId: TEST_SESSION_ID }
  });
  assert.equal(started.result.structuredContent.state.task.status, 'running');

  const workers = Array.from({ length: 3 }, () => new Promise((resolve, reject) => {
    const worker = spawn(process.execPath, [path.join(root, 'tests/runtime-worker.mjs'), dataDir, '20'], { stdio: 'ignore' });
    worker.once('error', reject);
    worker.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`Runtime worker exited with ${code}`)));
  }));
  await Promise.all(workers);

  const status = await client.request('tools/call', { name: 'assistant.runtime.status', arguments: {} });
  assert.equal(status.result.isError, false);
  assert.equal(status.result.structuredContent.state.task.status, 'running');
  assert.equal(status.result.structuredContent.state.task.objective, '验证 MCP 与桌面进程共享同一运行状态');
  assert.equal(status.result.structuredContent.state.team.totalRecords, 60);
  assert.equal(status.result.structuredContent.state.team.records.length, 30);
});
