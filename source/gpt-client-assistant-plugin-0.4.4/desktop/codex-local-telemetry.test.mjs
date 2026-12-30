import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { buildThreadSelectionQuery, createCodexLocalTelemetry, parseCodexUsageLines } from "./codex-local-telemetry.mjs";

function record(type, payload, extra = {}) {
  return JSON.stringify({ type, payload, ...extra });
}

function validDesktopRollout(threadId) {
  return [
    record("session_meta", { id: threadId, originator: "Codex Desktop" }),
    record("token_usage_record", {
      turn_id: "turn-1",
      thread_token_usage: { input_tokens: 60, cached_input_tokens: 30, output_tokens: 100, total_tokens: 160 },
      usage: { input_tokens: 60, cached_input_tokens: 30, output_tokens: 100, total_tokens: 160 }
    }),
    record("event_msg", { type: "task_started", turn_id: "turn-2", model_context_window: 100_000 }),
    record("event_msg", { type: "item_completed", turn_id: "turn-2", item: { type: "Reasoning", raw_content: "PRIVATE_REVIEW_BODY" }, started_at_ms: 1_000, completed_at_ms: 2_500 }),
    record("event_msg", { type: "item_completed", turn_id: "turn-2", item: { type: "AgentMessage", summary_text: "PRIVATE_ASSISTANT_BODY" }, started_at_ms: 2_500, completed_at_ms: 4_000 }),
    record("token_usage_record", {
      turn_id: "turn-2",
      thread_token_usage: { input_tokens: 110, cached_input_tokens: 80, output_tokens: 150, total_tokens: 260 },
      turn_token_usage: { input_tokens: 50, cached_input_tokens: 50, output_tokens: 50, total_tokens: 100 },
      usage: { input_tokens: 50, cached_input_tokens: 50, output_tokens: 50, total_tokens: 100 }
    }),
    record("event_msg", { type: "task_complete", turn_id: "turn-2" })
  ];
}

test("thread selection adapts to schema variants and scans a wider bounded candidate window", () => {
  const modern = buildThreadSelectionQuery(["id", "rollout_path", "tokens_used", "archived", "attached_thread_parent_id", "recency_at_ms"]);
  assert.match(modern, /archived = 0/);
  assert.match(modern, /attached_thread_parent_id IS NULL/);
  assert.match(modern, /ORDER BY recency_at_ms DESC LIMIT 200$/);
  const older = buildThreadSelectionQuery(["id", "updated_at_ms"]);
  assert.match(older, /NULL AS rollout_path/);
  assert.match(older, /NULL AS tokens_used/);
  assert.doesNotMatch(older, /archived/);
  assert.match(older, /ORDER BY updated_at_ms DESC LIMIT 200$/);
  const exact = buildThreadSelectionQuery(
    ["id", "rollout_path", "tokens_used", "archived", "attached_thread_parent_id", "recency_at_ms"],
    { selectedThreadId: "thread-exact" }
  );
  assert.match(exact, /id = \?/);
  assert.match(exact, /LIMIT 1$/);
  assert.equal(buildThreadSelectionQuery(["rollout_path", "tokens_used"]), null);
});

test("local telemetry tolerates an older SQLite schema and never invents zero token usage", async (t) => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "gca-local-telemetry-schema-"));
  const databasePath = path.join(temporaryDirectory, "state.sqlite");
  const database = new DatabaseSync(databasePath);
  database.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, updated_at_ms INTEGER NOT NULL)");
  database.prepare("INSERT INTO threads (id, updated_at_ms) VALUES (?, ?)").run("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", 10);
  database.close();

  const telemetry = createCodexLocalTelemetry({ home: temporaryDirectory, stateDatabasePath: databasePath, sessionsRoot: path.join(temporaryDirectory, "sessions") });
  t.after(() => telemetry.close());
  t.after(() => rm(temporaryDirectory, { recursive: true, force: true }));
  const snapshot = await telemetry.snapshot();
  assert.equal(snapshot.threadId, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(snapshot.metrics.tokenUsage, null);
  assert.equal(snapshot.detail, "ROLLOUT_PATH_UNAVAILABLE");
});

test("rollout metrics derive cumulative tokens cache ratio TPS and context without exposing records", () => {
  const threadId = "11111111-2222-4333-8444-555555555555";
  const result = parseCodexUsageLines(validDesktopRollout(threadId), { threadId });
  assert.equal(result.threadId, threadId);
  assert.equal(result.confidence, "test");
  assert.equal(result.metrics.tokenUsage, 260);
  assert.equal(result.metrics.cacheHitRate, 80 / 110 * 100);
  assert.equal(result.metrics.tokensPerSecond, 50 / 3);
  assert.equal(result.metrics.contextUsage, 100 / 100_000 * 100);
  assert.equal(result.metrics.rounds, null);
  assert.equal(result.metrics.steps, null);
  assert.equal(Object.hasOwn(result, "records"), false);
  assert.equal(JSON.stringify(result).includes("PRIVATE_"), false);
});

test("rollout ignores late usage and timing records from an earlier turn", () => {
  const threadId = "11111111-2222-4333-8444-555555555555";
  const lines = [
    record("session_meta", { id: threadId, originator: "Codex Desktop" }),
    record("event_msg", { type: "task_started", turn_id: "turn-1", model_context_window: 100_000 }),
    record("event_msg", { type: "item_completed", turn_id: "turn-1", item: { type: "Reasoning" }, started_at_ms: 1_000, completed_at_ms: 3_000 }),
    record("token_usage_record", {
      turn_id: "turn-1",
      thread_token_usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 100, total_tokens: 200 }
    }),
    record("event_msg", { type: "task_complete", turn_id: "turn-1" }),
    record("event_msg", { type: "task_started", turn_id: "turn-2", model_context_window: 100_000 }),
    record("token_usage_record", {
      turn_id: "turn-1",
      thread_token_usage: { input_tokens: 900, cached_input_tokens: 900, output_tokens: 900, total_tokens: 1_800 }
    }),
    record("event_msg", { type: "item_completed", turn_id: "turn-1", item: { type: "Reasoning" }, started_at_ms: 2_000, completed_at_ms: 10_000 }),
    record("event_msg", { type: "item_completed", turn_id: "turn-2", item: { type: "AgentMessage" }, started_at_ms: 4_000, completed_at_ms: 6_000 }),
    record("token_usage_record", {
      turn_id: "turn-2",
      thread_token_usage: { input_tokens: 150, cached_input_tokens: 100, output_tokens: 150, total_tokens: 300 },
      turn_token_usage: { input_tokens: 50, cached_input_tokens: 40, output_tokens: 50, total_tokens: 100 },
      usage: { input_tokens: 50, cached_input_tokens: 40, output_tokens: 50, total_tokens: 100 }
    }),
    record("event_msg", { type: "task_complete", turn_id: "turn-2" })
  ];
  const result = parseCodexUsageLines(lines, { threadId });
  assert.equal(result.metrics.tokenUsage, 300);
  assert.equal(result.metrics.tokensPerSecond, 25);
});

test("an empty current turn clears the completed TPS from the previous turn", () => {
  const threadId = "11111111-2222-4333-8444-555555555555";
  const lines = [
    record("session_meta", { id: threadId, originator: "Codex Desktop" }),
    record("event_msg", { type: "task_started", turn_id: "turn-1", model_context_window: 100_000 }),
    record("event_msg", { type: "item_completed", turn_id: "turn-1", item: { type: "Reasoning" }, started_at_ms: 1_000, completed_at_ms: 2_000 }),
    record("token_usage_record", {
      turn_id: "turn-1",
      thread_token_usage: { input_tokens: 100, cached_input_tokens: 50, output_tokens: 20, total_tokens: 120 },
      usage: { input_tokens: 100, cached_input_tokens: 50, output_tokens: 20, total_tokens: 120 }
    }),
    record("event_msg", { type: "task_complete", turn_id: "turn-1" }),
    record("event_msg", { type: "task_started", turn_id: "turn-2", model_context_window: 100_000 }),
    record("event_msg", { type: "task_complete", turn_id: "turn-2" })
  ];
  const result = parseCodexUsageLines(lines, { threadId });
  assert.equal(result.metrics.tokensPerSecond, null);
});

test("rollout fallback rejects a non-Desktop root or mismatched thread identity", () => {
  const threadId = "11111111-2222-4333-8444-555555555555";
  const lines = validDesktopRollout(threadId);
  const nonDesktop = [...lines];
  nonDesktop[0] = record("session_meta", { id: threadId, originator: "codex exec" });
  assert.equal(parseCodexUsageLines(nonDesktop, { threadId }), null);
  assert.equal(parseCodexUsageLines(lines, { threadId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }), null);
});

test("SQLite recent-thread fallback reads only a matching Desktop rollout and labels identity unconfirmed", async (t) => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "gca-local-telemetry-"));
  const home = path.join(temporaryDirectory, ".codex");
  const sessionsRoot = path.join(home, "sessions");
  const rolloutDirectory = path.join(sessionsRoot, "2026", "12", "24");
  await mkdir(rolloutDirectory, { recursive: true });
  const threadId = "11111111-2222-4333-8444-555555555555";
  const rolloutPath = path.join(rolloutDirectory, `rollout-2026-12-24T10-00-00-${threadId}.jsonl`);
  await writeFile(rolloutPath, `${validDesktopRollout(threadId).join("\n")}\n`, "utf8");
  const databasePath = path.join(home, "state_5.sqlite");
  const database = new DatabaseSync(databasePath);
  database.exec(`CREATE TABLE threads (
    id TEXT PRIMARY KEY,
    rollout_path TEXT NOT NULL,
    tokens_used INTEGER NOT NULL,
    archived INTEGER NOT NULL,
    recency_at_ms INTEGER NOT NULL
  )`);
  database.prepare("INSERT INTO threads (id, rollout_path, tokens_used, archived, recency_at_ms) VALUES (?, ?, ?, ?, ?)")
    .run(threadId, rolloutPath, 42, 0, 900);
  database.close();

  const telemetry = createCodexLocalTelemetry({ home, stateDatabasePath: databasePath, sessionsRoot, now: () => 1_000 });
  t.after(async () => {
    telemetry.close();
    await rm(temporaryDirectory, { recursive: true, force: true });
  });
  const first = await telemetry.snapshot();
  assert.equal(first.threadId, threadId);
  assert.equal(first.confidence, "recent-thread-unconfirmed");
  assert.equal(first.source, "rollout-jsonl");
  assert.equal(first.metrics.tokenUsage, 260);
  assert.equal(first.metrics.cacheHitRate, 80 / 110 * 100);
  assert.equal(first.metrics.tokensPerSecond, 50 / 3);
  assert.equal(first.metrics.contextUsage, 0.1);
});

test("SQLite fallback skips a newer child rollout and selects an older root conversation", async (t) => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "gca-local-telemetry-child-"));
  const home = path.join(temporaryDirectory, ".codex");
  const sessionsRoot = path.join(home, "sessions");
  const rolloutDirectory = path.join(sessionsRoot, "2026", "12", "24");
  await mkdir(rolloutDirectory, { recursive: true });
  const rootId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const childId = "11111111-2222-4333-8444-555555555555";
  const rootPath = path.join(rolloutDirectory, `rollout-root-${rootId}.jsonl`);
  const childPath = path.join(rolloutDirectory, `rollout-child-${childId}.jsonl`);
  await writeFile(rootPath, `${validDesktopRollout(rootId).join("\n")}\n`, "utf8");
  const childLines = validDesktopRollout(childId);
  childLines[0] = record("session_meta", { id: childId, originator: "Codex Desktop", parent_thread_id: rootId });
  childLines[1] = record("token_usage_record", {
    turn_id: "child-turn",
    thread_token_usage: { input_tokens: 90, cached_input_tokens: 90, output_tokens: 900_000, total_tokens: 900_090 }
  });
  await writeFile(childPath, `${childLines.join("\n")}\n`, "utf8");

  const databasePath = path.join(home, "state_5.sqlite");
  const database = new DatabaseSync(databasePath);
  database.exec(`CREATE TABLE threads (
    id TEXT PRIMARY KEY,
    rollout_path TEXT NOT NULL,
    tokens_used INTEGER NOT NULL,
    archived INTEGER NOT NULL,
    recency_at_ms INTEGER NOT NULL,
    attached_thread_parent_id TEXT
  )`);
  const insert = database.prepare("INSERT INTO threads (id, rollout_path, tokens_used, archived, recency_at_ms, attached_thread_parent_id) VALUES (?, ?, ?, ?, ?, ?)");
  insert.run(childId, childPath, 900_090, 0, 200, null);
  insert.run(rootId, rootPath, 260, 0, 100, null);
  database.close();

  const telemetry = createCodexLocalTelemetry({ home, stateDatabasePath: databasePath, sessionsRoot, now: () => 1_000 });
  t.after(async () => {
    telemetry.close();
    await rm(temporaryDirectory, { recursive: true, force: true });
  });
  const mismatchedSelection = await telemetry.snapshot({ selectedThreadId: childId });
  assert.equal(mismatchedSelection.threadId, childId);
  assert.equal(mismatchedSelection.confidence, "unavailable");
  assert.equal(mismatchedSelection.detail, "SELECTED_THREAD_NOT_FOUND");

  const snapshot = await telemetry.snapshot({ selectedThreadId: rootId });
  assert.equal(snapshot.threadId, rootId);
  assert.equal(snapshot.metrics.tokenUsage, 260);
  assert.equal(snapshot.confidence, "selected-thread-matched");
});

test("incremental rollout append retains an incomplete JSON record between reads", async (t) => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "gca-local-telemetry-append-"));
  const home = path.join(temporaryDirectory, ".codex");
  const sessionsRoot = path.join(home, "sessions");
  const rolloutDirectory = path.join(sessionsRoot, "2026", "12", "24");
  await mkdir(rolloutDirectory, { recursive: true });
  const threadId = "11111111-2222-4333-8444-555555555555";
  const rolloutPath = path.join(rolloutDirectory, `rollout-2026-12-24T10-00-00-${threadId}.jsonl`);
  await writeFile(rolloutPath, `${validDesktopRollout(threadId).join("\n")}\n`, "utf8");
  const databasePath = path.join(home, "state_5.sqlite");
  const database = new DatabaseSync(databasePath);
  database.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, tokens_used INTEGER NOT NULL, archived INTEGER NOT NULL, recency_at_ms INTEGER NOT NULL)");
  database.prepare("INSERT INTO threads (id, rollout_path, tokens_used, archived, recency_at_ms) VALUES (?, ?, ?, ?, ?)")
    .run(threadId, rolloutPath, 260, 0, 900);
  database.close();

  const telemetry = createCodexLocalTelemetry({ home, stateDatabasePath: databasePath, sessionsRoot, now: () => 1_000 });
  t.after(async () => {
    telemetry.close();
    await rm(temporaryDirectory, { recursive: true, force: true });
  });
  const initial = await telemetry.snapshot();
  const nextLine = record("event_msg", {
    type: "token_count",
    info: {
      total_token_usage: { input_tokens: 150, cached_input_tokens: 120, output_tokens: 200, total_tokens: 350 },
      last_token_usage: { input_tokens: 150, cached_input_tokens: 120, output_tokens: 200, total_tokens: 350 },
      model_context_window: 100_000
    }
  });
  const split = Math.floor(nextLine.length / 2);
  await writeFile(rolloutPath, `${nextLine.slice(0, split)}`, { flag: "a", encoding: "utf8" });
  const partial = await telemetry.snapshot();
  assert.equal(partial.metrics.tokenUsage, initial.metrics.tokenUsage);
  await writeFile(rolloutPath, `${nextLine.slice(split)}\n`, { flag: "a", encoding: "utf8" });
  const complete = await telemetry.snapshot();
  assert.equal(complete.metrics.tokenUsage, 350);
  assert.equal(complete.metrics.cacheHitRate, 120 / 150 * 100);
});

test("missing local database yields unavailable telemetry", async (t) => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "gca-local-telemetry-missing-"));
  t.after(() => rm(temporaryDirectory, { recursive: true, force: true }));
  const telemetry = createCodexLocalTelemetry({
    home: temporaryDirectory,
    stateDatabasePath: path.join(temporaryDirectory, "missing.sqlite"),
    sessionsRoot: path.join(temporaryDirectory, "sessions")
  });
  t.after(() => telemetry.close());
  const snapshot = await telemetry.snapshot();
  assert.equal(snapshot.threadId, null);
  assert.equal(snapshot.confidence, "unavailable");
  assert.equal(snapshot.metrics.tokenUsage, null);
  assert.equal(snapshot.metrics.cacheHitRate, null);
  assert.equal(snapshot.metrics.tokensPerSecond, null);
});
