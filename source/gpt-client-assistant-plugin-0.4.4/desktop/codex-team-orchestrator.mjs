import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { buildTeamRolePrompt } from "./team-dispatch-prompts.mjs";

const ROLE_GROUPS = Object.freeze([
  ["planner", "researcher"],
  ["implementer"],
  ["reviewer", "tester"]
]);
const ROLE_FILES = Object.freeze({
  planner: "planner.md",
  researcher: "researcher.md",
  implementer: "implementer.md",
  reviewer: "reviewer.md",
  tester: "tester.md"
});

function safeSummary(value, limit = 1800) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

function normalizeRoles(roles) {
  if (!Array.isArray(roles)) throw new TypeError("A list of enabled team roles is required");
  const selected = [...new Set(roles.map((role) => typeof role === "string" ? role : role?.id))];
  const supported = selected.filter((role) => Object.hasOwn(ROLE_FILES, role));
  if (!supported.length || supported.length !== selected.length) throw new TypeError("At least one supported team role is required");
  return supported;
}

export class CodexTeamOrchestrator {
  constructor({
    appServer,
    onRoleStarted = async () => {},
    onRoleCompleted = async () => {},
    onRoleFailed = async () => {},
    onRoleUnverified = async () => {},
    onRoleBlocked = async () => {},
    onBatchCompleted = async () => {},
    now = Date.now
  } = {}) {
    if (!appServer || typeof appServer.startRoleTurn !== "function") {
      throw new TypeError("A connected Codex App Server client is required");
    }
    this.appServer = appServer;
    this.callbacks = { onRoleStarted, onRoleCompleted, onRoleFailed, onRoleUnverified, onRoleBlocked, onBatchCompleted };
    this.now = now;
    this.batches = new Map();
  }

  async #persistCheckpoint(state) {
    const write = async () => {
      const checkpoint = {
        schemaVersion: 1,
        batchId: state.batchId,
        roles: state.roles,
        objective: state.objective,
        outputDirectory: state.outputDirectory,
        batchDirectory: state.batchDirectory,
        workingDirectory: state.workingDirectory,
        materialsAndPaths: state.materialsAndPaths,
        status: state.status,
        startedAt: state.startedAt,
        completedAt: state.completedAt,
        roleResults: state.roleResults,
        error: state.error || null,
        updatedAt: new Date(this.now()).toISOString()
      };
      const temporaryPath = `${state.checkpointPath}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporaryPath, `${JSON.stringify(checkpoint, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
        await rename(temporaryPath, state.checkpointPath);
        state.checkpointStatus = "saved";
        state.checkpointError = null;
        return true;
      } catch (error) {
        await rm(temporaryPath, { force: true }).catch(() => {});
        state.checkpointStatus = "failed";
        state.checkpointError = safeSummary(error?.message || error);
        return false;
      }
    };
    const pending = (state.checkpointWritePromise || Promise.resolve()).then(write, write);
    state.checkpointWritePromise = pending;
    return pending;
  }

  async #notify(callbackName, payload, roleId = null) {
    try {
      await this.callbacks[callbackName](payload);
      return null;
    } catch (error) {
      const warning = safeSummary(error?.message || error);
      const state = typeof payload?.batchId === "string" ? this.batches.get(payload.batchId) : null;
      if (roleId && state?.roleResults?.[roleId]) {
        state.roleResults[roleId] = { ...state.roleResults[roleId], trackingWarning: warning };
      } else if (state) {
        state.trackingWarning = warning;
      }
      return warning;
    }
  }

  async startBatch({
    batchId,
    roles,
    objective,
    outputDirectory,
    workingDirectory = null,
    materialsAndPaths = [],
    dynamicReport = null,
    model = null
  } = {}) {
    if (typeof batchId !== "string" || !/^[a-z\d_-]{8,}$/i.test(batchId)) throw new TypeError("A valid team batch ID is required");
    if (this.batches.has(batchId)) throw new Error("This team batch is already active or recorded");
    if (typeof objective !== "string" || objective.trim().length < 8 || objective.trim().length > 4000) throw new TypeError("A team objective between 8 and 4000 characters is required");
    if (typeof outputDirectory !== "string" || !path.isAbsolute(outputDirectory)) throw new TypeError("An absolute team output directory is required");

    const selectedRoles = normalizeRoles(roles);
    const projectDirectory = typeof workingDirectory === "string" && workingDirectory.trim()
      ? path.resolve(workingDirectory.trim())
      : outputDirectory;
    if (selectedRoles.includes("implementer") && (!workingDirectory || !path.isAbsolute(workingDirectory))) {
      throw new TypeError("The implementer role requires an explicit absolute project working directory");
    }
    const batchDirectory = path.join(outputDirectory, batchId);
    await mkdir(outputDirectory, { recursive: true });
    await mkdir(batchDirectory, { recursive: false });

    const state = {
      batchId,
      roles: selectedRoles,
      objective: objective.trim(),
      outputDirectory,
      batchDirectory,
      workingDirectory: projectDirectory,
      materialsAndPaths: Array.isArray(materialsAndPaths) ? materialsAndPaths.filter((item) => typeof item === "string").slice(0, 80) : [],
      dynamicReport,
      model,
      status: "running",
      startedAt: new Date(this.now()).toISOString(),
      completedAt: null,
      roleResults: {},
      completion: null,
      checkpointPath: path.join(batchDirectory, "batch-state.json"),
      checkpointStatus: "pending",
      checkpointError: null
    };
    this.batches.set(batchId, state);
    await this.#persistCheckpoint(state);

    const groups = ROLE_GROUPS.map((group) => group.filter((role) => selectedRoles.includes(role))).filter((group) => group.length);
    const firstStage = await this.#launchStage(state, groups[0]);
    if (firstStage.started.length === 0) {
      state.status = firstStage.failed.some((item) => item.unverified) ? "unverified" : "failed";
      for (const roleId of groups.slice(1).flat()) {
        state.roleResults[roleId] = { roleId, status: "blocked", error: "首阶段没有可确认的执行线程，后续依赖阶段已阻止。" };
        await this.#notify("onRoleBlocked", { batchId: state.batchId, roleId, reason: state.roleResults[roleId].error }, roleId);
      }
      state.completedAt = new Date(this.now()).toISOString();
      await this.#persistCheckpoint(state);
      await this.#notify("onBatchCompleted", this.#publicBatch(state));
      await this.#persistCheckpoint(state);
      return this.#publicBatch(state);
    }

    state.completion = this.#continuePipeline(state, firstStage, groups.slice(1));
    state.completion.catch(async (error) => {
      state.status = "failed";
      state.error = safeSummary(error?.message || error);
      state.completedAt = new Date(this.now()).toISOString();
      await this.#persistCheckpoint(state);
      await this.#notify("onBatchCompleted", this.#publicBatch(state));
      await this.#persistCheckpoint(state);
    });
    return this.#publicBatch(state);
  }

  async #launchStage(state, roleIds) {
    const outcomes = await Promise.all(roleIds.map(async (roleId) => {
      const prompt = buildTeamRolePrompt({
        roleId,
        batchId: state.batchId,
        objective: state.objective,
        originalSessionId: "Codex App Server managed team batch",
        outputDirectory: state.outputDirectory,
        materialsAndPaths: state.materialsAndPaths,
        dynamicReport: state.dynamicReport
      });
      const scopedPrompt = `${prompt}\n\n## 本批次执行边界\n本角色运行于独立 Codex App Server 线程。工作目录：${state.workingDirectory}\n本批次产物目录：${state.batchDirectory}\n${roleId === "implementer"
        ? "你可以在工作目录中修改实现文件，并且只能在工作目录和本批次产物目录中写入。"
        : "你不得修改项目源码；只允许在本批次产物目录中写入自己的报告。"}\n完成后必须在当前线程返回完整角色报告、修改清单或验证证据。不得声称已完成未执行的工作。`;
      let run;
      try {
        run = await this.appServer.startRoleTurn({
          roleId,
          prompt: scopedPrompt,
          cwd: state.workingDirectory,
          writableRoots: roleId === "implementer"
            ? [state.workingDirectory, state.batchDirectory]
            : [state.batchDirectory],
          model: state.model
        });
      } catch (error) {
        const detail = safeSummary(error?.message || error);
        const unverified = error?.threadCreated === true
          || error?.creationUnverified === true
          || error?.code === "APP_SERVER_DISCONNECTED"
          || error?.code === "APP_SERVER_REQUEST_TIMEOUT";
        state.roleResults[roleId] = {
          roleId,
          status: unverified ? "unverified" : "failed",
          threadId: typeof error?.threadId === "string" ? error.threadId : null,
          sessionId: typeof error?.sessionId === "string" ? error.sessionId : null,
          error: detail,
          completedAt: new Date(this.now()).toISOString()
        };
        await this.#persistCheckpoint(state);
        const callbackName = unverified ? "onRoleUnverified" : "onRoleFailed";
        await this.#notify(callbackName, { batchId: state.batchId, roleId, run: null, error: detail, errorObject: error, phase: "start" }, roleId);
        return { roleId, run: null, error: detail, unverified };
      }
      // A callback/persistence error must never be misclassified as a failed
      // thread creation: the host has already returned real thread/turn IDs.
      state.roleResults[roleId] = { roleId, status: "running", threadId: run.threadId, turnId: run.turnId, sessionId: run.sessionId, startedAt: run.startedAt };
      await this.#persistCheckpoint(state);
      await this.#notify("onRoleStarted", { batchId: state.batchId, roleId, run }, roleId);
      return { roleId, run, error: null };
    }));
    await this.#persistCheckpoint(state);
    return {
      started: outcomes.filter((item) => item.run),
      failed: outcomes.filter((item) => !item.run)
    };
  }

  async #waitStage(state, stage) {
    const results = await Promise.all(stage.started.map(async ({ roleId, run }) => {
      try {
        const result = await run.waitForCompletion();
        const roleFile = path.join(state.batchDirectory, ROLE_FILES[roleId]);
        let resultFile = null;
        const resultText = safeSummary(result.resultText, 60_000);
        let reportWriteError = null;
        if (resultText) {
          try {
            await writeFile(roleFile, `# ${roleId} 执行报告\n\n批次：${state.batchId}\n线程：${run.threadId}\n轮次：${run.turnId}\n状态：${result.status}\n\n${resultText}\n`, { encoding: "utf8", mode: 0o600, flag: "w" });
            resultFile = roleFile;
          } catch (error) {
            reportWriteError = safeSummary(error?.message || error);
          }
        }
        const succeeded = result.status === "completed" && !result.error;
        const summary = resultText ? resultText.slice(0, 1800) : "宿主确认 turn 已完成，但未观察到可保存的最终 agentMessage。";
        state.roleResults[roleId] = {
          roleId,
          status: succeeded ? "completed" : result.status === "interrupted" ? "interrupted" : "failed",
          threadId: run.threadId,
          turnId: run.turnId,
          sessionId: run.sessionId,
          resultFile,
          resultSummary: summary,
          reportWriteError,
          error: result.error || (succeeded ? null : `Codex turn 状态：${result.status}`),
          completedAt: result.completedAt
        };
        if (succeeded) {
          await this.#notify("onRoleCompleted", { batchId: state.batchId, roleId, run, result, resultFile }, roleId);
        } else {
          await this.#notify("onRoleFailed", { batchId: state.batchId, roleId, run, error: state.roleResults[roleId].error, phase: "execution", result }, roleId);
        }
        await this.#persistCheckpoint(state);
        return state.roleResults[roleId];
      } catch (error) {
        const detail = safeSummary(error?.message || error);
        const unverified = error?.code === "APP_SERVER_DISCONNECTED" || error?.code === "APP_SERVER_TURN_TIMEOUT";
        state.roleResults[roleId] = {
          roleId,
          status: unverified ? "unverified" : "failed",
          threadId: run.threadId,
          turnId: run.turnId,
          sessionId: run.sessionId,
          error: detail,
          completedAt: new Date(this.now()).toISOString()
        };
        await this.#notify(unverified ? "onRoleUnverified" : "onRoleFailed", { batchId: state.batchId, roleId, run, error: detail, phase: "wait", errorObject: error }, roleId);
        await this.#persistCheckpoint(state);
        return state.roleResults[roleId];
      }
    }));
    return results;
  }

  async #continuePipeline(state, currentStage, remainingGroups) {
    let stage = currentStage;
    while (true) {
      const results = await this.#waitStage(state, stage);
      const stageFailed = stage.failed.length > 0 || results.some((item) => item.status !== "completed" || item.reportWriteError);
      if (stageFailed) {
        for (const roleId of remainingGroups.flat()) {
          state.roleResults[roleId] = { roleId, status: "blocked", error: "前置阶段未全部成功完成，阶段门控阻止本角色启动。" };
          await this.#notify("onRoleBlocked", { batchId: state.batchId, roleId, reason: state.roleResults[roleId].error }, roleId);
        }
        const hasUnverified = results.some((item) => item.status === "unverified")
          || stage.failed.some((item) => item.unverified);
        state.status = hasUnverified ? "unverified" : "failed";
        const hasArtifactFailure = results.some((item) => Boolean(item.reportWriteError));
        state.error = hasUnverified
          ? "一个或多个角色的执行结果无法核验；后续依赖阶段已阻止，禁止自动重试以避免重复执行。"
          : hasArtifactFailure
            ? "角色轮次已完成，但报告归档失败；后续依赖阶段已阻止。"
            : "一个或多个角色启动或执行失败；后续依赖阶段已阻止。";
        break;
      }
      if (!remainingGroups.length) {
        state.status = "completed";
        break;
      }
      const [nextGroup, ...rest] = remainingGroups;
      stage = await this.#launchStage(state, nextGroup);
      remainingGroups = rest;
      if (!stage.started.length) {
        for (const roleId of remainingGroups.flat()) {
          state.roleResults[roleId] = { roleId, status: "blocked", error: "当前阶段没有任何角色成功启动。" };
          await this.#notify("onRoleBlocked", { batchId: state.batchId, roleId, reason: state.roleResults[roleId].error }, roleId);
        }
        state.status = stage.failed.some((item) => item.unverified) ? "unverified" : "failed";
        state.error = state.status === "unverified"
          ? "当前阶段启动回执无法核验；后续阶段已阻止，禁止自动重试。"
          : "当前阶段没有任何角色成功启动。";
        break;
      }
    }
    state.completedAt = new Date(this.now()).toISOString();
    await this.#persistCheckpoint(state);
    await this.#notify("onBatchCompleted", this.#publicBatch(state));
    await this.#persistCheckpoint(state);
    return this.#publicBatch(state);
  }

  #publicBatch(state) {
    return {
      batchId: state.batchId,
      status: state.status,
      roles: state.roles,
      workingDirectory: state.workingDirectory,
      batchDirectory: state.batchDirectory,
      checkpointPath: state.checkpointPath,
      checkpointStatus: state.checkpointStatus,
      checkpointError: state.checkpointError || null,
      startedAt: state.startedAt,
      completedAt: state.completedAt,
      roleResults: { ...state.roleResults },
      error: state.error || null
    };
  }

  async waitForBatch(batchId) {
    const state = this.batches.get(batchId);
    if (!state) throw new Error("Unknown team batch ID");
    if (state.completion) await state.completion;
    return this.#publicBatch(state);
  }

  async verifyBatchCheckpoint(batchDirectory) {
    const activeBatch = [...this.batches.values()].find((state) =>
      state.batchDirectory === batchDirectory && state.status === "running"
    );
    if (activeBatch) throw new Error("A live team batch is still owned by this orchestrator; wait for it instead of verifying its checkpoint.");
    if (this.appServer.connected === false) throw new Error("Codex App Server is not connected");
    if (typeof this.appServer.readThread !== "function" || typeof this.appServer.listThreadTurns !== "function") {
      throw new TypeError("Codex App Server thread-read and turn-history APIs are required for checkpoint verification");
    }

    const checkpoint = await readTeamBatchCheckpoint(batchDirectory);
    const observedAt = new Date(this.now()).toISOString();
    const entries = Object.entries(checkpoint.roleResults || {});
    const verifiedEntries = await Promise.all(entries.map(async ([roleId, roleResult]) => {
      const threadId = typeof roleResult?.threadId === "string" ? roleResult.threadId : null;
      const turnId = typeof roleResult?.turnId === "string" ? roleResult.turnId : null;
      if (!threadId || !turnId) {
        return [roleId, {
          ...roleResult,
          status: "unverified",
          verification: { source: "codex-app-server", observedAt, verified: false, reason: "missing-thread-or-turn-id" }
        }];
      }
      try {
        const [thread, turns] = await Promise.all([
          this.appServer.readThread(threadId),
          this.appServer.listThreadTurns(threadId, { limit: 50, maxPages: 5, itemsView: "summary" })
        ]);
        const threadIdMatches = thread?.id === threadId;
        const turn = Array.isArray(turns?.data) ? turns.data.find((item) => item?.id === turnId) : null;
        const turnStatus = typeof turn?.status === "string" ? turn.status : "not-found";
        const observedTurnStatus = turnStatus === "completed" ? "completed"
          : turnStatus === "interrupted" ? "interrupted"
            : turnStatus === "failed" ? "failed"
              : turnStatus === "inProgress" ? "running" : "unverified";
        const status = threadIdMatches ? observedTurnStatus : "unverified";
        const verified = threadIdMatches && Boolean(turn) && observedTurnStatus !== "unverified";
        return [roleId, {
          ...roleResult,
          status,
          verification: {
            source: "codex-app-server",
            observedAt,
            verified,
            threadIdMatches,
            threadStatus: thread?.status?.type || "unknown",
            turnStatus,
            historyComplete: turns?.complete === true,
            ...(!threadIdMatches ? { reason: "thread-identity-mismatch" } : {})
          }
        }];
      } catch (error) {
        return [roleId, {
          ...roleResult,
          status: "unverified",
          verification: {
            source: "codex-app-server",
            observedAt,
            verified: false,
            error: safeSummary(error?.message || error)
          }
        }];
      }
    }));

    const roleResults = Object.fromEntries(verifiedEntries);
    const statuses = Object.values(roleResults).map((result) => result.status);
    const allCompleted = statuses.length > 0 && statuses.every((status) => status === "completed");
    const hasUnknownOrActive = statuses.some((status) => status === "unverified" || status === "running");
    const status = allCompleted ? "completed" : hasUnknownOrActive ? "unverified" : "partial";
    const updated = {
      ...checkpoint,
      checkpointPath: path.join(batchDirectory, "batch-state.json"),
      status,
      roleResults,
      verifiedAt: observedAt,
      recoveryRequired: !allCompleted,
      verification: {
        source: "codex-app-server",
        observedAt,
        roleCount: statuses.length,
        verifiedCount: Object.values(roleResults).filter((result) => result.verification?.verified === true).length
      },
      recoveryGuidance: allCompleted
        ? "所有角色的 threadId/turnId 均已由宿主核验为 completed；仍需检查报告和产物后再确认批次完成。"
        : "已读取已有线程和轮次状态；运行中、失败、中断或无法核验的角色不会自动重派。检查角色报告和线程状态，人工确认后再决定下一步。"
    };
    const checkpointPath = path.join(batchDirectory, "batch-state.json");
    const temporaryPath = `${checkpointPath}.${process.pid}.${randomUUID()}.verify.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(updated, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
      await rename(temporaryPath, checkpointPath);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw error;
    }
    return updated;
  }

  getBatch(batchId) {
    const state = this.batches.get(batchId);
    return state ? this.#publicBatch(state) : null;
  }
}

export function createCodexTeamOrchestrator(options = {}) {
  return new CodexTeamOrchestrator(options);
}


export async function readTeamBatchCheckpoint(batchDirectory) {
  if (typeof batchDirectory !== "string" || !path.isAbsolute(batchDirectory)) {
    throw new TypeError("An absolute batch directory is required");
  }
  const checkpointPath = path.join(batchDirectory, "batch-state.json");
  const checkpoint = JSON.parse(await readFile(checkpointPath, "utf8"));
  if (checkpoint.schemaVersion !== 1 || typeof checkpoint.batchId !== "string" || !checkpoint.roleResults || typeof checkpoint.roleResults !== "object") {
    throw new Error("Unsupported or invalid team batch checkpoint");
  }
  const persistedStatus = checkpoint.status;
  const interrupted = persistedStatus === "running";
  return {
    ...checkpoint,
    persistedStatus,
    status: interrupted ? "unverified" : persistedStatus,
    recoveryRequired: interrupted || persistedStatus === "unverified",
    recoveryGuidance: interrupted || persistedStatus === "unverified"
      ? "任务进程状态不能证明宿主线程已停止。先用已有 threadId/turnId 查询宿主状态并核对报告；不得自动重新派发。"
      : "检查点记录的是已保存的批次状态；仍需按产品验收标准核对报告和产物。"
  };
}
