import test from "node:test";
import assert from "node:assert/strict";
import { buildSharedSessionTeamPrompt, buildTeamRolePrompt } from "./team-dispatch-prompts.mjs";

const roles = ["planner", "researcher", "implementer", "reviewer", "tester"];

test("all role prompts contain the same shared task context", () => {
  const input = {
    batchId: "team-12345678",
    objective: "完成温室能耗耦合平台的参数计算与交互验证",
    originalSessionId: "session-12345678",
    outputDirectory: "F:/project/outputs",
    materialsAndPaths: ["F:/project/requirements.docx", "论文来源与参数说明"],
    dynamicReport: {
      status: "running",
      objective: "完成温室能耗耦合平台的参数计算与交互验证",
      pendingItems: [{ item: "验证逐时能耗结果", source: "user" }],
      completedItems: []
    }
  };
  const prompts = roles.map((roleId) => buildTeamRolePrompt({ ...input, roleId }));
  const contexts = prompts.map((prompt) => prompt.split("\n\n## 产物所有权与协作边界")[0]);

  assert.ok(contexts.every((context) => context === contexts[0]));
  assert.match(contexts[0], /当前任务目标：完成温室能耗耦合平台的参数计算与交互验证/);
  assert.match(contexts[0], /原会话编号：session-12345678/);
  assert.match(contexts[0], /F:\/project\/requirements\.docx/);
  assert.match(contexts[0], /统一输出目录：F:\/project\/outputs/);
  assert.match(contexts[0], /验证逐时能耗结果/);
});

test("each team role receives distinct responsibilities and deliverables", () => {
  const prompts = roles.map((roleId) => buildTeamRolePrompt({
    roleId,
    objective: "推进共享目标",
    originalSessionId: "session-12345678"
  }));
  const roleSections = prompts.map((prompt) => prompt.split("\n\n## 角色职责")[1]);

  assert.equal(new Set(roleSections).size, roles.length);
  for (const section of roleSections) {
    assert.match(section, /## 交付内容/);
    assert.match(section, /可核验结果/);
  }
});

test("unknown role IDs are rejected", () => {
  assert.throws(() => buildTeamRolePrompt({ roleId: "unknown" }), /Unknown team role/);
});

test("same-session team prompt keeps one shared context and assigns distinct enabled roles", () => {
  const prompt = buildSharedSessionTeamPrompt({
    roleIds: ["planner", "implementer", "tester"],
    batchId: "team-12345678",
    objective: "统一推进目标",
    originalSessionId: "session-12345678",
    outputDirectory: "F:/shared/outputs",
    materialsAndPaths: ["F:/shared/project"],
    dynamicReport: { status: "running", pendingItems: [{ item: "回归验证" }] }
  });
  assert.match(prompt, /同一会话中的并发子智能体协作/);
  assert.match(prompt, /原会话编号：session-12345678/);
  assert.match(prompt, /F:\/shared\/project/);
  assert.match(prompt, /F:\/shared\/outputs/);
  assert.match(prompt, /team-12345678\/dynamic-report\.md/);
  assert.match(prompt, /team-12345678\/planner\.md/);
  assert.match(prompt, /team-12345678\/implementer\.md/);
  assert.match(prompt, /team-12345678\/tester\.md/);
  assert.match(prompt, /规划/);
  assert.match(prompt, /实施/);
  assert.match(prompt, /测试/);
  assert.match(prompt, /逐角色启动的回执/);
  assert.match(prompt, /统一动态报告仅由主会话统筹者更新/);
  assert.match(prompt, /复审和测试如在实施产物完成前运行/);
});

test("separate-session role reports have batch-scoped ownership and protect shared project files", () => {
  const input = {
    batchId: "team-12345678",
    objective: "推进共享目标",
    originalSessionId: "session-12345678",
    outputDirectory: "F:/shared/outputs"
  };
  const prompts = Object.fromEntries(roles.map((roleId) => [roleId, buildTeamRolePrompt({ ...input, roleId })]));

  for (const roleId of roles) {
    assert.match(prompts[roleId], new RegExp(`team-12345678/${roleId}\\.md`));
    assert.match(prompts[roleId], /team-12345678\/dynamic-report\.md/);
    assert.match(prompts[roleId], /共享本批次的目标、来源会话、资料路径和动态报告快照/);
    assert.match(prompts[roleId], /串行提交角色任务消息.*并行执行/);
    assert.match(prompts[roleId], /不得覆盖其它角色的报告/);
  }

  assert.match(prompts.implementer, /只有实施角色可以修改项目源码/);
  for (const roleId of ["planner", "researcher", "reviewer", "tester"]) {
    assert.match(prompts[roleId], /不得修改项目源码或实施文件/);
  }
  assert.match(prompts.reviewer, /实施前基线复审\/基线测试/);
  assert.match(prompts.tester, /实施前基线复审\/基线测试/);
  assert.match(prompts.reviewer, /不得把实施前结果表述为最终复审通过/);
  assert.match(prompts.tester, /不得把实施前结果表述为最终复审通过或最终测试通过/);
});

test("role report paths are isolated beneath the shared output directory and batch", () => {
  const outputPaths = roles.map((roleId) => {
    const prompt = buildTeamRolePrompt({
      roleId,
      batchId: "team-abcdefgh",
      objective: "推进共享目标",
      outputDirectory: "F:/shared/outputs/"
    });
    return prompt.match(/本角色唯一负责的报告文件：([^\n]+)/)?.[1];
  });

  assert.equal(new Set(outputPaths).size, roles.length);
  assert.ok(outputPaths.every((filePath) => filePath.startsWith("F:/shared/outputs/team-abcdefgh/")));
});
