import test from "node:test";
import assert from "node:assert/strict";
import { createCdpEvaluationError, safeErrorSummary, sanitizedErrorCode } from "./cdp-error-diagnostics.mjs";

test("CDP exception summary retains the actual exception type and useful message", () => {
  const error = createCdpEvaluationError({
    text: "Uncaught",
    exception: {
      type: "object",
      className: "TypeError",
      description: "TypeError: Cannot read properties of undefined (reading 'appendChild')\\n    at installToolbar (app://-/renderer.js:12:4)"
    },
    lineNumber: 11,
    columnNumber: 3,
    scriptId: "12345678901234567890"
  });
  assert.equal(error.name, "TypeError");
  assert.match(safeErrorSummary(error), /Cannot read properties of undefined/);
  assert.match(safeErrorSummary(error), /appendChild/);
  assert.match(safeErrorSummary(error), /line 12, column 4/);
  assert.doesNotMatch(safeErrorSummary(error), /12345678901234567890|app:\/\//);
});

test("CDP exception falls back to exception class and protocol text", () => {
  const error = createCdpEvaluationError({ text: "Uncaught (in promise)", exception: { className: "ReferenceError" } });
  assert.equal(error.name, "ReferenceError");
  assert.match(error.message, /Uncaught/);
});

test("error summary no longer replaces ordinary diagnostic identifiers", () => {
  const summary = safeErrorSummary(new Error("TypeError: Cannot read properties of null (reading 'shadowRoot')"));
  assert.match(summary, /TypeError/);
  assert.match(summary, /shadowRoot/);
  assert.doesNotMatch(summary, /\[identifier\]/);
});

test("error summary redacts endpoints, local paths, and long opaque identifiers", () => {
  const summary = safeErrorSummary(new Error("Failed at C:\\Users\\Private\\secret.js https://127.0.0.1:9222/devtools abcdef0123456789abcdef0123456789"));
  assert.doesNotMatch(summary, /C:\\Users|https:\/\/|abcdef0123456789/);
  assert.match(summary, /\[path\]/);
  assert.match(summary, /\[endpoint\]/);
});

test("known transport errors retain stable diagnostic codes", () => {
  assert.equal(sanitizedErrorCode(new Error("CDP evaluation timed out")), "CDP_EVALUATION_TIMED_OUT");
  assert.equal(sanitizedErrorCode(new Error("Renderer failed with TypeError")), "OBSERVATION_FAILED");
});
