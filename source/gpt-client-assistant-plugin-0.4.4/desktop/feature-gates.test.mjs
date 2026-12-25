import test from "node:test";
import assert from "node:assert/strict";
import { featureForCommand, isFeatureEnabled } from "./feature-gates.mjs";

const enabled = (overrides = {}) => ({
  controls: {
    featuresEnabled: { value: true },
    features: {
      monitor: { value: true },
      team: { value: true },
      handoff: { value: true },
      memory: { value: true },
      pua: { value: true },
      ...overrides
    }
  }
});

test("command feature mapping covers team, monitor, handoff, memory and PUA operations", () => {
  assert.equal(featureForCommand("team.dispatch"), "team");
  assert.equal(featureForCommand("team.batch.verify"), "team");
  assert.equal(featureForCommand("monitor.start"), "monitor");
  assert.equal(featureForCommand("task.set-progress"), "monitor");
  assert.equal(featureForCommand("retry.record"), "monitor");
  assert.equal(featureForCommand("handoff.generate"), "handoff");
  assert.equal(featureForCommand("context.memory.save"), "memory");
  assert.equal(featureForCommand("assistant.context.memory.search"), "memory");
  assert.equal(featureForCommand("context.build"), "memory");
  assert.equal(featureForCommand("assistant.context.build"), "memory");
  assert.equal(featureForCommand("pua.apply"), "pua");
});

test("global and per-feature switches block functional actions", () => {
  const state = enabled();
  assert.equal(isFeatureEnabled(state, "team.dispatch"), true);
  assert.equal(isFeatureEnabled({ ...state, controls: { ...state.controls, featuresEnabled: { value: false } } }, "team.dispatch"), false);
  assert.equal(isFeatureEnabled(enabled({ team: { value: false } }), "team.dispatch"), false);
  assert.equal(isFeatureEnabled(enabled({ monitor: { value: false } }), "task.start"), false);
  assert.equal(isFeatureEnabled(enabled({ handoff: { value: false } }), "handoff.generate"), false);
  assert.equal(isFeatureEnabled(enabled({ memory: { value: false } }), "context.memory.save"), false);
  assert.equal(isFeatureEnabled(enabled({ pua: { value: false } }), "pua.apply"), false);
});

test("settings, status reads, session selection and safe stop remain available while features are off", () => {
  const state = { controls: { featuresEnabled: { value: false }, features: {} } };
  for (const command of [
    "controls.set-features-enabled",
    "controls.set-feature",
    "controls.set-complexity",
    "controls.set-pua-module",
    "host.read-status",
    "task.select-session",
    "team.save",
    "team.set-enabled",
    "monitor.pause"
  ]) {
    assert.equal(isFeatureEnabled(state, command), true, command);
  }
});

test("unknown commands are not assigned a feature gate", () => {
  assert.equal(featureForCommand("unknown.command"), null);
  assert.equal(isFeatureEnabled({ controls: { featuresEnabled: false } }, "unknown.command"), true);
});
