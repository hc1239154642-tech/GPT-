import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCommandFeedbackExpression } from "./command-feedback.mjs";
import { AssistantRuntime } from "./runtime.mjs";
import { installToolbar } from "./injector.mjs";
import { FEATURE_REGISTRY } from "./feature-gates.mjs";
import { buildPuaPrompt } from "./pua-engine.mjs";

class FakeElement {
  constructor(tagName, document) {
    this.tagName = tagName.toUpperCase();
    this.document = document;
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = {
      setProperty(name, value) { this[name] = String(value); }
    };
    this.className = "";
    this.value = "";
    this.checked = false;
    this.hidden = false;
    this.isConnected = true;
    this._textContent = "";
    this._id = "";
    this.classList = {
      toggle: (name) => {
        const classes = new Set(this.className.split(/\s+/).filter(Boolean));
        if (classes.has(name)) classes.delete(name);
        else classes.add(name);
        this.className = [...classes].join(" ");
        return classes.has(name);
      }
    };
  }
  set id(value) { this._id = value; this.document.elementsById.set(value, this); }
  get id() { return this._id; }
  set textContent(value) { this._textContent = String(value); this.children = []; }
  get textContent() { return this._textContent + this.children.map((child) => child.textContent).join(""); }
  set innerText(value) { this.textContent = value; }
  get innerText() { return this.textContent; }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    if (!this.parentElement) return null;
    const index = this.parentElement.children.indexOf(this);
    return this.parentElement.children[index + 1] || null;
  }
  appendChild(child) {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  append(...children) {
    for (const child of children) {
      if (typeof child === "string") this._textContent += child;
      else this.appendChild(child);
    }
  }
  insertBefore(child, reference) {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    const index = reference ? this.children.indexOf(reference) : -1;
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentElement = null;
    return child;
  }
  replaceChildren(...children) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this._textContent = "";
    this.append(...children);
  }
  remove() {
    if (this.parentElement) this.parentElement.removeChild(this);
    if (this._id && this.document.elementsById.get(this._id) === this) this.document.elementsById.delete(this._id);
    this.isConnected = false;
  }
  attachShadow() { this.shadowRoot = new FakeElement("shadow-root", this.document); return this.shadowRoot; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(name, callback) {
    const callbacks = this.listeners.get(name) || [];
    callbacks.push(callback);
    this.listeners.set(name, callbacks);
  }
  dispatchEvent(event) { this.lastDispatchedEvent = event; return true; }
  dispatch(name) { for (const callback of this.listeners.get(name) || []) callback({ target: this }); }
  click() { this.document.activeElement = this; this.dispatch("click"); }
  focus() { this.document.activeElement = this; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  select() {}
  matches(selector) { return selector === '[contenteditable="true"]' && this.tagName === "DIV"; }
  closest(selector) { return selector === "form" ? this.document.form : null; }
  getBoundingClientRect() { return this.tagName === "FORM" ? { left: 80, top: 560, width: 560, height: 230 } : { left: 100, top: 600, width: 520, height: 38 }; }
  contains(target) { return target === this || this.children.some((child) => child.contains(target)); }
  querySelectorAll(selector) {
    const matches = (element) => selector === "*"
      || (selector === "button" && element.tagName === "BUTTON")
      || (selector === "select" && element.tagName === "SELECT")
      || (selector === "textarea" && element.tagName === "TEXTAREA")
      || (selector === "input" && element.tagName === "INPUT")
      || (selector.includes("contenteditable") && element.getAttribute("contenteditable") !== "false");
    const results = [];
    const visit = (element) => {
      for (const child of element.children) {
        if (matches(child)) results.push(child);
        visit(child);
      }
    };
    visit(this);
    return results;
  }
}

class FakeDocument {
  constructor() {
    this.elementsById = new Map();
    this.form = new FakeElement("form", this);
    this.body = new FakeElement("body", this);
    this.editor = new FakeElement("div", this);
    this.editor.setAttribute("contenteditable", "true");
    this.editor.setAttribute("aria-label", "Message composer");
    this.form.appendChild(this.editor);
    this.documentElement = new FakeElement("html", this);
    this.documentElement.appendChild(this.body);
    this.body.appendChild(this.form);
    this.activeElement = null;
  }
  createElement(name) { return new FakeElement(name, this); }
  createTextNode(value) {
    const node = new FakeElement("span", this);
    node.textContent = String(value);
    return node;
  }
  getElementById(id) { return this.elementsById.get(id) || null; }
  querySelectorAll(selector) {
    if (selector === "*") {
      const result = [];
      const visit = (node) => {
        for (const child of node.children || []) { result.push(child); visit(child); }
      };
      visit(this.documentElement);
      return result;
    }
    if (this.composerAvailable === false) return [];
    return selector.includes("contenteditable") || selector.includes("textarea") || selector.includes("textbox")
      ? [this.editor]
      : [];
  }
}

function withFakeDom(run) {
  const names = ["document", "window", "getComputedStyle", "MutationObserver", "HTMLTextAreaElement", "HTMLInputElement", "InputEvent"];
  const previous = Object.fromEntries(names.map((name) => [name, globalThis[name]]));
  const document = new FakeDocument();
  globalThis.document = document;
  const windowListeners = new Map();
  const localStorageValues = new Map();
  globalThis.window = {
    innerWidth: 1200,
    innerHeight: 900,
    localStorage: {
      getItem: (key) => localStorageValues.get(key) ?? null,
      setItem: (key, value) => localStorageValues.set(key, String(value))
    },
    setInterval: () => 1,
    setTimeout: () => 1,
    confirm: () => true,
    getSelection: () => null,
    addEventListener: (name, callback) => {
      const callbacks = windowListeners.get(name) || [];
      callbacks.push(callback);
      windowListeners.set(name, callbacks);
    },
    dispatch: (name, event) => { for (const callback of windowListeners.get(name) || []) callback(event); }
  };
  globalThis.getComputedStyle = () => ({ visibility: "visible", display: "block" });
  globalThis.MutationObserver = class { observe() {} };
  globalThis.HTMLTextAreaElement = class {};
  globalThis.HTMLInputElement = class {};
  globalThis.InputEvent = class {
    constructor(type, options = {}) { this.type = type; Object.assign(this, options); }
  };
  try { run(document); }
  finally {
    for (const [name, value] of Object.entries(previous)) {
      if (typeof value === "undefined") delete globalThis[name];
      else globalThis[name] = value;
    }
  }
}

const baseConfig = { toolbarTitle: "助手", actions: [] };
const roleIds = ["planner", "researcher", "implementer", "reviewer", "tester"];
const local = (value) => ({ value, status: "local-only", source: "local-runtime" });
const openSessions = (...ids) => ({
  openSessionIds: {
    value: ids,
    status: "observed",
    source: "loopback-cdp-ui-observation",
    observedAt: new Date().toISOString()
  },
  sessionId: { value: ids[0] || null, status: ids.length ? "observed" : "unavailable", source: "loopback-cdp-ui-observation", observedAt: new Date().toISOString() }
});

function clickButton(root, text) {
  const button = root.shadowRoot.querySelectorAll("button").find((item) => item.textContent === text);
  assert.ok(button, `missing button ${text}`);
  button.click();
}

test("serialized CDP injection carries the feature registry into the renderer scope", () => {
  withFakeDom((document) => {
    const expression = `(${installToolbar.toString()})(${JSON.stringify(baseConfig)},null,${buildPuaPrompt.toString()},${JSON.stringify(FEATURE_REGISTRY)})`;
    assert.match(expression, /"id":"team"/);
    assert.doesNotMatch(expression, /isFeatureIdEnabled\(state/);
    const result = new Function(`return ${expression}`)();
    assert.equal(result.installed, true);
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    assert.ok(toolbar);
  });
});

test("composer discovery traverses open Shadow DOM roots", () => {
  withFakeDom((document) => {
    document.editor.remove();
    const host = document.createElement("section");
    const shadow = host.attachShadow();
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    editor.setAttribute("aria-label", "Message composer");
    shadow.appendChild(editor);
    document.body.appendChild(host);

    const result = installToolbar(baseConfig);
    assert.equal(result.installed, true);
    assert.equal(result.anchor, "composer");
    assert.equal(result.editorTag, "DIV");
  });
});

test("toolbar remains reachable in viewport fallback while Composer is delayed", () => {
  withFakeDom((document) => {
    document.composerAvailable = false;
    const result = installToolbar(baseConfig);
    assert.equal(result.installed, true);
    assert.equal(result.anchor, "viewport-fallback");
    assert.equal(result.editorTag, null);
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    assert.ok(toolbar);
    assert.ok(toolbar.shadowRoot);
  });
});

test("viewport fallback re-anchors when Composer appears on a later injection pass", () => {
  withFakeDom((document) => {
    document.composerAvailable = false;
    const first = installToolbar(baseConfig);
    const originalHost = document.getElementById("gpt-client-assistant-toolbar-root");
    assert.equal(first.anchor, "viewport-fallback");

    const delayed = document.createElement("div");
    delayed.setAttribute("contenteditable", "true");
    delayed.setAttribute("aria-label", "Message composer");
    document.editor = delayed;
    document.form.appendChild(delayed);
    document.composerAvailable = true;

    const recovered = installToolbar(baseConfig);
    assert.equal(recovered.anchor, "composer");
    assert.equal(recovered.editorTag, "DIV");
    assert.equal(document.getElementById("gpt-client-assistant-toolbar-root"), originalHost);
  });
});

test("missing host state renders unavailable values instead of sample telemetry", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig);
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const text = toolbar.shadowRoot.textContent;
    assert.match(text, /实时运行指标/);
    assert.match(text, /不可读取/);
    assert.doesNotMatch(text, /313|3\.5M|97%|20%/);
    clickButton(toolbar, "更多工具");
    assert.doesNotThrow(() => clickButton(toolbar, "模型/权限"));
    assert.equal(toolbar.__gcaUi.activePanel, "model");
    assert.doesNotThrow(() => clickButton(toolbar, "状态"));
    assert.equal(toolbar.__gcaUi.activePanel, "status");
    assert.doesNotThrow(() => clickButton(toolbar, "PUA：未设置"));
    assert.equal(toolbar.__gcaUi.activePanel, "parameters");
  });
});

test("dynamic report panel shows revision and expandable evidence history", () => {
  withFakeDom((document) => {
    const state={task:{status:"running",dynamicReport:{revision:2,historyCount:1,generatedAt:"2026-12-25T02:00:00.000Z",objective:"维护动态报告版本",selectedSessionId:"session-current",status:"running",successfulInspections:1,missedInspections:0,completedItems:[],pendingItems:[],retryAttempts:[],nextAction:"继续验证"},dynamicReportHistory:[{revision:1,generatedAt:"2026-12-25T01:00:00.000Z",status:"running",source:"local-runtime",snapshot:{nextAction:"等待巡检"}}]},host:{}};
    installToolbar(baseConfig,state);const toolbar=document.getElementById("gpt-client-assistant-toolbar-root");clickButton(toolbar,"状态");
    const text=toolbar.shadowRoot.textContent;
    assert.match(text,/报告版本/);assert.match(text,/v2 · 历史 1/);assert.match(text,/历史版本 1/);assert.match(text,/v1/);assert.match(text,/local-runtime/);
  });
});

test("status panel exposes an explicit read-only host status request", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, { task: { status: "idle" }, host: {} });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "状态");
    const readButton = toolbar.shadowRoot.querySelectorAll("button").find((button) => button.textContent === "读取宿主状态");
    assert.ok(readButton, "missing host status read button");
    readButton.click();
    const command = globalThis.window.__gcaCommandQueue.at(-1);
    assert.equal(command.type, "host.read-status");
    assert.match(toolbar.__gcaUi.notice, /只读读取宿主状态/);
    assert.match(toolbar.__gcaUi.notice, /不会读取会话正文/);
  });
});

test("launcher keeps the composer row compact and floats a collapsible feature panel above it", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig);
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const ui = toolbar.__gcaUi;
    assert.equal(toolbar.parentElement, document.body);
    assert.equal(ui.panel.parentElement, ui.shell);
    assert.equal(ui.panel.hidden, true);
    assert.equal(ui.panelOpen, false);
    assert.equal(ui.launchButton.getAttribute("aria-expanded"), "false");
    assert.equal(ui.operatingLayer.parentElement, ui.launcher);
    assert.equal(ui.metricsDetails.open, undefined);
    const styleText = toolbar.shadowRoot.children.find((child) => child.tagName === "STYLE")?.textContent || "";
    assert.match(styleText, /background:var\(--gca-surface\)/);
    assert.match(styleText, /backdrop-filter:blur/);
    assert.match(styleText, /color:var\(--gca-text\)/);

    clickButton(toolbar, "功能 ▾");
    assert.equal(ui.panel.hidden, false);
    assert.equal(ui.panelBody.hidden, true);
    assert.equal(ui.panel.style.position, "fixed");
    assert.equal(ui.panel.style.left, "100px");
    assert.equal(ui.launcher.style.top, "calc(558px + var(--gca-launcher-offset-y, 0px))");
    assert.equal(ui.panel.style.bottom, "350px");
    assert.equal(ui.launchButton.getAttribute("aria-expanded"), "true");

    clickButton(toolbar, "更多工具");
    assert.equal(ui.activePanel, "tools");
    const statusButton = ui.operatingLayer.querySelectorAll("button").find((button) => button.textContent === "状态");
    globalThis.window.dispatch("pointerdown", { target: statusButton, composedPath: () => [statusButton, ui.panel, ui.shadow, toolbar] });
    assert.equal(ui.panel.hidden, false);
    statusButton.click();
    assert.equal(ui.panelBody.hidden, false);
    assert.equal(ui.activePanel, "status");
    clickButton(toolbar, "关闭");
    assert.equal(ui.panel.hidden, true);
    assert.equal(ui.launchButton.getAttribute("aria-expanded"), "false");
  });
});

test("status panel ignores heartbeat-only refreshes and preserves expanded sections across data refreshes", () => {
  withFakeDom((document) => {
    const originalNow = Date.now;
    let now = originalNow();
    Date.now = () => now;
    try {
      const initialState = {
        task: {
          status: "idle",
          remainingMs: 120000,
          dynamicReport: { status: "running", revision: 1, generatedAt: "2026-12-25T00:00:00.000Z", completedItems: [], pendingItems: [], nextAction: "继续" },
          dynamicReportHistory: [{ revision: 1, status: "running", generatedAt: "2026-12-25T00:00:00.000Z", source: "local-runtime" }]
        },
        host: {},
        handoff: {}
      };
      installToolbar(baseConfig, initialState);
      const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
      clickButton(toolbar, "状态");
      const ui = toolbar.__gcaUi;
      const findDetails = () => {
        const found = [];
        const visit = (node) => {
          for (const child of node.children || []) {
            if (child.tagName === "DETAILS") found.push(child);
            visit(child);
          }
        };
        visit(ui.panelBody);
        return found.find((item) => item.className === "dynamic-report-history");
      };
      const firstDetails = findDetails();
      assert.ok(firstDetails, "dynamic report history details should be rendered");
      firstDetails.open = true;
      ui.panelBody.scrollTop = 120;
      const firstRemaining = ui.liveStatusRows.remaining.children[1].textContent;
      const firstSection = ui.panelBody.children[2];
      assert.equal(ui.panel.listeners.get("focusout"), undefined, "focus changes must not schedule a panel rebuild");
      ui.panelDrag = { panelName: "status" };
      ui.panel.style.left = "222px";
      ui.panel.style.top = "333px";

      now += 2500;
      installToolbar(baseConfig, initialState);
      assert.equal(ui.panel.style.left, "222px", "heartbeat must not snap an actively dragged panel to its saved position");
      assert.equal(ui.panel.style.top, "333px", "heartbeat must not snap an actively dragged panel vertically");
      ui.panelDrag = null;
      assert.equal(ui.panelBody.children[2], firstSection, "heartbeat-only refresh must not replace panel content");
      assert.equal(findDetails(), firstDetails, "heartbeat-only refresh must keep the same details node");
      assert.equal(firstDetails.open, true);
      assert.equal(ui.panelBody.scrollTop, 120);

      const updatedState = {
        ...initialState,
        task: {
          ...initialState.task,
          remainingMs: 118000,
          dynamicReport: { ...initialState.task.dynamicReport, revision: 2, nextAction: "完成回归" },
          dynamicReportHistory: [
            ...initialState.task.dynamicReportHistory,
            { revision: 2, status: "running", generatedAt: "2026-12-25T00:01:00.000Z", source: "local-runtime" }
          ]
        }
      };
      installToolbar(baseConfig, updatedState);
      const updatedDetails = findDetails();
      assert.ok(updatedDetails);
      assert.equal(updatedDetails, firstDetails, "background data changes must not replace an open panel");
      assert.equal(updatedDetails.open, true, "expanded details stay open during background refresh");
      assert.equal(ui.panelBody.scrollTop, 120, "scroll position stays fixed during background refresh");
      assert.notEqual(ui.liveStatusRows.remaining.children[1].textContent, firstRemaining, "countdown updates in place");
      assert.equal(ui.panelDirty, true, "background data changes mark the panel as needing explicit refresh");
      ui.refreshButton.click();
      const refreshedDetails = findDetails();
      assert.notEqual(refreshedDetails, firstDetails, "explicit refresh may rebuild the panel");
      assert.equal(refreshedDetails.open, true, "expanded details survive explicit refresh");
      assert.equal(ui.panelBody.scrollTop, 120, "scroll position survives explicit refresh");
      assert.equal(ui.panelDirty, false);
    } finally {
      Date.now = originalNow;
    }
  });
});

test("more tools entry opens a real panel with one responsive row of common actions", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, { task: { status: "idle" }, host: {}, controls: {} });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const ui = toolbar.__gcaUi;
    assert.equal(ui.panel.hidden, true);
    clickButton(toolbar, "更多工具");
    assert.equal(ui.panel.hidden, false);
    assert.equal(ui.panelBody.hidden, false);
    assert.equal(ui.activePanel, "tools");
    assert.equal(ui.operatingLayer.parentElement, ui.launcher);
    const labels = ui.operatingLayer.querySelectorAll("button").map((button) => button.textContent);
    for (const label of ["选择会话并巡检", "巡检", "交接", "状态", "模型/权限"]) {
      assert.ok(labels.includes(label), `missing common action: ${label}`);
    }
    assert.equal(labels.includes("记忆"), false, "memory is a menu destination, not a common action");
    assert.equal(labels.some((label) => label.startsWith("PUA")), false, "PUA is a menu destination, not a common action");
    assert.ok(ui.topLayer.querySelectorAll("button").some((button) => button.textContent === "记忆"));
    assert.ok(ui.topLayer.querySelectorAll("button").some((button) => button.textContent.startsWith("PUA")));
    assert.match(ui.operatingLayer.textContent, /功能开关与本地偏好/);
    const toolsSection = ui.panelBody.children[1];
    const preferencesDetails = ui.preferencesDetails;
    preferencesDetails.open = true;
    const updatedState = {
      task: { status: "running" },
      host: {},
      controls: { featuresEnabled: local(true), features: { monitor: local(true) } }
    };
    installToolbar(baseConfig, updatedState);
    assert.equal(ui.activePanel, "tools", "background state refresh must not switch the active view");
    assert.equal(ui.panelBody.children[1], toolsSection, "background state refresh must not rebuild the tools panel");
    assert.equal(ui.preferencesDetails, preferencesDetails);
    assert.equal(preferencesDetails.open, true, "preferences remain expanded during background refresh");
    clickButton(toolbar, "状态");
    assert.equal(ui.activePanel, "status");
    assert.equal(ui.panelBody.hidden, false);
    clickButton(toolbar, "状态");
    assert.equal(ui.activePanel, "status", "selecting the current view refreshes rather than collapsing it");
    assert.equal(ui.panelBody.hidden, false);
    clickButton(toolbar, "关闭");
    assert.equal(ui.panel.hidden, true);
    clickButton(toolbar, "更多工具");
    assert.equal(ui.panel.hidden, false);
    assert.equal(ui.activePanel, "tools");
  });
});

test("floating panel keeps its initial anchor across composer reflow and content switches", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, { task: { status: "idle" }, host: {}, controls: {} });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const ui = toolbar.__gcaUi;
    clickButton(toolbar, "更多工具");
    const initial = { left: ui.panel.style.left, top: ui.panel.style.top, bottom: ui.panel.style.bottom };
    document.editor.getBoundingClientRect = () => ({ left: 480, top: 120, bottom: 158, width: 360, height: 38 });
    clickButton(toolbar, "状态");
    assert.equal(ui.panel.style.left, initial.left);
    assert.equal(ui.panel.style.top, initial.top);
    assert.equal(ui.panel.style.bottom, initial.bottom);
    assert.equal(ui.activePanel, "status");
  });
});

test("Bug export opens a diagnostic window and previews a redacted evidence bundle", () => {
  withFakeDom((document) => {
    const state={task:{taskId:"task-123",objective:"修复面板异常",status:"running",dynamicReport:{status:"running",generatedAt:"2026-12-25T00:00:00.000Z",nextAction:"继续核验"}},host:{sessionId:{value:"session-private-1234",status:"observed"},appServer:{connection:{value:"connected",status:"observed"},apiKey:"super-secret-value"},observations:[{source:"test-host",detail:"UI state observed"}]},team:{records:[{type:"dispatch",status:"failed",detail:"worker failed"}]},handoff:{status:"idle"},controls:{featuresEnabled:{value:true}}};
    installToolbar(baseConfig,state);const toolbar=document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar,"更多工具");clickButton(toolbar,"Bug 导出");const ui=toolbar.__gcaUi;
    assert.ok(ui.diagnosticExportWindow);assert.equal(ui.diagnosticExportWindow.hidden,false);
    ui.diagnosticExportWindow.querySelectorAll("textarea")[0].value="打开状态面板后出现异常";
    clickButton(toolbar,"预览脱敏报告");
    assert.match(ui.diagnosticPreview,/gpt-client-assistant-diagnostic/);assert.match(ui.diagnosticPreview,/打开状态面板后出现异常/);
    assert.match(ui.diagnosticPreview,/已脱敏/);assert.doesNotMatch(ui.diagnosticPreview,/super-secret-value|session-private-1234/);
    assert.match(ui.diagnosticPreview,/dynamicReport/);clickButton(toolbar,"关闭诊断窗口");assert.equal(ui.diagnosticExportWindow.hidden,true);
  });
});

test("floating panel position stays shared across content views and can be dragged by the title", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, { task: { status: "idle" }, host: {}, controls: {} });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const ui = toolbar.__gcaUi;
    clickButton(toolbar, "更多工具");
    const heading = ui.panel.children[0];
    for (const listener of heading.listeners.get("pointerdown") || []) {
      listener({ target: heading, button: 0, pointerId: 7, clientX: 10, clientY: 20, preventDefault() {} });
      listener({ target: heading.children[1], button: 0, pointerId: 8, clientX: 10, clientY: 20, preventDefault() {} });
      assert.equal(ui.panelDrag?.pointerId, 7, "close-button presses must not start or replace a drag");
    }
    globalThis.window.dispatch("pointermove", { pointerId: 7, clientX: 50, clientY: 45 });
    globalThis.window.dispatch("pointerup", { pointerId: 7 });
    assert.equal(ui.panelPositions.tools.x, 140);
    assert.equal(ui.panelPositions.tools.y, 625);
    const saved = JSON.parse(globalThis.window.localStorage.getItem("gca-toolbar-panel-positions-v1"));
    assert.deepEqual(saved.tools, { x: 140, y: 625 });

    const statusButton = ui.operatingLayer.querySelectorAll("button").find((button) => button.textContent === "状态");
    statusButton.click();
    assert.equal(ui.activePanel, "status");
    assert.equal(ui.panelPositions.tools.x, 140);
    assert.equal(ui.panel.style.left, "140px", "switching panel content must keep the shared floating position");
    assert.equal(ui.panel.style.top, "625px");
    assert.deepEqual(ui.panelPositions.shared, { x: 140, y: 625 });
    clickButton(toolbar, "更多工具");
    assert.equal(ui.panel.style.left, "140px");
    assert.equal(ui.panel.style.top, "625px");
  });
});

test("cumulative records start collapsed and remember independent section expansion", () => {
  withFakeDom((document) => {
    const state = {
      task: { status: "idle" },
      host: {},
      team: {
        enabled: local(true),
        totalRecords: 8,
        records: [{ title: "阶段记录", status: "completed", createdAt: "2026-12-25T02:30:00.000Z", summary: "测试记录明细" }]
      },
      controls: {}
    };
    installToolbar(baseConfig, state);
    let toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "团队");
    let ui = toolbar.__gcaUi;
    assert.equal(ui.teamRecordsDetails.open, false, "cumulative records are collapsed by default");
    assert.equal(ui.teamRecordsDetails.children[0].textContent, "累计记录 8");
    ui.teamRecordsDetails.open = true;
    ui.teamRecordsDetails.dispatch("toggle");
    assert.equal(JSON.parse(globalThis.window.localStorage.getItem("gca-toolbar-panel-sections-v1"))["team.records"], true);

    clickButton(toolbar, "更多工具");
    assert.equal(ui.preferencesDetails.open, false, "advanced feature settings start collapsed to keep the toolbar compact");
    ui.preferencesDetails.open = true;
    ui.preferencesDetails.dispatch("toggle");
    assert.equal(JSON.parse(globalThis.window.localStorage.getItem("gca-toolbar-panel-sections-v1"))["tools.preferences"], true);

    toolbar.remove();
    installToolbar(baseConfig, state);
    toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "团队");
    ui = toolbar.__gcaUi;
    assert.equal(ui.teamRecordsDetails.open, true, "team records expansion survives reinjection");
    clickButton(toolbar, "更多工具");
    assert.equal(ui.preferencesDetails.open, true, "tools preferences expansion is stored separately");
  });
});

test("first-level menu stays beside the composer, telemetry is a persistent status bar, and right-click inserts its prompt", () => {
  withFakeDom((document) => {
    const config = {
      toolbarTitle: "助手",
      actions: [{
        id: "monitor",
        label: "巡检",
        title: "按设定间隔巡检当前会话",
        prompt: "请巡检当前会话并记录漏检。"
      }, {
        id: "handoff",
        label: "交接",
        prompt: "请生成交接报告。"
      }, {
        id: "status",
        label: "状态",
        prompt: "请核验宿主状态。"
      }, {
        id: "team",
        label: "团队",
        prompt: "请检查团队配置。"
      }, {
        id: "model",
        label: "模型/权限",
        prompt: "请核验模型和权限。"
      }]
    };
    installToolbar(config, { task: { status: "idle" }, host: {} });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const ui = toolbar.__gcaUi;
    assert.equal(ui.topLayer.parentElement, ui.launcher);
    assert.equal(ui.panel.children.includes(ui.topLayer), false);
    assert.equal(ui.metricsBar.parentElement, ui.shell);
    assert.equal(ui.metricsBar.hidden, false);
    assert.equal(ui.metricsBar.style.position, "fixed");
    assert.equal(ui.metricsBar.style.top, "600px");
    const composerRect = document.editor.getBoundingClientRect();
    const metricsLeft = Number.parseFloat(ui.metricsBar.style.left);
    const metricsWidth = Number.parseFloat(ui.metricsBar.style.width);
    assert.ok(metricsLeft >= composerRect.left + composerRect.width, "wide layout puts metrics beside the Composer");
    assert.ok(metricsLeft + metricsWidth <= globalThis.window.innerWidth - 12, "metrics stay inside the viewport");
    assert.equal(ui.settingsButton.parentElement, ui.topLayer, "settings entry stays in the primary navigation");
    assert.match(ui.settingsButton.className, /appearance-button/);
    assert.match(ui.metricsBar.textContent, /实时运行指标/);
    assert.equal(ui.panel.hidden, true);
    clickButton(toolbar, "更多工具");
    assert.equal(ui.activePanel, "tools");
    const styleText = toolbar.shadowRoot.children.find((child) => child.tagName === "STYLE")?.textContent || "";
    assert.match(styleText, /\.launcher \.appearance-button \{ position:static/);
    assert.doesNotMatch(styleText, /\.launcher \.appearance-button \{ position:sticky/);

    globalThis.window.innerWidth = 735;
    globalThis.window.dispatch("resize");
    const compactMetricsTop = Number.parseFloat(ui.metricsBar.style.top);
    assert.ok(compactMetricsTop + 26 <= composerRect.top, "narrow layout moves the metrics above the Composer");
    clickButton(toolbar, "设置");
    const metricsOffsetY = toolbar.shadowRoot.querySelectorAll("input")
      .find((input) => input.getAttribute("data-appearance-key") === "metricsOffsetY");
    metricsOffsetY.value = "12";
    metricsOffsetY.dispatch("input");
    const collisionSafeTop = Number.parseFloat(ui.metricsBar.style.top);
    assert.ok(collisionSafeTop + 26 <= 600 || collisionSafeTop >= 638, "metrics bar must not overlap the launcher after a vertical offset");

    const menuLabels = ui.topLayer.querySelectorAll("button").map((button) => button.textContent);
    assert.deepEqual(menuLabels.slice(0, 4), ["工作台", "团队", "任务", "记忆"]);
    assert.match(menuLabels[4], /^PUA(?:：|$)/);
    assert.equal(menuLabels[5], "设置");
    assert.equal(ui.operatingLayer.querySelectorAll("button").some((button) => button.textContent === "记忆"), false,
      "memory navigation belongs to the menu, not the common action toolbar");
    assert.equal(ui.menuVisibilityToggles.memory.checked, true);
    ui.menuVisibilityToggles.memory.checked = false;
    ui.menuVisibilityToggles.memory.dispatch("change");
    assert.equal(ui.featureMenuButtons.memory.parentElement, null, "hiding a menu key removes only its navigation entry");
    assert.equal(ui.memoryButton.disabled, false, "menu visibility is independent from execution gates");
    const savedMenu = JSON.parse(globalThis.window.localStorage.getItem("gca-toolbar-appearance-v1"));
    assert.equal(savedMenu.visibleFeatures.memory, false);
    ui.menuVisibilityToggles.memory.checked = true;
    ui.menuVisibilityToggles.memory.dispatch("change");
    assert.equal(ui.featureMenuButtons.memory.parentElement, ui.topLayer, "menu key can be restored without losing its view");

    const statusButton = ui.topLayer.querySelectorAll("button").find((button) => button.textContent === "工作台");
    statusButton.click();
    assert.equal(ui.panelOpen, true);
    assert.equal(ui.activePanel, "status");

    const operatingButtons = ui.operatingLayer.querySelectorAll("button");
    assert.ok(operatingButtons.length > 0, `operating layer buttons: ${ui.operatingLayer.children.map((child) => child.tagName + ":" + child.textContent).join(" | ")}`);
    const monitorButton = operatingButtons.find((button) => /巡检/.test(button.textContent));
    assert.ok(monitorButton, `operating buttons: ${operatingButtons.map((button) => JSON.stringify(button.textContent)).join(", ")}`);
    // Treat the fake Composer as a textarea so the test exercises the same
    // input event path without requiring a browser Selection/Range object.
    globalThis.HTMLTextAreaElement = document.editor.constructor;
    document.editor.value = "";
    document.editor.selectionStart = 0;
    document.editor.selectionEnd = 0;
    monitorButton.dispatch("contextmenu");
    assert.match(document.editor.value, /请巡检当前会话并记录漏检/);
    assert.match(ui.noticeElement.textContent, /已将“巡检”输入当前 Composer/);

    for (const [label, prompt] of [["交接", "请生成交接报告。"], ["状态", "请核验宿主状态。"], ["团队", "请检查团队配置。"], ["模型/权限", "请核验模型和权限。"]]) {
      document.editor.value = "";
      const button = ui.operatingLayer.querySelectorAll("button").find((item) => item.textContent === label) || ui.topLayer.querySelectorAll("button").find((item) => item.textContent === label);
      button.dispatch("contextmenu");
      assert.match(document.editor.value, new RegExp(prompt));
    }
  });
});


test("menu visibility preferences persist across toolbar reinjection without changing execution gates", () => {
  withFakeDom((document) => {
    const state = { controls: { featuresEnabled: local(true), features: { memory: local(true) } }, task: {}, host: {} };
    installToolbar(baseConfig, state);
    let toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    let ui = toolbar.__gcaUi;
    ui.menuVisibilityToggles.memory.checked = false;
    ui.menuVisibilityToggles.memory.dispatch("change");
    assert.equal(ui.featureMenuButtons.memory.parentElement, null);
    toolbar.remove();
    installToolbar(baseConfig, state);
    toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    ui = toolbar.__gcaUi;
    assert.equal(ui.menuVisibilityToggles.memory.checked, false);
    assert.equal(ui.featureMenuButtons.memory.parentElement, null, "hidden menu keys remain hidden after reinjection");
    assert.equal(ui.featureToggles.memory.checked, true, "menu visibility does not alter the feature execution switch");
    assert.equal(ui.memoryButton.disabled, false, "a visible feature remains enabled when its execution gate is on");
  });
});

test("model diagnostics display redacted Codex relay configuration without credential values", () => {
  withFakeDom(() => {
    const providerConfig = {
      status: "configured", providerId: "relay", providerName: "Private Relay", baseUrl: "https://relay.example/v1",
      model: "gpt-6.3-astra", wireApi: "responses", envKeyName: "RELAY_API_KEY", envKeyPresent: true,
      usageUrlConfigured: true, protocolNote: "Responses config; runtime compatibility pending"
    };
    installToolbar(baseConfig, { host: { appServer: { providerConfig: local(providerConfig) } }, task: {}, team: {} });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "模型/权限");
    assert.match(toolbar.shadowRoot.textContent, /Private Relay/);
    assert.match(toolbar.shadowRoot.textContent, /https:\/\/relay\.example\/v1/);
    assert.match(toolbar.shadowRoot.textContent, /RELAY_API_KEY · 本进程可见/);
    assert.match(toolbar.shadowRoot.textContent, /已配置（未代表请求成功）/);
    assert.doesNotMatch(toolbar.shadowRoot.textContent, /super-secret-value/);
  });
});

test("appearance panel exposes launcher and telemetry size opacity and offset controls", () => {
  withFakeDom(() => {
    installToolbar(baseConfig);
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "设置");
    const ui = toolbar.__gcaUi;
    assert.equal(ui.activePanel, "appearance");
    assert.match(toolbar.shadowRoot.textContent, /菜单宽度/);
    assert.match(toolbar.shadowRoot.textContent, /状态栏透明度/);
    assert.ok(toolbar.shadowRoot.querySelectorAll("input").some((input) => input.getAttribute("data-appearance-key") === "launcherWidth"));
    const layout = toolbar.shadowRoot.querySelectorAll("select").find((item) => item.getAttribute("data-appearance-key") === "launcherLayout");
    assert.ok(layout);
    assert.equal(layout.value, "adaptive");
    layout.value = "compact";
    layout.dispatch("change");
    assert.equal(ui.appearance.launcherLayout, "compact");
    assert.equal(ui.launcher.getAttribute("data-layout"), "compact");
    assert.equal(JSON.parse(globalThis.window.localStorage.getItem("gca-toolbar-appearance-v1")).launcherLayout, "compact");
    assert.ok(toolbar.shadowRoot.querySelectorAll("input").some((input) => input.getAttribute("data-appearance-key") === "metricsOffsetY"));
    const styleText = [...toolbar.shadowRoot.children].find((item) => item.tagName === "STYLE")?.textContent || "";
    assert.match(styleText, /\.launcher \.appearance-button \{ position:static/);
    assert.doesNotMatch(styleText, /\.launcher \.appearance-button \{ position:sticky/);
  });
});


test("appearance theme mode persists and applies shared light/dark/system tokens", () => {
  withFakeDom(() => {
    installToolbar(baseConfig);
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "设置");
    const ui = toolbar.__gcaUi;
    const theme = toolbar.shadowRoot.querySelectorAll("select").find((item) => item.getAttribute("aria-label") === "助手统一主题");
    assert.ok(theme);
    assert.equal(theme.value, "system");
    theme.value = "dark";
    theme.dispatch("change");
    assert.equal(toolbar.getAttribute("data-theme"), "dark");
    assert.equal(ui.appearance.themeMode, "dark");
    const styleText = [...toolbar.shadowRoot.children].find((item) => item.tagName === "STYLE")?.textContent || "";
    assert.match(styleText, /--gca-surface:#17212f/);
    assert.match(styleText, /--gca-control:#263244/);
  });
});

test("launcher width settings above 360px take effect and remain within the viewport", () => {
  withFakeDom(() => {
    installToolbar(baseConfig);
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const ui = toolbar.__gcaUi;
    clickButton(toolbar, "设置");
    const widthInput = toolbar.shadowRoot.querySelectorAll("input")
      .find((input) => input.getAttribute("data-appearance-key") === "launcherWidth");

    widthInput.value = "480";
    widthInput.dispatch("input");
    assert.equal(ui.launcher.style.width, "min(480px, var(--gca-launcher-width, 480px))");

    widthInput.value = "720";
    widthInput.dispatch("input");
    globalThis.window.innerWidth = 600;
    globalThis.window.dispatch("resize");
    assert.equal(ui.launcher.style.width, "min(576px, var(--gca-launcher-width, 720px))");
    assert.equal(ui.launcher.style.left, "calc(12px + var(--gca-launcher-offset-x, 0px))");
  });
});

test("appearance preferences toggle telemetry fields, allow a screen anchor, and drag overlays when enabled", () => {
  withFakeDom(() => {
    installToolbar(baseConfig);
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const ui = toolbar.__gcaUi;
    clickButton(toolbar, "设置");
    const toggles = toolbar.shadowRoot.querySelectorAll("input").filter((input) => input.getAttribute("data-appearance-metric"));
    assert.equal(toggles.length, 6);
    const roundsToggle = toggles.find((input) => input.getAttribute("data-appearance-metric") === "rounds");
    roundsToggle.checked = false;
    roundsToggle.dispatch("change");
    assert.equal(ui.metricRefs.rounds.box.hidden, true);
    assert.equal(ui.metricRefs.rounds.box.style.display, "none");
    assert.equal(ui.appearance.visibleMetrics.rounds, false);

    const opacityInput = toolbar.shadowRoot.querySelectorAll("input")
      .find((input) => input.getAttribute("data-appearance-key") === "launcherOpacity");
    opacityInput.value = "0.35";
    opacityInput.dispatch("input");
    assert.equal(ui.launcher.style.opacity, "0.35");
    assert.equal(ui.appearance.launcherOpacity, 0.35);
    const metricsOpacityInput = toolbar.shadowRoot.querySelectorAll("input")
      .find((input) => input.getAttribute("data-appearance-key") === "metricsOpacity");
    metricsOpacityInput.value = "0.42";
    metricsOpacityInput.dispatch("input");
    assert.equal(ui.metricsBar.style.opacity, "0.42");
    assert.equal(ui.host.style["--gca-metrics-opacity"], "0.42");
    const applyButton = [...toolbar.shadowRoot.querySelectorAll("button")]
      .find((button) => button.textContent === "确认并立即更新状态栏");
    assert.ok(applyButton);
    applyButton.click();
    assert.match(toolbar.shadowRoot.textContent, /状态栏显示字段和菜单透明度已立即更新/);
    const refreshedRoundsToggle = toolbar.shadowRoot.querySelectorAll("input")
      .find((input) => input.getAttribute("data-appearance-metric") === "rounds");
    assert.equal(refreshedRoundsToggle.checked, false);
    assert.equal(ui.metricRefs.rounds.box.hidden, true);

    const anchor = toolbar.shadowRoot.querySelectorAll("select").find((input) => input.getAttribute("data-appearance-key") === "anchorMode");
    anchor.value = "screen";
    anchor.dispatch("change");
    assert.equal(ui.appearance.anchorMode, "screen");
    assert.equal(ui.launcher.style.top, "calc(818px + var(--gca-launcher-offset-y, 0px))");

    const dragToggle = toolbar.shadowRoot.querySelectorAll("input").find((input) => input.getAttribute("data-appearance-key") === "dragEnabled");
    dragToggle.checked = true;
    dragToggle.dispatch("change");
    assert.equal(ui.appearance.dragEnabled, true);

    globalThis.window.dispatch("pointerdown", { button: 0, pointerId: 7, clientX: 20, clientY: 20 });
    assert.equal(ui.appearanceDrag, undefined);
    for (const listener of ui.launcherDragHandle.listeners.get("pointerdown") || []) {
      listener({ button: 0, pointerId: 7, clientX: 20, clientY: 20, preventDefault() {} });
    }
    globalThis.window.dispatch("pointermove", { pointerId: 7, clientX: 55, clientY: 48 });
    assert.equal(ui.appearance.launcherOffsetX, 35);
    assert.equal(ui.appearance.launcherOffsetY, 28);
    globalThis.window.dispatch("pointerup", { pointerId: 7 });
    assert.equal(ui.appearanceDrag, null);
    const saved = JSON.parse(globalThis.window.localStorage.getItem("gca-toolbar-appearance-v1"));
    assert.equal(saved.launcherOffsetX, 35);
    assert.equal(saved.launcherOffsetY, 28);
    assert.equal(saved.anchorMode, "screen");
  });
});

test("status bar visibility preferences survive toolbar reinjection", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig);
    let toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "设置");
    const roundsToggle = toolbar.shadowRoot.querySelectorAll("input")
      .find((input) => input.getAttribute("data-appearance-metric") === "rounds");
    roundsToggle.checked = false;
    roundsToggle.dispatch("change");
    const stepsToggle = toolbar.shadowRoot.querySelectorAll("input")
      .find((input) => input.getAttribute("data-appearance-metric") === "steps");
    stepsToggle.checked = false;
    stepsToggle.dispatch("change");
    assert.equal(toolbar.__gcaUi.metricRefs.rounds.box.hidden, true);
    assert.equal(toolbar.__gcaUi.metricRefs.steps.box.hidden, true);
    toolbar.remove();

    installToolbar(baseConfig);
    toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "设置");
    const restoredToggle = toolbar.shadowRoot.querySelectorAll("input")
      .find((input) => input.getAttribute("data-appearance-metric") === "rounds");
    assert.ok(restoredToggle);
    assert.equal(restoredToggle.checked, false);
    const restoredStepsToggle = toolbar.shadowRoot.querySelectorAll("input")
      .find((input) => input.getAttribute("data-appearance-metric") === "steps");
    assert.equal(restoredStepsToggle.checked, false);
    assert.equal(toolbar.__gcaUi.metricRefs.rounds.box.hidden, true);
    assert.equal(toolbar.__gcaUi.metricRefs.steps.box.hidden, true);
    assert.equal(toolbar.__gcaUi.metricRefs.rounds.box.style.display, "none");
    restoredToggle.checked = true;
    restoredToggle.dispatch("change");
    assert.equal(toolbar.__gcaUi.metricRefs.rounds.box.hidden, false);
    assert.equal(toolbar.__gcaUi.metricRefs.rounds.box.style.display, "");
    const saved = JSON.parse(globalThis.window.localStorage.getItem("gca-toolbar-appearance-v1"));
    assert.equal(saved.visibleMetrics.rounds, true);
    assert.equal(toolbar.__gcaUi.metricRefs.steps.box.hidden, true, "reenabling one field leaves the other disabled");
    restoredStepsToggle.checked = true;
    restoredStepsToggle.dispatch("change");
    assert.equal(toolbar.__gcaUi.metricRefs.steps.box.hidden, false);
    toolbar.remove();
    installToolbar(baseConfig);
    toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "设置");
    const reenabledToggle = toolbar.shadowRoot.querySelectorAll("input")
      .find((input) => input.getAttribute("data-appearance-metric") === "rounds");
    assert.equal(reenabledToggle.checked, true);
    assert.equal(toolbar.__gcaUi.metricRefs.rounds.box.hidden, false);
    assert.equal(toolbar.__gcaUi.metricRefs.steps.box.hidden, false);
    assert.equal(toolbar.__gcaUi.metricRefs.rounds.box.style.display, "");
  });
});

test("floating feature panel closes on Escape and outside pointer input", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig);
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const ui = toolbar.__gcaUi;
    clickButton(toolbar, "功能 ▾");
    globalThis.window.dispatch("keydown", { key: "Escape" });
    assert.equal(ui.panel.hidden, true);
    clickButton(toolbar, "功能 ▾");
    globalThis.window.dispatch("pointerdown", { target: document.editor, composedPath: () => [document.editor] });
    assert.equal(ui.panel.hidden, true);
  });
});

test("repeated toolbar injection keeps the fixed overlay mounted outside the composer", () => {
  withFakeDom((document) => {
    const first = installToolbar(baseConfig);
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "功能 ▾");
    const ui = toolbar.__gcaUi;
    installToolbar(baseConfig);
    assert.equal(document.getElementById("gpt-client-assistant-toolbar-root"), toolbar);
    assert.equal(toolbar.parentElement, document.body);
    assert.equal(toolbar.__gcaUi, ui);
    assert.equal(ui.panelOpen, true);
    assert.equal(first.installed, true);
  });
});

test("command feedback updates a rendered notice when the panel signature stays unchanged", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig);
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "模型/权限");
    const ui = toolbar.__gcaUi;
    const signature = ui.lastPanelSignature;
    const feedback = "操作已保存。宿主状态仍按实际读取结果显示。";

    const accepted = new Function("document", `return ${createCommandFeedbackExpression(feedback)}`)(document);
    assert.equal(accepted, true);
    assert.equal(ui.lastPanelSignature, signature);
    assert.equal(ui.noticeElement.textContent, feedback);

    installToolbar(baseConfig);
    assert.equal(ui.lastPanelSignature, signature);
    assert.equal(ui.noticeElement.textContent, feedback);
  });
});

test("idle and terminal task buttons open the new-task form and queue a selected open session", () => {
  for (const taskStatus of ["idle", "completed", "expired"]) {
    withFakeDom((document) => {
      installToolbar(baseConfig, {
        task: { status: taskStatus, objective: "previous task", taskId: `prior-${taskStatus}` },
        taskHistory: [],
        host: openSessions("session-alpha", "session-beta")
      });
      const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
      clickButton(toolbar, "更多工具");
      const ui = toolbar.__gcaUi;
      assert.equal(ui.monitorButton.textContent, "巡检");
      ui.monitorButton.click();
      assert.equal(ui.activePanel, "status");
      assert.equal(ui.panelOpen, true);

      const objectiveInput = toolbar.shadowRoot.querySelectorAll("textarea")
        .find((input) => input.getAttribute("aria-label") === "新任务目标");
      const sessionSelector = toolbar.shadowRoot.querySelectorAll("select")
        .find((select) => select.getAttribute("aria-label") === "新任务巡检目标会话");
      const startButton = toolbar.shadowRoot.querySelectorAll("button")
        .find((button) => button.textContent === "开始新任务");
      assert.ok(objectiveInput);
      assert.ok(sessionSelector);
      assert.equal(objectiveInput.maxLength, 4000);
      assert.equal(startButton.disabled, true);
      assert.deepEqual(sessionSelector.children.map((option) => option.value), ["", "session-alpha", "session-beta"]);
      sessionSelector.value = "session-beta";
      sessionSelector.dispatch("change");
      objectiveInput.value = "  Build the release checklist  ";
      objectiveInput.dispatch("input");
      assert.equal(startButton.disabled, false);
      startButton.click();

      const queued = globalThis.window.__gcaCommandQueue.at(-1);
      assert.equal(queued.type, "task.start");
      assert.equal(queued.objective, "Build the release checklist");
      assert.equal(queued.selectedSessionId, "session-beta");
      assert.equal(queued.acknowledgeUnresolvedOperations, false);
      assert.equal(queued.reviewEvidence, "");
      assert.match(ui.noticeElement.textContent, /新任务请求已提交/);

      installToolbar(baseConfig, {
        task: { status: "running", objective: "Build the release checklist", taskId: `started-${taskStatus}`, selectedSessionId: "session-beta" },
        taskHistory: [],
        host: openSessions("session-alpha", "session-beta")
      });
      assert.equal(ui.newTaskDraft, "");
      assert.equal(ui.pendingTaskStart, null);
    });
  }
});

test("unverified operation requires a checked manual-review acknowledgement and evidence", () => {
  const uncertainStates = [
    { task: { status: "idle", retryExecution: { status: "submission-unverified" } }, handoff: { status: "idle" } },
    { task: { status: "idle" }, handoff: { status: "creation-unverified" } },
    { task: { status: "idle" }, handoff: { status: "created-undelivered" } },
    { task: { status: "idle" }, handoff: { status: "delivery-unverified" } },
    { task: { status: "idle" }, handoff: { status: "delivery-manual-review" } },
    { task: { status: "idle" }, handoff: { status: "failed", creation: { definitelyNotCreated: false } } },
    { task: { status: "idle" }, handoff: { status: "delivery-failed", delivery: { definitelyNotDelivered: false } } }
  ];
  for (const snapshot of uncertainStates) {
    withFakeDom((document) => {
      installToolbar(baseConfig, {
        ...snapshot,
        task: { ...snapshot.task, status: "completed" },
        taskHistory: [],
        host: openSessions("session-review")
      });
      const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
      clickButton(toolbar, "状态");
      const ui = toolbar.__gcaUi;
      const objectiveInput = toolbar.shadowRoot.querySelectorAll("textarea")
        .find((input) => input.getAttribute("aria-label") === "新任务目标");
      const sessionSelector = toolbar.shadowRoot.querySelectorAll("select")
        .find((select) => select.getAttribute("aria-label") === "新任务巡检目标会话");
      const reviewCheckbox = toolbar.shadowRoot.querySelectorAll("input")
        .find((input) => input.getAttribute("aria-label") === "已人工检查客户端，并接受未核实操作结果保持不确定");
      const reviewEvidence = toolbar.shadowRoot.querySelectorAll("textarea")
        .find((input) => input.getAttribute("aria-label") === "人工检查依据");
      const startButton = toolbar.shadowRoot.querySelectorAll("button")
        .find((button) => button.textContent === "开始新任务");
      assert.ok(reviewCheckbox);
      assert.ok(reviewEvidence);
      sessionSelector.value = "session-review";
      sessionSelector.dispatch("change");
      objectiveInput.value = "start next task";
      objectiveInput.dispatch("input");
      reviewEvidence.value = "short";
      reviewEvidence.dispatch("input");
      assert.equal(startButton.disabled, true);
      startButton.click();
      assert.match(ui.noticeElement.textContent, /请先勾选已人工检查/);
      reviewCheckbox.checked = true;
      reviewCheckbox.dispatch("change");
      startButton.click();
      assert.match(ui.noticeElement.textContent, /至少需要 8 个字符/);
      assert.equal(globalThis.window.__gcaCommandQueue?.some((item) => item.type === "task.start") || false, false);
      reviewEvidence.value = "checked client and accepted uncertainty";
      reviewEvidence.dispatch("input");
      assert.equal(startButton.disabled, false);
      startButton.click();
      const queued = globalThis.window.__gcaCommandQueue.at(-1);
      assert.equal(queued.type, "task.start");
      assert.equal(queued.selectedSessionId, "session-review");
      assert.equal(queued.acknowledgeUnresolvedOperations, true);
      assert.equal(queued.reviewEvidence, "checked client and accepted uncertainty");
      assert.match(ui.noticeElement.textContent, /新任务请求已提交/);
    });
  }
});

test("pending retry or handoff cannot be bypassed with the manual-review checkbox", () => {
  const pendingStates = [
    { task: { status: "idle", retryExecution: { status: "pending" } }, handoff: { status: "idle" } },
    { task: { status: "idle", retryExecution: { status: "idle", awaitingOutcomeAttemptId: "attempt-1" } }, handoff: { status: "idle" } },
    { task: { status: "idle" }, handoff: { status: "creation-pending" } },
    { task: { status: "idle" }, handoff: { status: "delivery-pending" } }
  ];
  for (const snapshot of pendingStates) {
    withFakeDom((document) => {
      installToolbar(baseConfig, {
        ...snapshot,
        task: { ...snapshot.task, status: "expired" },
        taskHistory: [],
        host: openSessions("session-pending")
      });
      const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
      clickButton(toolbar, "状态");
      const objectiveInput = toolbar.shadowRoot.querySelectorAll("textarea")
        .find((input) => input.getAttribute("aria-label") === "新任务目标");
      const sessionSelector = toolbar.shadowRoot.querySelectorAll("select")
        .find((select) => select.getAttribute("aria-label") === "新任务巡检目标会话");
      const startButton = toolbar.shadowRoot.querySelectorAll("button")
        .find((button) => button.textContent === "开始新任务");
      assert.match(toolbar.shadowRoot.textContent, /仍有操作在处理中/);
      sessionSelector.value = "session-pending";
      sessionSelector.dispatch("change");
      objectiveInput.value = "start next task";
      objectiveInput.dispatch("input");
      assert.equal(startButton.disabled, true);
      startButton.click();
      assert.equal(globalThis.window.__gcaCommandQueue?.some((item) => item.type === "task.start") || false, false);
    });
  }
});

test("new task remains unavailable when no fresh open-session observation exists", () => {
  const staleHost = {
    openSessionIds: {
      value: ["closed-or-stale-session"],
      status: "observed",
      source: "loopback-cdp-ui-observation",
      observedAt: new Date(Date.now() - 31000).toISOString()
    }
  };
  withFakeDom((document) => {
    installToolbar(baseConfig, { task: { status: "idle" }, taskHistory: [], host: staleHost });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "状态");
    const sessionSelector = toolbar.shadowRoot.querySelectorAll("select")
      .find((select) => select.getAttribute("aria-label") === "新任务巡检目标会话");
    const objectiveInput = toolbar.shadowRoot.querySelectorAll("textarea")
      .find((input) => input.getAttribute("aria-label") === "新任务目标");
    const startButton = toolbar.shadowRoot.querySelectorAll("button")
      .find((button) => button.textContent === "开始新任务");
    assert.equal(sessionSelector.disabled, true);
    assert.equal(sessionSelector.children.length, 1);
    assert.match(sessionSelector.children[0].textContent, /暂无新鲜/);
    objectiveInput.value = "start next task";
    objectiveInput.dispatch("input");
    assert.equal(startButton.disabled, true);
    startButton.click();
    assert.equal(globalThis.window.__gcaCommandQueue?.some((item) => item.type === "task.start") || false, false);
  });
});

test("status and handoff views show selected inspection session and independent assistant reply state", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "running", objective: "current task", selectedSessionId: "session-target" },
      host: openSessions("session-target", "session-other"),
      handoff: {
        status: "delivered",
        delivery: { value: true, status: "observed", source: "handoff-adapter" },
        replyStatus: { value: "awaiting", status: "observed", source: "handoff-reply-observation" }
      }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "状态");
    assert.match(toolbar.shadowRoot.textContent, /巡检目标会话.*session-target/);
    assert.match(toolbar.shadowRoot.textContent, /助手回复状态.*等待回复/);
    clickButton(toolbar, "交接");
    assert.match(toolbar.shadowRoot.textContent, /新会话助手回复.*等待回复/);
    assert.match(toolbar.shadowRoot.textContent, /宿主已交付报告/);
  });
});

test("status and handoff views render the dynamic completion report with evidence", () => {
  withFakeDom((document) => {
    const dynamicReport = {
      status: "running",
      generatedAt: "2026-01-10T12:00:00.000Z",
      objective: "完成客户端闭环验证",
      selectedSessionId: "session-target",
      successfulInspections: 2,
      missedInspections: 1,
      completedItems: [{ item: "已完成会话选择接线", source: "host-observation", evidence: "页面路由已核验", observedAt: "2026-01-10T12:05:00.000Z" }],
      pendingItems: [{ item: "等待助手回复", source: "handoff-reply-observation", evidence: "报告已送达但回复未完成", observedAt: "2026-01-10T12:10:00.000Z" }],
      retryAttempts: [{ attemptId: "attempt-1" }],
      nextAction: "继续观测目标会话，必要时发送有证据续发"
    };
    installToolbar(baseConfig, {
      task: { status: "running", objective: "完成客户端闭环验证", selectedSessionId: "session-target", dynamicReport },
      host: openSessions("session-target"),
      handoff: {
        status: "delivered",
        delivery: { value: true, status: "observed", source: "handoff-adapter" },
        replyStatus: { value: "awaiting", status: "observed", source: "handoff-reply-observation" }
      }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "状态");
    const statusText = toolbar.shadowRoot.textContent;
    assert.match(statusText, /动态任务报告/);
    assert.match(statusText, /已完成会话选择接线/);
    assert.match(statusText, /等待助手回复/);
    assert.match(statusText, /成功 2 · 漏检 1/);
    assert.match(statusText, /继续观测目标会话/);
    clickButton(toolbar, "交接");
    assert.match(toolbar.shadowRoot.textContent, /动态报告摘要/);
    assert.match(toolbar.shadowRoot.textContent, /报告已送达但回复未完成/);
  });
});

test("dynamic report distinguishes empty recorded items from unavailable fields", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: {
        status: "running",
        dynamicReport: {
          status: "running",
          completedItems: [],
          pendingItems: [],
          nextAction: "等待新的宿主观测"
        }
      },
      host: {}
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "状态");
    const text = toolbar.shadowRoot.textContent;
    assert.match(text, /已完成事项/);
    assert.match(text, /未完成事项/);
    assert.match(text, /暂无已记录事项/);
    assert.match(text, /报告生成时间.*不可读取/);
  });
});

test("running task target can be changed only to a freshly observed open session", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "running", objective: "current task", selectedSessionId: "session-current" },
      host: openSessions("session-current", "session-next")
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "状态");
    const targetSelector = toolbar.shadowRoot.querySelectorAll("select")
      .find((select) => select.getAttribute("aria-label") === "当前任务巡检目标会话");
    assert.ok(targetSelector);
    assert.equal(targetSelector.value, "session-current");
    targetSelector.value = "session-next";
    targetSelector.dispatch("change");
    const queued = globalThis.window.__gcaCommandQueue.at(-1);
    assert.equal(queued.type, "task.select-session");
    assert.equal(queued.selectedSessionId, "session-next");
    assert.match(toolbar.__gcaUi.noticeElement.textContent, /后续巡检只检查所选的现有会话/);
  });
});

test("status panel shows at most the 20 latest archived tasks and their handoff reports", () => {
  withFakeDom((document) => {
    const taskHistory = Array.from({ length: 23 }, (_, index) => ({
      archivedAt: `2026-12-20T00:00:${String(index).padStart(2, "0")}.000Z`,
      task: { status: index === 22 ? "completed" : "expired", objective: `archived-objective-${index}` },
      handoff: index === 22 ? { status: "ready", report: "latest archived handoff report" } : { status: "unavailable" },
      ...(index === 22 ? { reviewAcknowledgement: { source: "user-provided-operation-review", evidence: "manually checked prior delivery status" } } : {})
    }));
    installToolbar(baseConfig, { task: { status: "completed", objective: "current task" }, taskHistory });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "状态");
    const text = toolbar.shadowRoot.textContent;
    assert.match(text, /当前保留 20 条任务记录（最多 20 条）/);
    assert.match(text, /archived-objective-22/);
    assert.match(text, /latest archived handoff report/);
    assert.match(text, /manually checked prior delivery status/);
    assert.doesNotMatch(text, /archived-objective-0/);
  });
});

test("a stale toolbar version is replaced so a new popup layout takes effect", () => {
  withFakeDom((document) => {
    const stale = document.createElement("div");
    stale.id = "gpt-client-assistant-toolbar-root";
    stale.__gcaToolbarVersion = "old-toolbar";
    document.form.appendChild(stale);
    const previousObserver = { disconnected: false, disconnect() { this.disconnected = true; } };
    globalThis.window.__gcaToolbarObserver = previousObserver;
    globalThis.window.__gcaToolbarHeartbeat = 42;
    installToolbar(baseConfig, { task: { status: "idle" }, host: {}, controls: {}, team: {} });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    assert.notEqual(toolbar, stale);
    assert.equal(toolbar.__gcaToolbarVersion, "0.4.4-feature-center-5");
    assert.equal(stale.parentElement, null);
    assert.equal(previousObserver.disconnected, true);
    assert.notEqual(globalThis.window.__gcaToolbarObserver, previousObserver);
  });
});

test("runtime-shaped local state renders wrapped controls and host token telemetry", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" },
      host: { metrics: {
        tokenUsage: { value: 125496034, status: "observed", source: "codex-app-server" },
        tokensPerSecond: { value: 72.861943, status: "observed", source: "rollout-jsonl" }
      } },
      controls: { puaEnabled: local(false), complexity: local("T2") },
      team: {
        enabled: local(false),
        roles: roleIds.map((id) => ({ id, enabled: local(id === "reviewer"), sessionId: local(null), availability: { value: null, status: "unavailable" } }))
      }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const text = toolbar.shadowRoot.textContent;
    assert.match(text, /PUA：本地关闭/);
    assert.match(text, /账号累计 Token/);
    assert.match(text, /125,496,034 tok/);
    assert.match(text, /72\.86 tok\/s/);
    assert.doesNotMatch(text, /72\.861943/);
    assert.match(text, /Codex App Server/);
    assert.match(text, /不可读取/);
    assert.equal(toolbar.shadowRoot.querySelectorAll("select")[0].value, "T2");
  });
});

test("account token usage explains the API-key-only App Server limitation", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" },
      host: {
        metrics: {
          tokenUsage: { value: null, status: "unavailable", source: "codex-app-server", observedAt: "2026-12-25T03:00:00.000Z" }
        },
        appServer: {
          authMode: { value: "apikey", status: "observed", source: "codex-app-server", observedAt: "2026-12-25T03:00:00.000Z" },
          errors: { value: { usage: "account usage endpoint unavailable" }, status: "observed", source: "codex-app-server", observedAt: "2026-12-25T03:00:00.000Z" }
        }
      },
      controls: {},
      team: { roles: [] }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const row = toolbar.__gcaUi.metricRefs.tokenUsage;
    assert.equal(row.valueElement.textContent, "不可读取");
    assert.match(row.sourceElement.textContent, /account\/usage\/read/);
    assert.match(row.sourceElement.textContent, /API Key 认证/);
    assert.match(row.sourceElement.textContent, /不支持 API-key-only 登录/);
    assert.match(row.sourceElement.textContent, /2026/);
  });
});

test("live metrics expose their source, session scope, and observation time", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" },
      host: {
        metrics: {
          tokensPerSecond: { value: 83.75, status: "observed", source: "rollout-jsonl", scope: "thread-12345678", observedAt: "2026-12-25T02:30:00.000Z" },
          cacheHitRate: { value: 95.3, status: "observed", source: "rollout-jsonl", scope: "thread-12345678", observedAt: "2026-12-25T02:30:00.000Z" },
          contextUsage: { value: 84.1, status: "observed", source: "rollout-jsonl", scope: "thread-12345678", observedAt: "2026-12-25T02:30:00.000Z" },
          tokenUsage: { value: null, status: "unavailable", source: "Codex App Server 账号累计用量未读取" }
        }
      },
      controls: {},
      team: { roles: [] }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const ui = toolbar.__gcaUi;
    for (const key of ["tokensPerSecond", "cacheHitRate", "contextUsage"]) {
      const source = ui.metricRefs[key].sourceElement.textContent;
      assert.match(source, /来源：本机当前会话 Rollout 记录/);
      assert.match(source, /范围：thread-12345678/);
      assert.match(source, /时间：/);
      assert.match(source, /2026/);
    }
    const accountSource = ui.metricRefs.tokenUsage.sourceElement.textContent;
    assert.match(accountSource, /账号级累计用量/);
    assert.match(accountSource, /不以本地线程累计 Token 替代账号累计用量/);
    assert.equal(ui.metricRefs.tokenUsage.valueElement.textContent, "不可读取");
    clickButton(toolbar, "状态");
    const statusPanelText = ui.panelBody.textContent;
    assert.match(statusPanelText, /实时指标与来源/);
    assert.match(statusPanelText, /来源：本机当前会话 Rollout 记录/);
    assert.match(statusPanelText, /范围：thread-12345678/);
    assert.match(statusPanelText, /时间：/);
    assert.match(statusPanelText, /账号级累计用量/);
  });
});

test("compact status-bar metrics expose provenance on hover and keyboard focus", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" },
      host: { metrics: {
        tokensPerSecond: { value: 83.75, status: "observed", source: "rollout-jsonl", scope: "thread-12345678", observedAt: "2026-12-25T02:30:00.000Z" }
      } },
      controls: {},
      team: { roles: [] }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const metric = toolbar.__gcaUi.metricRefs.tokensPerSecond.box;
    assert.match(metric.title, /来源：本机当前会话 Rollout 记录/);
    assert.match(metric.title, /范围：thread-12345678/);
    assert.match(metric.title, /时间：/);
    assert.match(metric.getAttribute("aria-label"), /83\.75/);
    assert.equal(metric.getAttribute("tabindex"), "0");
    assert.equal(metric.getAttribute("role"), "note");
  });
});

test("local telemetry appears when host metrics are unavailable and shows its uncertain source", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" },
      host: {
        metrics: { tokenUsage: { value: null, status: "unavailable", source: null } },
        localTelemetry: {
          confidence: { value: "recent-thread-unconfirmed", status: "observed", source: "state-db-recent" },
          metrics: { tokenUsage: { value: 1250, status: "observed", source: "rollout-jsonl" } }
        }
      },
      controls: {},
      team: { roles: [] }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    let text = toolbar.shadowRoot.textContent;
    assert.doesNotMatch(text, /1,250 tok/);
    assert.match(text, /账号累计 Token/);
    clickButton(toolbar, "记忆");
    text = toolbar.shadowRoot.textContent;
    assert.match(text, /最近本机会话 Token/);
    assert.match(text, /1250/);
    assert.match(text, /本机当前会话 Rollout 记录/);
  });
});

test("team panel unwraps and saves all five roles accepted by the runtime", async () => {
  let command;
  let teamPanelText;
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" }, host: {}, controls: {},
      team: {
        enabled: local(true), totalRecords: 4, records: [{ type: "saved", detail: { count: 5 }, source: "local-runtime", createdAt: "2026-01-01T00:00:00Z" }],
        roles: roleIds.map((id) => ({ id, enabled: local(id === "planner"), sessionId: local(`${id}-session`), availability: { value: false, status: "observed", source: "test-host" } }))
      }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "团队");
    teamPanelText = toolbar.shadowRoot.textContent;
    assert.match(teamPanelText, /协作开关已开启本地设置/);
    assert.doesNotMatch(teamPanelText, /历史会话绑定/);
    assert.doesNotMatch(teamPanelText, /会话绑定 ID/);
    assert.match(teamPanelText, /saved：/);
    clickButton(toolbar, "保存团队配置");
    command = globalThis.window.__gcaCommandQueue[0];
    assert.equal(command.type, "team.save");
    assert.deepEqual(command.roles.map((role) => role.id), roleIds);
    assert.equal(command.roles.length, 5);
    assert.equal(command.roles[0].enabled, true);
  });
  assert.ok(command.roles.every((role, index) => role.sessionId === `${roleIds[index]}-session`));

  const dataDir = await mkdtemp(path.join(os.tmpdir(), "gca-injector-team-contract-"));
  try {
    const runtime = new AssistantRuntime({ dataDir });
    await runtime.initialize();
    await runtime.dispatch(command);
    const saved = await runtime.snapshot();
    assert.equal(saved.team.roles[0].sessionId.value, "planner-session");
    assert.equal(saved.team.roles[0].enabled.value, true);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("team panel removes obsolete per-role foreground-session binding controls", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" },
      host: {
        sessionId: { value: "live-session-12345678", status: "observed", source: "loopback-cdp-ui-observation", observedAt: new Date().toISOString() },
        openSessionIds: { value: ["live-session-12345678"], status: "observed", source: "loopback-cdp-ui-observation", observedAt: new Date().toISOString() },
        appServer: {
          connection: { value: true, status: "observed", source: "codex-app-server" },
          commandSource: { value: "standalone-install", status: "observed", source: "codex-app-server" }
        }
      },
      controls: {},
      team: {
        roles: [],
        totalRecords: 1,
        records: [{
          event: "app-server-team-batch-created",
          createdAt: "2026-12-25T02:00:00.000Z",
          detail: { batchId: "team-batch-verify-1", batchDirectory: "C:\\GCA-Team-Output\\team-batch-verify-1" }
        }]
      }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "团队");
    assert.doesNotMatch(toolbar.shadowRoot.textContent, /历史实时会话编号/);
    assert.doesNotMatch(toolbar.shadowRoot.textContent, /会话绑定 ID/);
    assert.match(toolbar.shadowRoot.textContent, /Codex App Server/);
    assert.match(toolbar.shadowRoot.textContent, /App Server 启动器来源/);
    assert.match(toolbar.shadowRoot.textContent, /standalone-install/);
    assert.match(toolbar.shadowRoot.textContent, /独立线程团队执行/);
    assert.match(toolbar.shadowRoot.textContent, /核验最近批次（不重派）/);
    clickButton(toolbar, "核验最近批次（不重派）");
    assert.ok(globalThis.window.__gcaCommandQueue.some((command) => command.type === "team.batch.verify"));
  });
});

test("data panels explain why App Server and local telemetry fields are unavailable", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" },
      host: {
        appServer: {
          connection: { value: null, status: "unavailable", source: "codex-app-server" },
          errors: local({ connection: "CLI_NOT_FOUND" })
        },
        localTelemetry: {
          source: local("state-db-recent"),
          confidence: local("recent-thread-unconfirmed"),
          detail: local("LOCAL_STATE_DATABASE_UNAVAILABLE"),
          metrics: { tokenUsage: { value: null, status: "unavailable", source: "state-db-recent" } }
        }
      },
      controls: {}, team: { roles: [] }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "状态");
    assert.match(toolbar.shadowRoot.textContent, /本机遥测诊断/);
    assert.match(toolbar.shadowRoot.textContent, /本机 Codex 状态数据库暂不可读取/);
    clickButton(toolbar, "模型/权限");
    assert.match(toolbar.shadowRoot.textContent, /App Server 连接诊断/);
    assert.match(toolbar.shadowRoot.textContent, /未检测到 Codex CLI/);
  });
});

test("model panel shows App Server thread-level model, state and token usage evidence", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" },
      host: { appServer: {
        connection: local(true),
        threads: local([{
          id: "thread_visible_12345678", name: "Research task", model: "gpt-test-model",
          reasoningEffort: "high", status: { type: "active" }, tokenUsage: { total: 1200, last: { inputTokens: 400, outputTokens: 80 } }
        }]),
        selectedThread: { value: null, status: "unavailable" }
      } },
      controls: {}, team: { roles: [] }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "模型/权限");
    const text = toolbar.shadowRoot.textContent;
    assert.match(text, /最近线程明细/);
    assert.match(text, /gpt-test-model/);
    assert.match(text, /high/);
    assert.match(text, /inputTokens/);
    assert.match(text, /前台线程关联/);
    assert.match(text, /App Server 线程列表不自动等于当前前台会话/);
  });
});

test("team dispatch uses App Server mode and does not require a foreground source session", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" },
      host: { appServer: { connection: { value: true, status: "observed", source: "codex-app-server" }, version: { value: "1.0", status: "observed", source: "codex-app-server" } } },
      controls: {},
      team: {
        enabled: local(true),
        roles: roleIds.map((id) => ({ id, enabled: local(id === "planner"), sessionId: local(null) }))
      }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "团队");
    assert.match(toolbar.shadowRoot.textContent, /独立线程团队执行/);
    assert.match(toolbar.shadowRoot.textContent, /由 Codex App Server/);
    const objective = toolbar.shadowRoot.querySelectorAll("textarea")
      .find((item) => item.getAttribute("aria-label") === "团队统一任务目标");
    const outputDirectory = toolbar.shadowRoot.querySelectorAll("input")
      .find((item) => item.getAttribute("aria-label") === "团队协作统一输出目录");
    const workingDirectory = toolbar.shadowRoot.querySelectorAll("input")
      .find((item) => item.getAttribute("aria-label") === "团队项目工作目录");
    const materials = toolbar.shadowRoot.querySelectorAll("textarea")
      .find((item) => item.getAttribute("aria-label") === "团队协作统一资料与文件路径");
    assert.ok(objective && outputDirectory && workingDirectory && materials);
    objective.value = "Build and verify the shared workflow";
    objective.dispatch("input");
    outputDirectory.value = "F:/project/outputs";
    outputDirectory.dispatch("input");
    materials.value = "F:/project/source";
    materials.dispatch("input");
    clickButton(toolbar, "启动独立线程团队任务");

    const command = globalThis.window.__gcaCommandQueue.at(-1);
    assert.equal(command.type, "team.dispatch");
    assert.equal(command.mode, "app-server");
    assert.equal(command.sourceSessionId, undefined);
    assert.deepEqual(command.materialsAndPaths, ["F:/project/source"]);
    assert.equal(command.workingDirectory, "");
  });
});

test("team role cards are compact and show execution evidence instead of legacy bindings", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" }, host: {}, controls: {},
      team: { roles: roleIds.map((id) => ({
        id,
        label: id,
        enabled: local(false),
        sessionId: local(`${id}-session`),
        availability: { value: null, status: "unavailable", source: "本地设置" }
      })) }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "团队");
    const visit = (element) => [element, ...element.children.flatMap(visit)];
    const allElements = visit(toolbar.shadowRoot);
    const cards = allElements.filter((item) => item.tagName === "DETAILS" && item.className === "role-card");
    assert.equal(cards.length, 5);
    assert.equal(cards.every((card) => card.open !== true), true);
    const first = cards[0];
    assert.match(first.children[0].title, /真实线程身份/);
    assert.equal(visit(first).some((item) => item.tagName === "INPUT" && item.getAttribute("aria-label")?.includes("会话绑定")), false);
    const source = visit(first).find((item) => item.tagName === "SPAN" && item.className === "data-source");
    assert.equal(source.textContent, "线程身份：不可读取");
  });
});

test("retry UI emits agent queue payloads that map to the runtime retry contract", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, { task: { status: "running" }, host: {}, controls: {}, team: { roles: [] } });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "状态");
    const retryInput = toolbar.shadowRoot.querySelectorAll("textarea").find((item) => item.getAttribute("aria-label") === "已核验的重试结果证据");
    assert.ok(retryInput);
    retryInput.value = "客户端返回明确错误，并且没有产生任何进度";
    clickButton(toolbar, "记录无效重试");
    retryInput.value = "报告已经核验并完成";
    clickButton(toolbar, "记录有效进展");
    assert.deepEqual(globalThis.window.__gcaCommandQueue.map(({ type, outcome, evidence }) => ({ type, outcome, evidence })), [
      { type: "retry.record", outcome: "invalid", evidence: "客户端返回明确错误，并且没有产生任何进度" },
      { type: "retry.record", outcome: "progress", evidence: "报告已经核验并完成" }
    ]);
  });
});

test("PUA and complexity local settings alter inserted prompt text without claiming host model changes", () => {
  withFakeDom((document) => {
    globalThis.HTMLTextAreaElement = FakeElement;
    installToolbar({ toolbarTitle: "助手", actions: [{ id: "status", label: "核验", prompt: "检查当前状态" }] }, {
      task: { status: "idle" },
      host: {},
      controls: { puaEnabled: local(true), complexity: local("T2") },
      team: { roles: [] }
    }, buildPuaPrompt);
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "核验");
    assert.match(document.editor.value, /本地 PUA 执行协议/);
    assert.match(document.editor.value, /诊断先行/);
    assert.match(document.editor.value, /任务复杂度 T2/);
    assert.match(document.editor.value, /不修改宿主模型/);
    assert.doesNotMatch(document.editor.value, /模型已切换|权限已生效/);
  });
  withFakeDom((document) => {
    globalThis.HTMLTextAreaElement = FakeElement;
    installToolbar({ toolbarTitle: "助手", actions: [{ id: "status", label: "核验", prompt: "检查当前状态" }] }, {
      task: { status: "idle" },
      host: {},
      controls: { featuresEnabled: local(false), features: { pua: local(true) }, puaEnabled: local(true), complexity: local("T2") },
      team: { roles: [] }
    }, buildPuaPrompt);
    clickButton(document.getElementById("gpt-client-assistant-toolbar-root"), "核验");
    assert.equal(document.editor.value, "检查当前状态", "global feature off prevents local prompt injection");
  });
});


test("feature checkboxes persist local settings and disable their real action buttons", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" },
      host: {},
      controls: {
        featuresEnabled: local(true),
        features: {
          monitor: local(false), team: local(true), handoff: local(false), memory: local(false), pua: local(false)
        },
        puaEnabled: local(true)
      },
      team: {}
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const ui = toolbar.__gcaUi;
    clickButton(toolbar, "更多工具");
    assert.equal(ui.featuresEnabledCheckbox.checked, true);
    assert.deepEqual(ui.featureToggleRows.children.map((row) => row.getAttribute("data-feature-id")), ["monitor", "team", "handoff", "memory", "pua"]);
    assert.deepEqual(ui.featureToggleRows.children.map((row) => row.getAttribute("data-feature-category")), ["任务管理", "协作执行", "任务管理", "知识管理", "执行策略"]);
    assert.ok(ui.featureToggleRows.children.every((row) => row.children[1].children.length === 3), "each feature shows category, label and effect");
    assert.equal(ui.featureToggles.monitor.checked, false);
    assert.equal(ui.featureToggles.team.checked, true);
    assert.equal(ui.monitorButton.disabled, true);
    assert.equal(ui.selectSessionButton.disabled, true);
    assert.equal(ui.primaryTeamButton.disabled, false);
    assert.equal(ui.handoffButton.disabled, true);
    assert.equal(ui.memoryButton.disabled, true);
    assert.equal(ui.puaButton.disabled, true);
    assert.equal(ui.puaEnabledCheckbox.checked, true);
    assert.equal(ui.puaEnabledCheckbox.disabled, true);
    ui.puaEnabledCheckbox.checked = false;
    ui.puaEnabledCheckbox.dispatch("change");
    assert.ok(globalThis.window.__gcaCommandQueue.some(({ type, enabled }) => type === "controls.set-pua" && enabled === false));
    globalThis.window.__gcaCommandQueue.length = 0;

    ui.featuresEnabledCheckbox.checked = false;
    ui.featuresEnabledCheckbox.dispatch("change");
    ui.featureToggles.monitor.checked = true;
    ui.featureToggles.monitor.dispatch("change");
    assert.deepEqual(globalThis.window.__gcaCommandQueue.map(({ type, enabled, feature }) => ({ type, enabled, feature })), [
      { type: "controls.set-features-enabled", enabled: false, feature: undefined },
      { type: "controls.set-feature", enabled: true, feature: "monitor" }
    ]);
  });
});


test("PUA module selector queues only the approved local module identifiers", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, { task: { status: "idle" }, host: {}, controls: { puaEnabled: local(true), puaModule: local("core") }, team: {} });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "更多工具");
    const select = toolbar.shadowRoot.querySelectorAll("select").find((item) => item.getAttribute("aria-label") === "本地 PUA 执行模块");
    assert.ok(select);
    assert.deepEqual(select.children.map((option) => option.value), ["core", "debugging", "evidence", "again", "done-check", "p7", "p9", "p10", "bounded-loop"]);
    select.value = "evidence";
    select.dispatch("change");
    assert.deepEqual(globalThis.window.__gcaCommandQueue.map(({ type, module }) => ({ type, module })), [
      { type: "controls.set-pua-module", module: "evidence" }
    ]);
  });
});

test("complexity control uses the toolbar-agent contract for runtime value mapping", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, { task: { status: "idle" }, host: {}, controls: { complexity: local("T3") }, team: { roles: [] } });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "更多工具");
    const select = toolbar.shadowRoot.querySelectorAll("select")[0];
    select.value = "T1";
    select.dispatch("change");
    assert.deepEqual(globalThis.window.__gcaCommandQueue.map(({ type, complexity }) => ({ type, complexity })), [
      { type: "controls.set-complexity", complexity: "T1" }
    ]);
  });
});

test("handoff panel reads verified runtime report content and keeps delivery separate", () => {
  withFakeDom((document) => {
    const content = `verified local handoff ${"detail ".repeat(1800)}`;
    installToolbar(baseConfig, {
      task: { status: "running" }, host: {}, controls: {}, team: { roles: [] },
      handoff: {
        status: "report-ready",
        report: { status: "ready", content, source: "local-runtime-records", verified: true },
        creation: { value: null, status: "unavailable", source: null },
        delivery: { value: null, status: "unavailable", source: null },
        oldSessionId: "old-host-session", newSessionId: null, reportDelivered: false,
        evidence: [{ status: "unavailable", source: "local-runtime", attemptedAt: "2026-01-01T00:00:00Z", detail: "host create unavailable" }]
      }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "交接");
    const text = toolbar.shadowRoot.textContent;
    assert.match(text, /local-runtime-records/);
    assert.match(text, /屏幕预览已截断/);
    assert.match(text, /宿主已创建新会话/);
    assert.match(text, /宿主已交付报告/);
    assert.doesNotMatch(text, /报告已交付/);
    assert.equal(globalThis.window.__gcaCommandQueue[0].type, "handoff.generate");
  });
});

test("safe handoff retry appears only when the previous create attempt definitely made no session", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" }, host: {}, controls: {}, team: {},
      handoff: {
        status: "failed",
        report: { status: "ready", verified: true, content: "A report with enough content for a safe handoff retry action." },
        creation: { value: false, status: "observed", definitelyNotCreated: true, source: "test-host" }
      }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "交接");
    clickButton(toolbar, "安全重试新会话创建");
    assert.equal(globalThis.window.__gcaCommandQueue.at(-1).type, "handoff.retry");
  });

  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: { status: "idle" }, host: {}, controls: {}, team: {},
      handoff: {
        status: "creation-unverified",
        report: { status: "ready", verified: true, content: "A report with enough content for an uncertain handoff result." },
        creation: { value: null, status: "unavailable", source: "test-host" }
      }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "交接");
    assert.equal(toolbar.shadowRoot.querySelectorAll("button").some((button) => button.textContent === "安全重试新会话创建"), false);
  });
});

test("retry status and safe-submit action render only after definite not-submitted evidence", () => {
  withFakeDom((document) => {
    installToolbar(baseConfig, {
      task: {
        status: "running",
        retryExecution: { status: "failed", retryNumber: 1, definitelyNotSubmitted: true, source: "loopback-cdp-ui", evidence: "发送控件不存在" }
      },
      host: {}, controls: {}, team: {}
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "状态");
    assert.match(toolbar.shadowRoot.textContent, /续发序号/);
    assert.match(toolbar.shadowRoot.textContent, /发送控件不存在/);
    clickButton(toolbar, "安全重试未提交的续发消息");
    assert.equal(globalThis.window.__gcaCommandQueue.at(-1).type, "retry.submit");
  });
});

test("prior valid report panel shows source and only queues a substantive report with evidence", () => {
  withFakeDom((document) => {
    const priorContent = "此前经用户核验的有效报告，包含已完成事项、关键证据和下一步安排。";
    installToolbar(baseConfig, {
      task: {
        status: "running",
        validReport: {
          status: "user-provided",
          content: priorContent,
          source: "user-provided-report",
          observedAt: "2026-12-21T12:00:00.000Z",
          evidence: "用户确认这是当前任务此前有效报告"
        }
      },
      host: {}, controls: {}, team: { roles: [] }
    });
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    clickButton(toolbar, "状态");
    let text = toolbar.shadowRoot.textContent;
    assert.match(text, /此前有效报告/);
    assert.match(text, /用户提供/);
    assert.match(text, /user-provided-report/);
    assert.match(text, /此前经用户核验的有效报告/);

    const reportInput = toolbar.shadowRoot.querySelectorAll("textarea").find((input) => input.getAttribute("aria-label") === "此前有效报告内容（用户提供）");
    const evidenceInput = toolbar.shadowRoot.querySelectorAll("textarea").find((input) => input.getAttribute("aria-label") === "此前有效报告的来源证据");
    assert.equal(reportInput.maxLength, 12000);
    reportInput.value = "太短";
    evidenceInput.value = "短证据";
    clickButton(toolbar, "保存此前有效报告");
    assert.equal(globalThis.window.__gcaCommandQueue?.length || 0, 0);

    reportInput.value = "完整且有实质内容的此前有效报告，保留已核验结果、证据、未完成事项和建议的下一步。";
    evidenceInput.value = "用户确认了报告来源和有效性";
    clickButton(toolbar, "保存此前有效报告");
    assert.deepEqual(globalThis.window.__gcaCommandQueue.map(({ type, content, evidence }) => ({ type, content, evidence })), [
      {
        type: "task.set-valid-report",
        content: "完整且有实质内容的此前有效报告，保留已核验结果、证据、未完成事项和建议的下一步。",
        evidence: "用户确认了报告来源和有效性"
      }
    ]);
  });
});




test("effective feature switches synchronize every menu action and keep per-feature preferences editable", () => {
  withFakeDom((document) => {
    const snapshot = (globalEnabled, overrides = {}, teamEnabled = true) => ({
      task: { status: "idle" },
      host: {},
      controls: {
        featuresEnabled: local(globalEnabled),
        features: {
          monitor: local(true), team: local(true), handoff: local(true),
          memory: local(true), pua: local(true), ...overrides
        },
        puaEnabled: local(true)
      },
      team: { enabled: local(teamEnabled) }
    });
    installToolbar(baseConfig, snapshot(true));
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const ui = toolbar.__gcaUi;
    const menuButtons = [
      ["monitor", ui.selectSessionButton],
      ["monitor", ui.monitorButton],
      ["team", ui.primaryTeamButton],
      ["handoff", ui.handoffButton],
      ["memory", ui.memoryButton],
      ["pua", ui.puaButton]
    ];
    for (const [feature, button] of menuButtons) {
      assert.equal(button.disabled, false, `${feature} starts enabled`);
      assert.equal(button.getAttribute("data-feature-enabled"), "true");
      assert.equal(button.getAttribute("aria-disabled"), "false");
    }

    installToolbar(baseConfig, snapshot(true, {
      monitor: local(false), team: local(false), handoff: local(false),
      memory: local(false), pua: local(false)
    }));
    for (const [feature, button] of menuButtons) {
      assert.equal(button.disabled, true, `${feature} menu action follows its individual switch`);
      assert.equal(button.getAttribute("data-feature-enabled"), "false");
      assert.equal(button.getAttribute("aria-disabled"), "true");
      assert.match(button.title, /功能已关闭/);
    }
    for (const checkbox of Object.values(ui.featureToggles)) {
      assert.equal(checkbox.disabled, false, "individual preferences remain editable when a feature is off");
    }

    installToolbar(baseConfig, snapshot(false));
    for (const [feature, button] of menuButtons) {
      assert.equal(button.disabled, true, `${feature} menu action follows the global switch`);
      assert.equal(button.getAttribute("data-feature-enabled"), "false");
    }
    for (const checkbox of Object.values(ui.featureToggles)) {
      assert.equal(checkbox.disabled, false, "global off must not lock individual preference configuration");
    }

    installToolbar(baseConfig, snapshot(true));
    for (const [feature, button] of menuButtons) {
      assert.equal(button.disabled, false, `${feature} menu action is restored after re-enable`);
      assert.equal(button.getAttribute("data-feature-enabled"), "true");
      assert.equal(button.getAttribute("aria-disabled"), "false");
      assert.doesNotMatch(button.title, /功能已关闭/);
    }

    installToolbar(baseConfig, snapshot(true, {}, false));
    assert.equal(ui.primaryTeamButton.disabled, false, "team settings stay reachable to re-enable the local preference");
    assert.equal(ui.primaryTeamButton.getAttribute("data-local-preference-enabled"), "false");
    assert.match(ui.primaryTeamButton.title, /团队协作本地偏好已关闭/);
    assert.match(ui.primaryTeamButton.getAttribute("aria-label"), /点击进入设置/);
  });
});


test("team local collaboration preference gates execution but leaves its settings menu reachable", () => {
  withFakeDom((document) => {
    const state = (enabled) => ({
      task: { status: "idle" },
      host: { appServer: { connection: { value: true, status: "observed", source: "test-host" } } },
      controls: {
        featuresEnabled: local(true),
        features: { monitor: local(true), team: local(true), handoff: local(true), memory: local(true), pua: local(true) }
      },
      team: { enabled: local(enabled), roles: [] }
    });
    installToolbar(baseConfig, state(false));
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    const ui = toolbar.__gcaUi;
    assert.equal(ui.primaryTeamButton.disabled, false);
    assert.equal(ui.primaryTeamButton.getAttribute("data-local-preference-enabled"), "false");
    ui.primaryTeamButton.dispatch("click");
    let dispatch = ui.panelBody.querySelectorAll("button").find(button => button.textContent === "启动独立线程团队任务");
    assert.ok(dispatch);
    assert.equal(dispatch.disabled, true, "local team preference off blocks execution");

    installToolbar(baseConfig, state(true));
    ui.refreshButton.dispatch("click");
    dispatch = ui.panelBody.querySelectorAll("button").find(button => button.textContent === "启动独立线程团队任务");
    assert.equal(dispatch.disabled, false, "re-enabling the local team preference restores execution when App Server is observed");
    assert.equal(ui.primaryTeamButton.getAttribute("data-local-preference-enabled"), "true");
  });
});
