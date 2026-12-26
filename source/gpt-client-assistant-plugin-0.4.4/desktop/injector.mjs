import { FEATURE_REGISTRY } from "./feature-gates.mjs";
/**
 * Installs a compact composer launcher and floating feature panel through CDP.
 * Local controls are sent to the Node host through window.__gcaCommandQueue.
 * Composer prompts stay in a separate, explicitly user-reviewed section.
 */
export function installToolbar(actionsConfig, runtimeState = null, buildPuaPrompt = null, featureRegistry = FEATURE_REGISTRY) {
  const ROOT_ID = "gpt-client-assistant-toolbar-root";
  const MARKER = "data-gpt-client-assistant-toolbar";
  const TOOLBAR_VERSION = "0.4.4-feature-center-5";
  const LAUNCHER_OFFSET = 42;
  // Keep the launcher short by default so it does not cover the host composer.
  // Third-party themes can override these CSS variables on the toolbar host.
  const previousHost = document.getElementById(ROOT_ID);
  if (previousHost && previousHost.__gcaToolbarVersion !== TOOLBAR_VERSION) {
    try { window.__gcaToolbarObserver?.disconnect(); } catch (_) {}
    try {
      if (window.__gcaToolbarHeartbeat) window.clearInterval?.(window.__gcaToolbarHeartbeat);
    } catch (_) {}
    try { delete window.__gcaToolbarObserver; } catch (_) { window.__gcaToolbarObserver = null; }
    try { delete window.__gcaToolbarHeartbeat; } catch (_) { window.__gcaToolbarHeartbeat = null; }
    previousHost.remove();
  }
  const TEAM_ROLES = [
    { id: "planner", label: "规划" },
    { id: "researcher", label: "研究" },
    { id: "implementer", label: "实施" },
    { id: "reviewer", label: "复审" },
    { id: "tester", label: "测试" }
  ];
  const stateRef = { current: runtimeState && typeof runtimeState === "object" ? runtimeState : {} };
  const state = {};
  for (const key of ["task", "taskHistory", "host", "controls", "team", "handoff"]) {
    Object.defineProperty(state, key, { get: () => stateRef.current?.[key] });
  }
  const stateLabels = {
    running: "巡检中",
    active: "运行中",
    paused: "已暂停",
    inactive: "未启动",
    completed: "已完成",
    expired: "已超时",
    blocked: "阶段门控阻止",
    interrupted: "已中断",
    unverified: "未核验",
    delivered: "宿主已受理/已送达",
    pending: "等待派发",
    unavailable: "不可读取",
    idle: "未启动",
    unknown: "未知",
    ready: "已就绪",
    "report-ready": "报告已生成",
    created: "新会话已创建",
    submitted: "续发已提交",
    "submitted-after-stop": "停止后收到提交回执",
    "attempt-unavailable": "客户端续发能力不可用",
    "submission-unverified": "续发结果无法核验",
    "delivery-unverified": "报告已发送但交付无法核验",
    "delivery-failed": "报告投递确认失败",
    "creation-unverified": "会话创建结果无法核验",
    "created-undelivered": "新会话已创建，报告未核验交付",
    "retry-reset": "安全重试",
    "created-undelivered": "新会话已创建，报告未交付",
    "report-unavailable": "缺少报告生成条件",
    "attempt-unavailable": "宿主交接能力不可用",
    "create-unavailable": "宿主新建会话能力不可用",
    "delivery-unavailable": "宿主报告交付能力不可用",
    awaiting: "等待回复",
    responding: "正在回复",
    responded: "已回复",
    "user-provided": "用户提供",
    observed: "宿主读取",
    failed: "失败",
    missed: "漏检"
  };

  const isVisible = (element) => {
    if (!element || !element.isConnected) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };

  const findComposer = () => {
    // Search the active document and open Shadow DOM roots. Codex can replace
    // its editor implementation without changing the outer page document.
    const selector = '[contenteditable]:not([contenteditable="false"]), [data-lexical-editor="true"], [data-slate-editor="true"], textarea, [role="textbox"]';
    const roots = [document];
    const visited = new Set();
    const candidates = [];
    while (roots.length) {
      const root = roots.pop();
      if (!root || visited.has(root)) continue;
      visited.add(root);
      try { candidates.push(...root.querySelectorAll(selector)); } catch (_) {}
      let descendants = [];
      try { descendants = root.querySelectorAll("*"); } catch (_) {}
      for (const element of descendants) {
        if (element.shadowRoot) roots.push(element.shadowRoot);
      }
    }
    const eligible = candidates.filter((element) => {
      if (!isVisible(element) || element.closest?.(`#${ROOT_ID}`)) return false;
      if (element.getAttribute?.("aria-disabled") === "true" || element.getAttribute?.("contenteditable") === "false") return false;
      const rect = element.getBoundingClientRect();
      return rect.width >= 180 && rect.height >= 18;
    });
    if (!eligible.length) return null;

    const score = (element) => {
      const text = [
        element.getAttribute("placeholder"),
        element.getAttribute("aria-label"),
        element.getAttribute("data-placeholder"),
        element.getAttribute("data-testid"),
        element.getAttribute("name")
      ].filter(Boolean).join(" ").toLowerCase();
      let value = 0;
      if (/message|prompt|composer|输入|发送|消息|询问/.test(text)) value += 10;
      if (element.matches?.('[contenteditable]:not([contenteditable="false"])')) value += 5;
      if (element.closest("form")) value += 3;
      const rect = element.getBoundingClientRect();
      value += Math.min(rect.width / 300, 3);
      return value;
    };
    eligible.sort((a, b) => score(b) - score(a));
    return eligible[0];
  };

  const applyLocalPromptPreferences = (prompt) => {
    const globalEnabled = unwrap(state.controls?.featuresEnabled, true) !== false;
    if (!globalEnabled) return prompt;
    const puaFeatureEnabled = unwrap(state.controls?.features?.pua, true) !== false;
    const puaEnabled = puaFeatureEnabled && unwrap(state.controls?.puaEnabled, false) === true;
    const complexity = unwrap(state.controls?.complexity, "T3");
    const puaModule = unwrap(state.controls?.puaModule, "core");
    if (puaEnabled && typeof buildPuaPrompt === "function") return buildPuaPrompt(prompt, complexity, puaModule);
    const complexityInstructions = {
      T1: "按简单任务处理，优先直接完成，并简要核验结果。",
      T2: "按中等复杂度处理，先列关键步骤，再完成并复核。",
      T3: "按复杂任务处理，分阶段执行，核对跨模块结果并记录未完成事项。"
    };
    const preferences = [];
    if (puaEnabled) preferences.push("本地 PUA 执行偏好已开启：主动推进、停止重复试错、以证据闭环；不得虚报结果或绕过权限。");
    if (complexityInstructions[complexity]) preferences.push(`任务复杂度 ${complexity}，${complexityInstructions[complexity]}`);
    if (!preferences.length) return prompt;
    return `${prompt}\n\n助手本地执行偏好（不修改宿主模型、权限或参数）\n${preferences.join("\n")}`;
  };

  const insertPrompt = (editor, prompt) => {
    if (typeof prompt !== "string" || !prompt.trim()) return false;
    const promptWithPreferences = applyLocalPromptPreferences(prompt);
    editor.focus();
    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      const prototype = editor instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      const start = editor.selectionStart ?? editor.value.length;
      const end = editor.selectionEnd ?? editor.value.length;
      const next = editor.value.slice(0, start) + promptWithPreferences + editor.value.slice(end);
      if (setter) setter.call(editor, next);
      else {
        editor.value = next;
        // Lightweight DOM harnesses may model the Composer as a textarea-like
        // element without a native value setter. Keep their visible text in
        // sync while real textarea/input elements continue using `value`.
        if (editor.tagName !== "TEXTAREA" && editor.tagName !== "INPUT"
            && typeof editor.textContent === "string") editor.textContent = next;
      }
      const caret = start + promptWithPreferences.length;
      editor.setSelectionRange(caret, caret);
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: promptWithPreferences }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }

    const canCreateRange = typeof document.createRange === "function";
    const selection = window.getSelection?.();
    if (selection && canCreateRange) {
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, promptWithPreferences);
    } catch (_) {}
    if (!inserted) {
      const selectionNow = window.getSelection?.();
      if (!canCreateRange) {
        const textNode = document.createTextNode?.(promptWithPreferences);
        if (textNode && typeof editor.appendChild === "function") editor.appendChild(textNode);
        else editor.textContent = `${editor.textContent || ""}${promptWithPreferences}`;
        inserted = true;
      }
      if (inserted) {
        editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: promptWithPreferences }));
        return true;
      }
      if (!selectionNow || !selectionNow.rangeCount) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        selectionNow?.addRange(range);
      }
      const textNode = document.createTextNode(promptWithPreferences);
      const range = selectionNow?.getRangeAt(0);
      if (range) {
        range.deleteContents();
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        selectionNow.removeAllRanges();
        selectionNow.addRange(range);
      } else {
        editor.appendChild(textNode);
      }
    }
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: promptWithPreferences }));
    return true;
  };

  const findMount = (editor) => {
    const form = editor.closest("form");
    if (form) return form;
    const tagged = editor.closest('[data-testid*="composer"], [class*="composer" i]');
    if (tagged) return tagged;
    let node = editor.parentElement;
    for (let depth = 0; node && depth < 5; depth += 1, node = node.parentElement) {
      const rect = node.getBoundingClientRect();
      if (rect.width >= 260 && rect.height >= 55 && rect.height <= 420) return node;
    }
    return editor.parentElement;
  };

  const formatState = (value) => {
    if (value === null || typeof value === "undefined" || value === "") return "不可读取";
    if (typeof value === "boolean") return value ? "是" : "否";
    if (typeof value === "string" || typeof value === "number") return String(value);
    if (typeof value === "object") {
      try { return JSON.stringify(value).slice(0, 4000); } catch (_) { return "不可读取"; }
    }
    return "不可读取";
  };

  const unwrap = (value, fallback = null) => {
    if (value && typeof value === "object" && !Array.isArray(value)
        && Object.prototype.hasOwnProperty.call(value, "value")) return value.value;
    return typeof value === "undefined" ? fallback : value;
  };

  const metricSourceLabel = (source, status = "available") => ({
    "rollout-jsonl": "本机当前会话 Rollout 记录",
    "state-db-recent": "本机 Codex 状态数据库（最近线程，未确认）",
    "codex-app-server": "Codex App Server",
    "local-feature-disabled": "本地功能总开关关闭",
    "local-saved": "本地设置",
    "local-runtime": "本地设置",
    "local-tracked": "本地统计",
    "local": "本地统计",
    "local-runtime-scheduler": "本地统计",
    "unavailable": "不可读取"
  }[source] || source || (status === "unavailable" ? "不可读取" : "来源未知"));
  const formatMetricTime = (value) => {
    if (value === null || typeof value === "undefined" || value === "") return "不可读取";
    let timestamp = typeof value === "number" ? value : Date.parse(String(value));
    if (!Number.isFinite(timestamp)) return String(value);
    if (timestamp > 0 && timestamp < 1000000000000) timestamp *= 1000;
    return new Date(timestamp).toLocaleString("zh-CN", { hour12: false });
  };
  const readDatum = (datum, suffix = "") => {
    if (datum === null || typeof datum === "undefined") {
      return { value: "不可读取", source: "不可读取", scope: null, observedAt: null, detail: null };
    }
    if (typeof datum !== "object" || Array.isArray(datum)) {
      return { value: `${formatState(datum)}${suffix}`, source: "来源未知", scope: null, observedAt: null, detail: null };
    }
    const status = typeof datum.status === "string" ? datum.status : "available";
    const metadata = {
      source: metricSourceLabel(datum.source, status),
      scope: datum.scope || datum.range || null,
      observedAt: datum.observedAt || datum.timestamp || datum.updatedAt || null,
      detail: datum.detail || datum.reason || null
    };
    if (status === "unavailable" || status === "unknown" || !Object.prototype.hasOwnProperty.call(datum, "value")) {
      return { value: stateLabels[status] || "不可读取", ...metadata };
    }
    return { value: `${formatState(datum.value)}${suffix}`, ...metadata };
  };

  const localControl = (value) => ({ value, status: "available", source: "local-saved" });
  const localTracked = (value) => ({ value, status: "available", source: "local-tracked" });

  const setPanelNotice = (ui, message) => {
    ui.notice = message;
    if (ui.noticeElement) setText(ui.noticeElement, message);
  };

  const formatDate = (value) => {
    if (!value) return "不可读取";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "不可读取";
    return new Intl.DateTimeFormat("zh-CN", {
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
    }).format(date);
  };

  const formatDuration = (milliseconds) => {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) return "已到期";
    const totalSeconds = Math.ceil(milliseconds / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return `${hours}小时 ${String(minutes).padStart(2, "0")}分 ${String(seconds).padStart(2, "0")}秒`;
  };

  const formatPercentage = (datum) => {
    const item = readDatum(datum);
    if (item.value === "不可读取" || item.value === "未知") return item;
    const rawValue = unwrap(datum);
    if (typeof rawValue !== "number" || !Number.isFinite(rawValue)) return item;
    const percentage = rawValue <= 1 && rawValue >= 0 ? rawValue * 100 : rawValue;
    return { ...item, value: `${percentage.toFixed(1)}%` };
  };

  const commandQueue = () => {
    if (!Array.isArray(window.__gcaCommandQueue)) window.__gcaCommandQueue = [];
    return window.__gcaCommandQueue;
  };

  const enqueue = (type, payload = {}) => {
    const command = {
      type,
      ...payload,
      commandId: `gca-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      createdAt: new Date().toISOString()
    };
    commandQueue().push(command);
    const toolbar = document.getElementById(ROOT_ID);
    if (toolbar?.__gcaUi) {
      setPanelNotice(toolbar.__gcaUi, "操作已提交，等待助手确认保存或执行结果。");
    }
    return command;
  };

  const createElement = (tag, className = "", text = "") => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  };

  const setText = (element, value) => {
    const text = String(value);
    if (element.textContent !== text) element.textContent = text;
  };

  const APPEARANCE_KEY = "gca-toolbar-appearance-v1";
  const PANEL_POSITIONS_KEY = "gca-toolbar-panel-positions-v1";
  const PANEL_SECTIONS_KEY = "gca-toolbar-panel-sections-v1";
  const METRIC_KEYS = ["rounds", "steps", "tokensPerSecond", "tokenUsage", "cacheHitRate", "contextUsage"];
  const defaultAppearance = {
    themeMode: "system",
    anchorMode: "composer",
    dragEnabled: false,
    launcherWidth: 300,
    launcherLayout: "adaptive",
    launcherOpacity: 0.72,
    launcherOffsetX: 0,
    launcherOffsetY: 0,
    metricsWidth: 280,
    metricsOpacity: 0.78,
    metricsOffsetX: 0,
    metricsOffsetY: 0,
    visibleMetrics: Object.fromEntries(METRIC_KEYS.map((key) => [key, true])),
    // Menu visibility is a presentation preference, separate from execution gates.
    visibleFeatures: Object.fromEntries(featureRegistry.map((feature) => [feature.id, true]))
  };
  const readAppearance = () => {
    try {
      const parsed = JSON.parse(window.localStorage?.getItem(APPEARANCE_KEY) || "{}");
      return { ...defaultAppearance, ...(parsed && typeof parsed === "object" ? parsed : {}) };
    } catch (_) { return { ...defaultAppearance }; }
  };
  const numberInRange = (value, fallback, min, max) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
  };
  const normalizeAppearance = (value) => ({
    themeMode: ["system", "light", "dark"].includes(value?.themeMode) ? value.themeMode : "system",
    anchorMode: value?.anchorMode === "screen" ? "screen" : "composer",
    dragEnabled: value?.dragEnabled === true,
    launcherWidth: Math.round(numberInRange(value?.launcherWidth, defaultAppearance.launcherWidth, 220, 720)),
    launcherLayout: ["compact", "adaptive", "spacious"].includes(value?.launcherLayout) ? value.launcherLayout : "adaptive",
    launcherOpacity: numberInRange(value?.launcherOpacity, defaultAppearance.launcherOpacity, 0.25, 1),
    launcherOffsetX: Math.round(numberInRange(value?.launcherOffsetX, defaultAppearance.launcherOffsetX, -600, 600)),
    launcherOffsetY: Math.round(numberInRange(value?.launcherOffsetY, defaultAppearance.launcherOffsetY, -300, 300)),
    metricsWidth: Math.round(numberInRange(value?.metricsWidth, defaultAppearance.metricsWidth, 220, 900)),
    metricsOpacity: numberInRange(value?.metricsOpacity, defaultAppearance.metricsOpacity, 0.25, 1),
    metricsOffsetX: Math.round(numberInRange(value?.metricsOffsetX, defaultAppearance.metricsOffsetX, -600, 600)),
    metricsOffsetY: Math.round(numberInRange(value?.metricsOffsetY, defaultAppearance.metricsOffsetY, -300, 300)),
    visibleMetrics: Object.fromEntries(METRIC_KEYS.map((key) => [key, value?.visibleMetrics?.[key] !== false])),
    visibleFeatures: Object.fromEntries(featureRegistry.map((feature) => [feature.id, value?.visibleFeatures?.[feature.id] !== false]))
  });
  const saveAppearance = (appearance) => {
    try { window.localStorage?.setItem(APPEARANCE_KEY, JSON.stringify(appearance)); } catch (_) {}
  };
  const readPanelPositions = () => {
    try {
      const value = JSON.parse(window.localStorage?.getItem(PANEL_POSITIONS_KEY) || "{}");
      if (!value || typeof value !== "object" || Array.isArray(value)) return {};
      return Object.fromEntries(Object.entries(value).filter(([, point]) => point && Number.isFinite(point.x) && Number.isFinite(point.y))
        .map(([key, point]) => [key, { x: Number(point.x), y: Number(point.y) }]));
    } catch (_) { return {}; }
  };
  const savePanelPositions = (positions) => {
    try { window.localStorage?.setItem(PANEL_POSITIONS_KEY, JSON.stringify(positions || {})); } catch (_) {}
  };
  const readPanelSections = () => {
    try {
      const value = JSON.parse(window.localStorage?.getItem(PANEL_SECTIONS_KEY) || "{}");
      if (!value || typeof value !== "object" || Array.isArray(value)) return {};
      return Object.fromEntries(Object.entries(value).filter(([, open]) => typeof open === "boolean"));
    } catch (_) { return {}; }
  };
  const savePanelSections = (sections) => {
    try { window.localStorage?.setItem(PANEL_SECTIONS_KEY, JSON.stringify(sections || {})); } catch (_) {}
  };
  const bindPanelSection = (ui, element, key, defaultOpen = false) => {
    const saved = ui.panelSections?.[key];
    element.open = typeof saved === "boolean" ? saved : defaultOpen;
    element.addEventListener("toggle", () => {
      ui.panelSections[key] = element.open === true;
      savePanelSections(ui.panelSections);
    });
  };
  const applyAppearance = (ui, rawAppearance, { persist = true } = {}) => {
    const appearance = normalizeAppearance(rawAppearance);
    ui.appearance = appearance;
    ui.host.setAttribute?.("data-theme", appearance.themeMode);
    ui.host.style.setProperty?.("--gca-launcher-width", `${appearance.launcherWidth}px`);
    ui.host.style.setProperty?.("--gca-launcher-opacity", String(appearance.launcherOpacity));
    ui.host.style.setProperty?.("--gca-launcher-offset-x", `${appearance.launcherOffsetX}px`);
    ui.host.style.setProperty?.("--gca-launcher-offset-y", `${appearance.launcherOffsetY}px`);
    ui.host.style.setProperty?.("--gca-metrics-width", `${appearance.metricsWidth}px`);
    ui.host.style.setProperty?.("--gca-metrics-opacity", String(appearance.metricsOpacity));
    ui.host.style.setProperty?.("--gca-metrics-offset-x", `${appearance.metricsOffsetX}px`);
    ui.host.style.setProperty?.("--gca-metrics-offset-y", `${appearance.metricsOffsetY}px`);
    if (ui.launcher?.style) ui.launcher.style.opacity = String(appearance.launcherOpacity);
    ui.launcher?.setAttribute?.("data-layout", appearance.launcherLayout);
    ui.shell.classList?.toggle("appearance-drag-enabled", appearance.dragEnabled);
    for (const key of METRIC_KEYS) {
      const metric = ui.metricRefs[key];
      if (metric?.box) {
        const visible = appearance.visibleMetrics[key] !== false;
        metric.box.hidden = !visible;
        metric.box.style.display = visible ? "" : "none";
        metric.box.setAttribute?.("aria-hidden", visible ? "false" : "true");
      }
    }
    if (persist) saveAppearance(appearance);
    positionLauncher(ui);
    positionMetricsBar(ui);
    return appearance;
  };
  const uiAppearanceSignature = () => readAppearance();

  const appendDatumRow = (parent, label, datum, suffix = "", includeMetadata = false) => {
    const row = createElement("div", "data-row");
    const name = createElement("span", "data-label", label);
    const value = readDatum(datum, suffix);
    const result = createElement("span", "data-value", value.value);
    const metadata = includeMetadata ? [
      "来源：" + value.source,
      "范围：" + (value.scope || "不可读取"),
      "时间：" + formatMetricTime(value.observedAt),
      value.detail ? "说明：" + value.detail : null
    ].filter(Boolean).join("；") : value.source;
    const source = createElement("span", "data-source", metadata);
    source.title = metadata;
    row.append(name, result, source);
    parent.appendChild(row);
    return row;
  };

  const statusText = (value) => {
    if (value === null || typeof value === "undefined" || value === "") return "不可读取";
    return stateLabels[value] || formatState(value);
  };
  const handoffStatusText = (value) => value === "delivered" ? "报告已交付" : statusText(value);

  const taskStatusText = () => statusText(state.task?.status || "inactive");
  const teamRoles = () => Array.isArray(state.team?.roles) ? state.team.roles.slice(0, 5) : [];
  const activeRoleCount = () => teamRoles().filter((role) => Boolean(unwrap(role?.enabled, false))).length;

  const openSessionIds = () => {
    const datum = state.host?.openSessionIds;
    if (!datum || datum.status !== "observed" || !datum.source || !Array.isArray(datum.value)) return [];
    const observedAt = Date.parse(datum.observedAt || "");
    const ageMs = Date.now() - observedAt;
    if (!Number.isFinite(observedAt) || observedAt > Date.now() + 2000 || ageMs > 30000) return [];
    return [...new Set(datum.value.filter((id) => typeof id === "string" && id.trim()).map((id) => id.trim()))];
  };

  const replyStatusDatum = (datum) => {
    if (!datum) return null;
    const value = typeof datum === "object" && !Array.isArray(datum) ? datum.value : datum;
    const statusTextValue = stateLabels[value] || value || "不可读取";
    return typeof datum === "object" && !Array.isArray(datum)
      ? { ...datum, value: statusTextValue }
      : { value: statusTextValue, status: "unavailable", source: "来源未知" };
  };

  const hostData = (key) => state.host?.[key] ?? null;
  const dataReadFailureText = (code) => ({
    CLI_NOT_FOUND: "未检测到 Codex CLI。CDP 页面工具栏可独立运行，但 App Server 线程、账号用量和团队线程接口尚未连接；安装或配置 Codex CLI 后重启助手。",
    APP_SERVER_REQUEST_TIMEOUT: "Codex App Server 请求超时；连接仍在，但本次字段没有取得回执。",
    APP_SERVER_DISCONNECTED: "Codex App Server 进程已退出或连接中断；本次字段没有取得回执。",
    CONNECTION_ERROR: "Codex App Server 连接失败；请查看本机诊断日志。",
    LOCAL_STATE_DATABASE_UNAVAILABLE: "本机 Codex 状态数据库暂不可读取；助手将在 30 秒后重试。",
    THREADS_TABLE_SCHEMA_UNSUPPORTED: "本机状态数据库缺少可识别的线程表结构；当前 Codex 版本可能改变了数据库 Schema。",
    NO_LOCAL_THREADS: "本机状态数据库中未发现线程记录。",
    NO_MATCHING_DESKTOP_ROOT_ROLLOUT: "最近线程没有匹配到可核验的 Codex Desktop Rollout 文件。",
    ROLLOUT_PATH_UNAVAILABLE: "线程记录没有提供 Rollout 文件路径；不会伪造轮次、步骤或 Token 指标。",
    ROLLOUT_FILE_UNREADABLE_OR_IDENTITY_MISMATCH: "Rollout 文件不可读，或文件内 Thread ID 与数据库线程身份不一致；已拒绝合并该文件的指标。"
  }[code] || null);
  const metricData = (key) => {
    const formatTokenCount = (value) => {
      if (typeof value === "number" && Number.isInteger(value)) {
        return new Intl.NumberFormat("zh-CN").format(value);
      }
      if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
        return new Intl.NumberFormat("zh-CN").format(BigInt(value.trim()));
      }
      return value;
    };
    const formatMetric = (metric) => {
      if (!metric) return metric;
      if (key === "tokensPerSecond" && typeof metric.value === "number" && Number.isFinite(metric.value)) {
        return { ...metric, value: metric.value.toFixed(2) };
      }
      if (key === "tokenUsage") return { ...metric, value: formatTokenCount(metric.value) };
      return metric;
    };
    const hostMetric = state.host?.metrics?.[key] ?? null;
    if (key === "tokenUsage") {
      if (hostMetric?.status === "observed" && hostMetric.source === "codex-app-server"
          && hostMetric.value !== null && typeof hostMetric.value !== "undefined") {
        return formatMetric({ ...hostMetric, scope: hostMetric.scope || "账号累计用量" });
      }
      const appServerAuthMode = state.host?.appServer?.authMode?.value;
      const appServerObservedAt = state.host?.appServer?.authMode?.observedAt
        || state.host?.appServer?.errors?.observedAt
        || null;
      const apiKeyOnly = appServerAuthMode === "apikey";
      const connectionError = state.host?.appServer?.errors?.value?.connection;
      return {
        value: null,
        status: "unavailable",
        source: "Codex App Server · account/usage/read",
        scope: "账号级累计用量",
        observedAt: hostMetric?.observedAt || appServerObservedAt,
        detail: apiKeyOnly
          ? "当前使用 API Key 认证；Codex App Server 的账号累计用量接口不支持 API-key-only 登录，因此不可读取。"
          : dataReadFailureText(connectionError) || (state.host?.appServer?.connection?.value === true
            ? "账号累计用量接口未返回可用数据；不以本地线程累计 Token 替代账号累计用量。"
            : "Codex App Server 尚未连接；账号累计用量没有可用数据源，不以本地线程累计 Token 替代账号累计用量。")
      };
    }
    if (hostMetric?.status === "observed" && hostMetric.value !== null && typeof hostMetric.value !== "undefined") {
      return formatMetric(hostMetric);
    }
    const localMetric = state.host?.localTelemetry?.metrics?.[key] ?? null;
    const localThreadId = state.host?.localTelemetry?.threadId?.value;
    const localScope = typeof localThreadId === "string" && localThreadId
      ? `当前线程 ${localThreadId.slice(0, 8)}`
      : "当前线程不可读取";
    if (localMetric?.status === "observed" && localMetric.value !== null && typeof localMetric.value !== "undefined") {
      return formatMetric({
        ...localMetric,
        scope: localMetric.scope || localScope,
        observedAt: localMetric.observedAt || state.host?.localTelemetry?.threadId?.observedAt || null
      });
    }
    const localDetailCode = state.host?.localTelemetry?.detail?.value;
    return formatMetric(hostMetric || (localMetric ? {
      ...localMetric,
      scope: localMetric.scope || localScope,
      observedAt: localMetric.observedAt || state.host?.localTelemetry?.threadId?.observedAt || null,
      detail: localMetric.detail || dataReadFailureText(localDetailCode)
    } : localDetailCode ? {
      value: null,
      status: "unavailable",
      source: "Codex 本机状态数据库 / Rollout",
      scope: localScope,
      observedAt: state.host?.localTelemetry?.detail?.observedAt || null,
      detail: dataReadFailureText(localDetailCode) || localDetailCode
    } : null));
  };

  const renderTaskSummary = (parent, ui) => {
    ui.liveStatusRows = Object.create(null);
    const section = createElement("section", "panel-section");
    section.appendChild(createElement("h3", "section-title", "巡检状态"));
    const hostReadButton = makeButton("读取宿主状态", "只读回读当前 Codex 页面可见的模型、权限、轮次和步骤", "button secondary host-read-button");
    hostReadButton.setAttribute("aria-label", "读取宿主状态");
    hostReadButton.addEventListener("click", () => {
      enqueue("host.read-status");
      setPanelNotice(ui, "已请求只读读取宿主状态，等待当前页面回读。不会读取会话正文。");
    });
    const hostReadActions = createElement("div", "button-row host-read-actions");
    hostReadActions.appendChild(hostReadButton);
    section.appendChild(hostReadActions);
    appendDatumRow(section, "本地巡检", localTracked(taskStatusText()));
    appendDatumRow(section, "巡检目标会话", state.task?.selectedSessionId
      ? localTracked(state.task.selectedSessionId)
      : null);
    appendDatumRow(section, "助手回复状态", replyStatusDatum(state.handoff?.replyStatus));
    appendDatumRow(section, "当前会话", hostData("sessionId"));
    if (["running", "paused"].includes(state.task?.status)) {
      const availableSessionIds = openSessionIds();
      const targetLabel = createElement("label", "form-row task-session-label");
      targetLabel.appendChild(createElement("span", "form-label", "更改巡检目标"));
      const targetSelector = createElement("select", "control-select task-session-select");
      targetSelector.setAttribute("aria-label", "当前任务巡检目标会话");
      const placeholder = createElement("option", "", availableSessionIds.length ? "选择已打开的会话" : "暂无新鲜的已打开会话");
      placeholder.value = "";
      targetSelector.appendChild(placeholder);
      availableSessionIds.forEach((sessionId) => {
        const option = createElement("option", "", sessionId);
        option.value = sessionId;
        targetSelector.appendChild(option);
      });
      targetSelector.value = availableSessionIds.includes(state.task.selectedSessionId)
        ? state.task.selectedSessionId
        : "";
      targetSelector.disabled = availableSessionIds.length === 0;
      targetSelector.addEventListener("change", () => {
        if (!availableSessionIds.includes(targetSelector.value)) return;
        enqueue("task.select-session", { selectedSessionId: targetSelector.value });
        setPanelNotice(ui, "巡检目标切换请求已提交，后续巡检只检查所选的现有会话。");
      });
      targetLabel.appendChild(targetSelector);
      section.appendChild(targetLabel);
      if (state.task?.selectedSessionId && !availableSessionIds.includes(state.task.selectedSessionId)) {
        section.appendChild(createElement("p", "task-review-warning", "当前巡检目标不在最近观测到的打开会话中，切换前不会改用其他会话。"));
      }
    }
    appendDatumRow(section, "宿主生成状态", hostData("generation"));
    appendDatumRow(section, "当前阶段", state.task?.currentStage ?? state.task?.phase ?? state.task?.progress?.status ?? null);
    ui.liveStatusRows.rounds = appendDatumRow(section, "当前轮次", metricData("rounds"));
    ui.liveStatusRows.steps = appendDatumRow(section, "当前步骤", metricData("steps"));
    const telemetry = state.host?.localTelemetry;
    appendDatumRow(section, "本机指标来源", telemetry?.source ?? null);
    appendDatumRow(section, "本机会话匹配", telemetry?.confidence ?? null);
    const telemetryDetailCode = telemetry?.detail?.value;
    if (telemetryDetailCode) appendDatumRow(section, "本机遥测诊断", {
      value: dataReadFailureText(telemetryDetailCode) || telemetryDetailCode,
      status: "observed",
      source: telemetry.detail.source || "本机只读遥测诊断",
      observedAt: telemetry.detail.observedAt
    });
    appendDatumRow(section, "已完成巡检", typeof state.task?.inspectionCount === "number" ? localTracked(state.task.inspectionCount) : null);
    appendDatumRow(section, "连续无效重试", typeof state.task?.consecutiveInvalidRetries === "number" ? localTracked(state.task.consecutiveInvalidRetries) : null);
    const retryExecution = state.task?.retryExecution;
    appendDatumRow(section, "续发重试执行", retryExecution?.status
      ? {
          value: stateLabels[retryExecution.status] || retryExecution.status,
          status: ["submitted", "submitted-after-stop"].includes(retryExecution.status) ? "available" : ["idle", "attempt-unavailable", "submission-unverified"].includes(retryExecution.status) ? "unavailable" : "available",
          source: retryExecution.source || (retryExecution.status === "idle" ? "尚未执行" : "不可读取")
        }
      : null);
    if (retryExecution?.retryNumber) appendDatumRow(section, "续发序号", localTracked(retryExecution.retryNumber));
    if (retryExecution?.evidence) appendDatumRow(section, "续发回执", { value: retryExecution.evidence, status: "available", source: retryExecution.source || "来源未知" });
    if (retryExecution?.error) appendDatumRow(section, "续发错误", localTracked(retryExecution.error));
    const lastInspection = state.task?.lastInspection;
    appendDatumRow(section, "上次巡检", lastInspection?.status && lastInspection.status !== "unavailable"
      ? { value: lastInspection.status, status: "available", source: lastInspection.source || "来源未知", observedAt: lastInspection.observedAt }
      : null);
    appendDatumRow(section, "上次巡检时间", lastInspection?.observedAt
      ? { value: formatDate(lastInspection.observedAt), status: "available", source: lastInspection.source || "来源未知" }
      : null);
    appendDatumRow(section, "下次计划时间", state.task?.nextInspectionAt ? { value: formatDate(state.task.nextInspectionAt), status: "available", source: "local-tracked" } : null);
    appendDatumRow(section, "截止时间", state.task?.deadlineAt ? { value: formatDate(state.task.deadlineAt), status: "available", source: "local-tracked" } : null);
    if (Number.isFinite(state.task?.remainingMs)) {
      ui.liveStatusRows.remaining = appendDatumRow(section, "剩余总时长", localTracked(formatDuration(state.task.remainingMs)));
    } else if (state.task?.deadlineAt) {
      const remaining = new Date(state.task.deadlineAt).getTime() - Date.now();
      ui.liveStatusRows.remaining = appendDatumRow(section, "剩余总时长", localTracked(formatDuration(remaining)));
    }
    appendDatumRow(section, "停止原因", state.task?.stopReason || null);
    appendDatumRow(section, "最近错误", state.task?.errorReason || state.task?.lastError || state.task?.lastInspection?.error
      || (lastInspection?.status === "missed" ? lastInspection.detail : null));
    parent.appendChild(section);
  };

  const dynamicReportItems = (value) => Array.isArray(value)
    ? value.filter((item) => item && typeof item === "object" && typeof item.item === "string")
    : null;

  const renderDynamicReport = (parent, { compact = false } = {}) => {
    const report = state.task?.dynamicReport;
    if (!report || typeof report !== "object" || Array.isArray(report)) return;
    const section = createElement("section", "panel-section dynamic-report-section");
    section.appendChild(createElement("h3", "section-title", compact ? "动态报告摘要" : "动态任务报告"));
    appendDatumRow(section, "报告状态", report.status
      ? localTracked(statusText(report.status))
      : { value: "不可读取", status: "unavailable", source: "运行时报告未提供" });
    appendDatumRow(section, "报告生成时间", report.generatedAt
      ? { value: formatDate(report.generatedAt), status: "available", source: "local-runtime-dynamic-report" }
      : { value: "不可读取", status: "unavailable", source: "运行时报告未提供" });
    const reportHistory = Array.isArray(state.task?.dynamicReportHistory) ? state.task.dynamicReportHistory : [];
    appendDatumRow(section, "报告版本", Number.isInteger(report.revision)
      ? localTracked("v" + report.revision + " · 历史 " + reportHistory.length)
      : { value: "不可读取", status: "unavailable", source: "运行时报告未提供版本号" });
    if (reportHistory.length) {
      const historyDetails = createElement("details", "dynamic-report-history");
      historyDetails.appendChild(createElement("summary", "data-label", "历史版本 " + reportHistory.length));
      const historyList = createElement("div", "dynamic-report-history-list");
      reportHistory.slice(-(compact ? 3 : 10)).reverse().forEach((entry) => {
        const revision = Number.isInteger(entry?.revision) ? "v" + entry.revision : "版本未知";
        const when = entry?.generatedAt ? formatDate(entry.generatedAt) : "时间不可读取";
        const status = statusText(entry?.status || "unknown");
        const source = entry?.source || "来源不可读取";
        const row = createElement("p", "muted", revision + " · " + status + " · " + when + " · " + source);
        if (entry?.snapshot?.nextAction) row.title = "当时下一步：" + String(entry.snapshot.nextAction).slice(0, 500);
        historyList.appendChild(row);
      });
      historyDetails.appendChild(historyList);
      section.appendChild(historyDetails);
    }
    appendDatumRow(section, "报告目标", report.objective
      ? localTracked(report.objective)
      : { value: "不可读取", status: "unavailable", source: "运行时报告未提供" });
    appendDatumRow(section, "报告目标会话", report.selectedSessionId
      ? localTracked(report.selectedSessionId)
      : { value: "不可读取", status: "unavailable", source: "运行时报告未提供" });
    if (report.successfulInspections !== undefined || report.missedInspections !== undefined) {
      const successful = Number.isFinite(report.successfulInspections) ? report.successfulInspections : "不可读取";
      const missed = Number.isFinite(report.missedInspections) ? report.missedInspections : "不可读取";
      appendDatumRow(section, "巡检结果", localTracked(`成功 ${successful} · 漏检 ${missed}`));
    } else {
      appendDatumRow(section, "巡检结果", { value: "不可读取", status: "unavailable", source: "运行时报告未提供" });
    }
    const renderItems = (label, rawItems) => {
      const items = dynamicReportItems(rawItems);
      if (items === null) {
        appendDatumRow(section, label, { value: "不可读取", status: "unavailable", source: "运行时报告未提供" });
        return;
      }
      if (items.length === 0) {
        appendDatumRow(section, label, localTracked("暂无已记录事项"));
        return;
      }
      const list = createElement("div", "dynamic-report-items");
      list.appendChild(createElement("p", "data-label", label));
      items.slice(0, compact ? 5 : 20).forEach((item) => {
        const row = createElement("p", "muted");
        const evidence = item.evidence ? ` · 依据：${item.evidence}` : "";
        const source = item.source ? ` · 来源：${item.source}` : " · 来源不可读取";
        row.textContent = `- ${item.item}${source}${evidence}`.slice(0, 1200);
        list.appendChild(row);
      });
      section.appendChild(list);
    };
    renderItems("已完成事项", report.completedItems);
    renderItems("未完成事项", report.pendingItems);
    appendDatumRow(section, "下一步", report.nextAction
      ? localTracked(report.nextAction)
      : { value: "不可读取", status: "unavailable", source: "运行时报告未提供" });
    if (!compact && report.retryAttempts !== undefined) {
      const retryCount = Array.isArray(report.retryAttempts) ? report.retryAttempts.length : report.retryAttempts;
      appendDatumRow(section, "续发尝试", localTracked(retryCount));
    }
    parent.appendChild(section);
  };

  const renderTeamPanel = (parent, ui) => {
    const section = createElement("section", "panel-section");
    section.appendChild(createElement("h3", "section-title", "团队协作配置"));
    const currentEnabled = unwrap(state.team?.enabled, null);
    const enabledDatum = state.team?.enabled && typeof currentEnabled === "boolean"
      ? { ...state.team.enabled, value: currentEnabled ? "已开启" : "已关闭" }
      : null;
    appendDatumRow(section, "协作开关", enabledDatum);
    appendDatumRow(section, "宿主团队人数", state.host?.teamMemberCount ?? null);
    appendDatumRow(section, "宿主当前会话", hostData("sessionId"));
    appendDatumRow(section, "团队记录的会话", state.team?.currentSessionId ?? null);
    appendDatumRow(section, "启用角色槽位", localControl(`${activeRoleCount()}/5`));
    const teamRecords = Array.isArray(state.team?.records) ? state.team.records : [];
    const teamRecordCount = typeof state.team?.totalRecords === "number" ? state.team.totalRecords : teamRecords.length;
    const recordsDetails = createElement("details", "team-records-details");
    const recordsSummary = createElement("summary", "data-label", "累计记录 " + teamRecordCount);
    recordsSummary.title = "展开查看最近团队记录";
    recordsDetails.appendChild(recordsSummary);
    const recordsList = createElement("div", "team-record-list");
    const recentRecords = teamRecords.slice(-8).reverse();
    if (!recentRecords.length) {
      recordsList.appendChild(createElement("p", "muted", "暂无可读取的记录明细。"));
    } else {
      recentRecords.forEach((record) => {
        const row = createElement("div", "team-record-row");
        const title = record?.title || record?.event || record?.type || record?.kind || "团队记录";
        const status = record?.status || record?.detail?.status || "已记录";
        const time = formatMetricTime(record?.createdAt || record?.updatedAt || record?.timestamp);
        const summary = record?.summary || record?.detail?.summary || record?.detail?.recoveryGuidance
          || (record?.detail?.batchId ? `批次：${record.detail.batchId}` : null);
        row.appendChild(createElement("p", "team-record-title", String(title) + " · " + String(status)));
        row.appendChild(createElement("p", "muted", "时间：" + time));
        if (summary) row.appendChild(createElement("p", "muted", String(summary).slice(0, 500)));
        recordsList.appendChild(row);
      });
    }
    recordsDetails.appendChild(recordsList);
    bindPanelSection(ui, recordsDetails, "team.records", false);
    ui.teamRecordsDetails = recordsDetails;
    section.appendChild(recordsDetails);
    appendHostReadButton(section, ui);
    const availableSessionIds = openSessionIds();
    if (availableSessionIds.length) {
      appendDatumRow(section, "实时会话编号", {
        value: availableSessionIds.join(" · "),
        status: "observed",
        source: "loopback-cdp-ui-observation"
      });
    } else {
      appendDatumRow(section, "实时会话编号", {
        value: "不可读取",
        status: "unavailable",
        source: "暂无新鲜的页面会话回读"
      });
    }

    const dispatchSection = createElement("section", "team-dispatch-section");
    dispatchSection.appendChild(createElement("h4", "section-title", "Codex 独立线程团队执行"));
    const appServerConnection = state.host?.appServer?.connection ?? null;
    appendDatumRow(dispatchSection, "Codex App Server", appServerConnection);
    appendDatumRow(dispatchSection, "App Server 启动器来源", state.host?.appServer?.commandSource ?? null);
    appendDatumRow(dispatchSection, "App Server 版本", state.host?.appServer?.version ?? null);
    dispatchSection.appendChild(createElement(
      "p",
      "muted",
      "团队任务由 Codex App Server 为每个角色创建独立线程并启动轮次。当前桌面前台会话不会被假定为团队来源；ChatGPT 网页会话不属于此执行接口。"
    ));
    const objective = createElement("textarea", "objective-input team-dispatch-objective");
    objective.maxLength = 4000;
    objective.placeholder = "团队统一任务目标（至少 8 字）";
    objective.setAttribute("aria-label", "团队统一任务目标");
    objective.value = ui.teamObjectiveDraft || state.task?.objective || "";
    objective.addEventListener("input", () => { ui.teamObjectiveDraft = objective.value; });
    dispatchSection.appendChild(objective);
    const outputDirectory = createElement("input", "session-input team-output-directory");
    outputDirectory.type = "text";
    outputDirectory.placeholder = "统一输出目录（绝对路径，例如 C:/GCA-Team-Output）";
    outputDirectory.setAttribute("aria-label", "团队协作统一输出目录");
    outputDirectory.title = "每个批次会在此目录下创建唯一子目录，保存各角色报告。";
    outputDirectory.value = ui.teamOutputDirectoryDraft || "";
    outputDirectory.addEventListener("input", () => { ui.teamOutputDirectoryDraft = outputDirectory.value; });
    dispatchSection.appendChild(outputDirectory);
    const workingDirectory = createElement("input", "session-input team-working-directory");
    workingDirectory.type = "text";
    workingDirectory.placeholder = "项目工作目录（实施角色必填，绝对路径）";
    workingDirectory.setAttribute("aria-label", "团队项目工作目录");
    workingDirectory.title = "实施角色可在该目录内修改文件；研究、规划、复审和测试角色只读项目并仅写入批次报告目录。";
    workingDirectory.value = ui.teamWorkingDirectoryDraft || "";
    workingDirectory.addEventListener("input", () => { ui.teamWorkingDirectoryDraft = workingDirectory.value; });
    dispatchSection.appendChild(workingDirectory);
    const materials = createElement("textarea", "objective-input");
    materials.placeholder = "共享资料与文件路径，每行一项。";
    materials.setAttribute("aria-label", "团队协作统一资料与文件路径");
    materials.value = ui.teamMaterialsDraft || "";
    materials.addEventListener("input", () => { ui.teamMaterialsDraft = materials.value; });
    dispatchSection.appendChild(materials);
    const dispatch = createElement("button", "button primary", "启动独立线程团队任务");
    dispatch.type = "button";
    const serverConnected = appServerConnection?.status === "observed" && appServerConnection.value === true;
    const teamFeatureEnabled = unwrap(state.controls?.featuresEnabled, true) !== false
      && unwrap(state.controls?.features?.team, true) !== false;
    const teamPreferenceEnabled = currentEnabled === true;
    dispatch.disabled = !serverConnected || !teamFeatureEnabled || !teamPreferenceEnabled;
    dispatch.title = !teamFeatureEnabled
      ? "团队功能已在本地关闭"
      : !teamPreferenceEnabled
        ? "团队协作本地偏好已关闭，请先启用“启用团队协作”"
        : serverConnected ? "按规划/研究、实施、复审/测试三个阶段启动真实独立线程" : "等待本机 Codex App Server 连接成功";
    dispatch.addEventListener("click", () => {
      const roleIds = roles.filter((role) => Boolean(ui.teamDraft[role.id]?.enabled ?? unwrap(role.enabled, false))).map((role) => role.id);
      if (!roleIds.length) {
        setPanelNotice(ui, "请先启用至少一个团队角色。");
        return;
      }
      if (objective.value.trim().length < 8) {
        setPanelNotice(ui, "请填写至少 8 个字符的团队统一任务目标。");
        return;
      }
      if (!outputDirectory.value.trim()) {
        setPanelNotice(ui, "请填写团队统一输出目录。");
        return;
      }
      if (roleIds.includes("implementer") && !workingDirectory.value.trim()) {
        setPanelNotice(ui, "启用实施角色时，必须填写项目工作目录。");
        return;
      }
      enqueue("team.dispatch", {
        mode: "app-server",
        roleIds,
        objective: objective.value.trim(),
        outputDirectory: outputDirectory.value.trim(),
        workingDirectory: workingDirectory.value.trim(),
        materialsAndPaths: materials.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)
      });
      setPanelNotice(ui, "已提交 App Server 团队启动请求；各角色取得线程与轮次回执后才显示为运行中。");
    });
    dispatchSection.appendChild(dispatch);
    const latestBatchRecord = [...teamRecords].reverse().find((record) =>
      typeof record?.detail?.batchDirectory === "string" && record.detail.batchDirectory
    );
    const verifyBatch = createElement("button", "button secondary", "核验最近批次（不重派）");
    verifyBatch.type = "button";
    verifyBatch.disabled = !serverConnected || !teamFeatureEnabled || !latestBatchRecord;
    verifyBatch.title = !teamFeatureEnabled
      ? "团队功能已在本地关闭"
      : !latestBatchRecord ? "暂无带有检查点路径的团队批次记录"
        : serverConnected ? "只读取既有 threadId / turnId 状态，不自动重启或重派角色"
          : "等待本机 Codex App Server 连接成功";
    verifyBatch.addEventListener("click", () => {
      enqueue("team.batch.verify", {});
      setPanelNotice(ui, "正在读取最近批次的宿主线程和轮次状态；不会自动重派角色。");
    });
    dispatchSection.appendChild(verifyBatch);
    section.appendChild(dispatchSection);

    const teamToggleLabel = createElement("label", "form-row form-check");
    const teamToggle = createElement("input");
    teamToggle.type = "checkbox";
    teamToggle.checked = Boolean(currentEnabled);
    teamToggle.setAttribute("aria-label", "启用团队协作");
    teamToggle.addEventListener("change", () => {
      enqueue("team.set-enabled", { enabled: teamToggle.checked });
      setPanelNotice(ui, "团队开关已提交，等待本地状态保存结果。在线状态仍需宿主回执。");
    });
    teamToggleLabel.append(teamToggle, createElement("span", "form-label", "启用团队协作"));
    section.appendChild(teamToggleLabel);

    const currentRoles = new Map(teamRoles().map((role) => [role.id, role]));
    const roles = TEAM_ROLES.map((definition) => ({ ...definition, ...currentRoles.get(definition.id) }));
    const rows = createElement("div", "role-list");
    roles.forEach((role) => {
      const roleId = role.id;
      const roleName = role.label;
      const draft = ui.teamDraft[roleId] || {
        enabled: Boolean(unwrap(role?.enabled, false))
      };
      const field = createElement("details", "role-card");
      const summary = createElement("summary", "role-summary");
      summary.appendChild(createElement("span", "form-label", roleName));
      summary.title = "查看角色启用状态、真实线程身份和最近一次执行回执。";
      const roleToggle = createElement("input", "role-enabled-checkbox");
      roleToggle.type = "checkbox";
      roleToggle.checked = Boolean(draft.enabled);
      roleToggle.setAttribute("aria-label", `启用${roleName}`);
      roleToggle.title = "本地启用此角色；任务会由 Codex App Server 创建独立线程。";
      roleToggle.addEventListener("click", (event) => event.stopPropagation?.());
      roleToggle.addEventListener("change", () => {
        ui.teamDraft[roleId] = { ...(ui.teamDraft[roleId] || draft), enabled: roleToggle.checked };
      });
      summary.appendChild(roleToggle);
      field.appendChild(summary);

      const detailsBody = createElement("div", "role-details-body");
      const dispatchStatus = role?.dispatch?.status && role.dispatch.status !== "idle"
        ? `线程派发：${stateLabels[role.dispatch.status] || role.dispatch.status}`
        : "尚无执行记录";
      const dispatch = createElement("span", "role-status", dispatchStatus);
      dispatch.title = role?.dispatch?.evidence || dispatchStatus;
      const executionStatus = role?.dispatch?.executionStatus && role.dispatch.executionStatus !== "idle"
        ? createElement("span", "role-status", `执行：${stateLabels[role.dispatch.executionStatus] || role.dispatch.executionStatus}`)
        : createElement("span", "role-status", "执行：尚未启动");
      executionStatus.title = role?.dispatch?.executionError || role?.dispatch?.resultSummary || "等待执行回执";
      const threadIdentity = role?.dispatch?.threadId
        ? createElement("span", "data-source", `线程 ${role.dispatch.threadId} · 轮次 ${role.dispatch.turnId || "未返回"}`)
        : createElement("span", "data-source", "线程身份：不可读取");
      detailsBody.append(dispatch, executionStatus, threadIdentity);
      if (role?.dispatch?.resultFile) {
        const resultFile = createElement("span", "data-source", `报告：${role.dispatch.resultFile}`);
        resultFile.title = role.dispatch.resultSummary || role.dispatch.resultFile;
        detailsBody.appendChild(resultFile);
      }
      field.appendChild(detailsBody);
      rows.appendChild(field);
    });
    section.appendChild(rows);

    const buttons = createElement("div", "button-row");
    const save = createElement("button", "button primary", "保存团队配置");
    save.type = "button";
    save.addEventListener("click", () => {
      const nextRoles = roles.map((role, index) => {
        const roleId = String(role?.id || `role-${index + 1}`);
        const draft = ui.teamDraft[roleId] || {
          enabled: Boolean(unwrap(role?.enabled, false))
        };
        return {
          id: roleId,
          sessionId: String(unwrap(role?.sessionId, role?.boundSessionId) || "").trim() || null,
          enabled: Boolean(draft.enabled)
        };
      });
      enqueue("team.save", { roles: nextRoles });
      setPanelNotice(ui, "团队配置已提交到本地保存流程，在线状态仍需宿主回执。");
    });
    buttons.appendChild(save);
    section.appendChild(buttons);

    const history = Array.isArray(state.team?.records) ? state.team.records.slice(-30).reverse() : [];
    section.appendChild(createElement("h3", "section-title", `最近记录 ${history.length}/30`));
    if (!history.length) {
      section.appendChild(createElement("p", "muted", "暂无团队记录。"));
    } else {
      const list = createElement("ol", "record-list");
      history.forEach((record) => {
        const item = createElement("li", "record-item");
        const time = record?.createdAt ? `${formatDate(record.createdAt)} · ` : "";
        let detail = formatState(record?.detail || record?.message || record?.status || "记录内容不可读取");
        if (record?.detail && typeof record.detail === "object") detail = formatState(record.detail);
        const source = record?.source ? `（来源：${record.source}）` : "";
        item.textContent = `${time}${record?.type || "团队记录"}：${detail}${source}`.slice(0, 1200);
        list.appendChild(item);
      });
      section.appendChild(list);
    }
    parent.appendChild(section);
  };

  const appendHostReadButton = (parent, ui) => {
    const row = createElement("div", "button-row host-read-row");
    const readButton = makeButton("读取宿主状态", "从当前 Codex 页面重新读取模型、权限和可见运行字段", "button primary");
    readButton.addEventListener("click", () => {
      enqueue("host.read-status");
      setPanelNotice(ui, "只读读取宿主状态请求已提交。读取结果会按页面实际提供的字段更新。不会读取会话正文。");
    });
    row.appendChild(readButton);
    parent.appendChild(row);
  };

  const renderModelPanel = (parent, ui) => {
    const section = createElement("section", "panel-section");
    section.appendChild(createElement("h3", "section-title", "宿主模型与权限"));
    appendHostReadButton(section, ui);
    appendDatumRow(section, "当前模型", hostData("model"));
    appendDatumRow(section, "推理档位", hostData("reasoning"));
    appendDatumRow(section, "权限状态", hostData("permissions"));
    appendDatumRow(section, "参数状态", state.controls?.parameters ?? null);
    const appServer = state.host?.appServer || {};
    appendDatumRow(section, "Codex App Server 连接", appServer.connection ?? null);
    const appServerConnectionError = appServer.errors?.value?.connection;
    if (appServerConnectionError) appendDatumRow(section, "App Server 连接诊断", {
      value: dataReadFailureText(appServerConnectionError) || appServerConnectionError,
      status: "observed",
      source: appServer.errors.source || "Codex App Server 连接回执",
      observedAt: appServer.errors.observedAt
    });
    appendDatumRow(section, "Codex App Server 版本", appServer.version ?? null);
    appendDatumRow(section, "账号认证模式", appServer.authMode ?? null);
    const providerConfig = appServer.providerConfig?.value;
    appendDatumRow(section, "Codex API Provider", providerConfig
      ? { value: `${providerConfig.providerName || providerConfig.providerId || "未知"} · ${providerConfig.status}`, status: providerConfig.status === "configured" ? "observed" : "unavailable", source: "codex-config" }
      : appServer.providerConfig ?? null);
    if (Array.isArray(providerConfig?.profiles)) {
      const providerSection = createElement("section", "panel-section provider-history-section");
      providerSection.appendChild(createElement("h3", "section-title", "Provider 配置与历史"));
      providerSection.appendChild(createElement("p", "muted", "切换会写入本机 Codex config.toml；Codex Desktop 可能需要重启后才会对新请求生效。API Key 只从环境变量读取，不保存明文。"));
      const selector = createElement("select", "session-input provider-profile-select");
      selector.setAttribute("aria-label", "选择历史 Provider 配置");
      for (const profile of providerConfig.profiles) {
        const option = createElement("option", "", profile.name + " · " + profile.providerId + (profile.active ? "（当前）" : ""));
        option.value = profile.providerId; option.selected = profile.active; selector.appendChild(option);
      }
      providerSection.appendChild(selector);
      const addHeading = createElement("h4", "section-title", "添加 Provider 历史配置");
      const profileInputs = {};
      for (const [key, label, placeholder] of [["providerId", "配置 ID", "例如 apifuli"], ["name", "显示名称", "例如 APIFuli"], ["baseUrl", "Base URL", "https://api.example.com/v1"], ["envKeyName", "API Key 环境变量名", "例如 APIFULI_API_KEY"], ["model", "默认模型", "例如 gpt-6.3-astra"], ["usageUrl", "账号用量端点（可选）", "Provider 文档提供的只读用量 URL"]]) {
        const input = createElement("input", "session-input provider-profile-input");
        input.type = "text"; input.placeholder = placeholder; input.setAttribute("aria-label", label);
        profileInputs[key] = input; providerSection.appendChild(input);
      }
      const wireApi = createElement("select", "session-input provider-wire-api");
      for (const value of ["responses"]) { const option = createElement("option", "", value); option.value = value; wireApi.appendChild(option); }
      wireApi.setAttribute("aria-label", "Provider 协议"); providerSection.appendChild(wireApi);
      providerSection.appendChild(addHeading);
      const addProfile = makeButton("保存新 Provider 配置", "只保存配置元数据；API Key 必须预先配置在系统环境变量中");
      addProfile.addEventListener("click", () => {
        const profile = {}; for (const [key, input] of Object.entries(profileInputs)) profile[key] = input.value.trim();
        profile.wireApi = wireApi.value;
        enqueue("provider.save", { profile });
      });
      providerSection.appendChild(addProfile);
      const save = makeButton("保存当前配置到历史", "保存当前 Provider 元数据，不保存密钥");
      save.addEventListener("click", () => enqueue("provider.save-current"));
      const activate = makeButton("切换到所选 Provider", "更新 Codex config.toml 的当前 Provider");
      activate.addEventListener("click", () => enqueue("provider.activate", { providerId: selector.value }));
      const discover = makeButton("读取当前 Provider 模型", "只读请求当前 Provider 的 /models 接口");
      discover.addEventListener("click", () => enqueue("provider.models"));
      const buttons = createElement("div", "button-row"); buttons.append(save, activate, discover); providerSection.appendChild(buttons);
      appendDatumRow(providerSection, "历史配置数量", { value: String(providerConfig.historyCount || 0), status: "observed", source: "本机 Codex 配置目录" });
      const discovery = providerConfig.modelDiscovery;
      if (discovery) {
        appendDatumRow(providerSection, "模型列表状态", { value: discovery.status, status: discovery.status === "listed" ? "observed" : "unavailable", source: "Provider GET /models" });
        appendDatumRow(providerSection, "服务端列出的模型", { value: (discovery.models || []).join(" · ") || "无模型返回", status: discovery.models?.length ? "observed" : "unavailable", source: "列出不等于已验证可调用" });
      }
      section.appendChild(providerSection);
    }
    appendDatumRow(section, "Provider Base URL", providerConfig?.baseUrl
      ? { value: providerConfig.baseUrl, status: "observed", source: "codex-config（已去除查询参数）" }
      : null);
    appendDatumRow(section, "Provider 模型", providerConfig?.model
      ? { value: providerConfig.model, status: "observed", source: "codex-config" }
      : null);
    appendDatumRow(section, "API Key 环境变量", providerConfig?.envKeyName
      ? { value: `${providerConfig.envKeyName} · ${providerConfig.envKeyPresent ? "本进程可见" : "本进程未发现"}`, status: providerConfig.envKeyPresent ? "observed" : "unavailable", source: "仅检查变量是否存在，不读取密钥值" }
      : null);
    appendDatumRow(section, "Provider 协议", providerConfig?.wireApi
      ? { value: `${providerConfig.wireApi} · ${providerConfig.protocolNote || ""}`, status: providerConfig.status === "configured" ? "observed" : "unavailable", source: "Codex config.toml" }
      : null);
    appendDatumRow(section, "Provider 用量端点", providerConfig
      ? { value: providerConfig.usageUrlConfigured ? "已配置（未代表请求成功）" : "未配置", status: "observed", source: "Codex config.toml" }
      : null);
    appendDatumRow(section, "账号套餐", appServer.planType ?? null);
    const rateLimits = appServer.rateLimits?.value && typeof appServer.rateLimits.value === "object"
      ? appServer.rateLimits.value : null;
    const limitEntries = rateLimits ? Object.entries(rateLimits) : [];
    const primaryLimit = limitEntries.map(([limitId, value]) => ({ limitId, primary: value?.primary })).find((item) => item.primary);
    if (primaryLimit) {
      const limit = primaryLimit.primary;
      const reset = Number.isFinite(limit.resetsAt) ? new Date(limit.resetsAt * 1000).toLocaleString() : "重置时间不可读取";
      appendDatumRow(section, "主额度使用", {
        value: Number.isFinite(limit.usedPercent) ? `${limit.usedPercent}% · ${primaryLimit.limitId}` : "不可读取",
        status: Number.isFinite(limit.usedPercent) ? "observed" : "unavailable",
        source: "codex-app-server"
      });
      appendDatumRow(section, "额度重置时间", { value: reset, status: "observed", source: "codex-app-server" });
    } else {
      appendDatumRow(section, "主额度使用", null);
    }
    const threads = Array.isArray(appServer.threads?.value) ? appServer.threads.value : null;
    appendDatumRow(section, "最近可读线程数", threads
      ? { value: threads.length, status: "observed", source: "codex-app-server" }
      : null);
    const activeThreads = threads?.filter((thread) => /active|running|inprogress/i.test(JSON.stringify(thread.status || {}))) || [];
    appendDatumRow(section, "活动线程数", threads
      ? { value: activeThreads.length, status: "observed", source: "codex-app-server" }
      : null);
    const selectedThread = appServer.selectedThread?.value;
    appendDatumRow(section, "前台线程关联", selectedThread
      ? { value: `${selectedThread.name || selectedThread.id} · ${selectedThread.id}`, status: "observed", source: "codex-app-server + CDP route match" }
      : { value: "未关联：桌面页面未提供可核验线程 ID", status: "unavailable", source: "Codex App Server 线程列表不等于前台窗口身份" });
    if (threads?.length) {
      section.appendChild(createElement("h4", "section-title", "最近线程明细"));
      const threadList = createElement("ol", "record-list");
      threads.slice(0, 8).forEach((thread) => {
        const item = createElement("li", "record-item");
        const title = `${thread.name || thread.id} · ${thread.id}`;
        const model = thread.model || "模型未返回";
        const reasoning = thread.reasoningEffort || "推理档位未返回";
        const status = thread.status ? JSON.stringify(thread.status).slice(0, 300) : "状态未返回";
        const usage = thread.tokenUsage ? JSON.stringify(thread.tokenUsage).slice(0, 500) : "线程 Token 用量尚未收到更新事件";
        item.textContent = `${title}
模型：${model} · 推理：${reasoning}
线程状态回执：${status}
Token 用量回执：${usage}`;
        threadList.appendChild(item);
      });
      section.appendChild(threadList);
    }
    const note = createElement("p", "notice", "账号额度和累计 Token 来自 Codex App Server；线程明细来自真实线程列表/通知。Provider 诊断只读取非密钥字段，不读取或展示 API Key；Responses 配置不等于中转站已通过流式、工具调用和结构化输出兼容性测试；usage_url 已配置也不代表额度请求成功。模型、权限与前台页面身份仍须明确回执，App Server 线程列表不自动等于当前前台会话。");
    section.appendChild(note);
    parent.appendChild(section);
  };

  const renderMemoryPanel = (parent) => {
    const section = createElement("section", "panel-section");
    section.appendChild(createElement("h3", "section-title", "任务记忆与上下文"));
    appendDatumRow(section, "本地巡检状态", localControl(taskStatusText()));
    appendDatumRow(section, "任务目标", state.task?.objective ? localControl(state.task.objective) : null);
    appendDatumRow(section, "宿主任务记忆", state.memory?.taskMemory ?? null);
    appendDatumRow(section, "宿主交接记忆", state.memory?.handoffMemory ?? null);
    appendDatumRow(section, "上下文保留", state.memory?.contextRetention ?? null);
    appendDatumRow(section, "页面上下文占用", formatPercentage(metricData("contextUsage")), "", true);
    appendDatumRow(section, "账号累计 Token", metricData("tokenUsage"), " tok", true);
    const localTokenMetric = state.host?.localTelemetry?.metrics?.tokenUsage ?? null;
    appendDatumRow(section, "最近本机会话 Token（未必是前台会话）", localTokenMetric);
    const clientStatus = state.host?.clientStatus;
    if (clientStatus?.status === "observed" && clientStatus.value) {
      const observedStatus = (value) => ({ value, status: "observed", source: clientStatus.source, observedAt: clientStatus.observedAt });
      appendDatumRow(section, "客户端状态剩余", observedStatus(`${clientStatus.value.contextRemainingPercentage}%`));
      appendDatumRow(section, "客户端状态已用", observedStatus(`${clientStatus.value.contextUsedTokens}/${clientStatus.value.contextTotalTokens}`));
      appendDatumRow(section, "客户端额度", observedStatus(clientStatus.value.quotaStatus || "不可用"));
    }
    appendDatumRow(section, "最近交接报告", state.handoff?.status ? localTracked(handoffStatusText(state.handoff.status)) : null);
    const note = createElement("p", "notice", "上下文保留、模型记忆和工具输出清理能力以宿主回执为准。不可读取时不会用本地计时或摘要替代。");
    section.appendChild(note);
    parent.appendChild(section);
  };

  const renderHandoffPanel = (parent, ui) => {
    const section = createElement("section", "panel-section");
    section.appendChild(createElement("h3", "section-title", "交接结果"));
    const handoff = state.handoff || {};
    const reportState = handoff.report || {};
    const reportText = typeof reportState === "string"
      ? reportState
      : typeof reportState.content === "string"
        ? reportState.content
        : typeof reportState.text === "string"
          ? reportState.text
          : "";
    const isReportReady = Boolean(reportState.verified && reportState.status === "ready" && reportText.trim());
    appendDatumRow(section, "本地交接状态", localTracked(handoffStatusText(handoff.status || "unknown")));
    appendDatumRow(section, "有效报告", localTracked(isReportReady ? "报告已生成" : "尚无可用报告"));
    appendDatumRow(section, "报告来源", reportState.source
      ? { value: reportState.source, status: reportState.verified ? "available" : "unavailable", source: reportState.source }
      : null);
    appendDatumRow(section, "报告生成时间", reportState.createdAt
      ? { value: formatDate(reportState.createdAt), status: reportState.verified ? "available" : "unavailable", source: reportState.source || "来源未知" }
      : null);
    const lastObservation = state.host?.observations?.at(-1);
    const oldSessionDatum = handoff.oldSessionId
      ? {
        value: handoff.oldSessionId,
        status: "available",
        source: lastObservation?.sessionId?.value === handoff.oldSessionId ? lastObservation.source : "来源未知"
      }
      : hostData("sessionId");
    appendDatumRow(section, "旧会话", oldSessionDatum);
    const creation = handoff.creation || null;
    const confirmedNewSession = creation?.value === true && creation.status === "observed" && handoff.newSessionId
      ? { ...creation, value: handoff.newSessionId }
      : { value: null, status: creation?.status === "unavailable" ? "unavailable" : "unknown", source: creation?.source || null };
    appendDatumRow(section, "宿主已创建新会话", confirmedNewSession);
    appendDatumRow(section, "宿主已交付报告", handoff.delivery || { value: null, status: "unavailable", source: null });
    appendDatumRow(section, "新会话助手回复", replyStatusDatum(handoff.replyStatus)
      || { value: null, status: "unavailable", source: null });
    renderDynamicReport(section, { compact: true });
    const evidenceList = Array.isArray(handoff.evidence) ? handoff.evidence.slice(-10) : [];
    if (evidenceList.length) {
      const evidenceSection = createElement("div", "evidence-list");
      evidenceList.forEach((entry) => {
        const item = createElement("p", "muted");
        const at = entry?.attemptedAt ? `${formatDate(entry.attemptedAt)} · ` : "";
        item.textContent = `${at}${entry?.status || "未知"} · ${entry?.source || "来源未知"} · ${entry?.detail || "无详细证据"}`.slice(0, 1000);
        evidenceSection.appendChild(item);
      });
      section.appendChild(evidenceSection);
    } else {
      appendDatumRow(section, "交接尝试证据", null);
    }
    section.appendChild(createElement("p", "notice", "“报告已生成”只表示本地报告可用。只有宿主确认新会话 ID 和报告交付后，才显示交接成功。"));
    if (handoff.status === "failed" && creation?.definitelyNotCreated === true) {
      const retry = createElement("button", "button primary", "安全重试新会话创建");
      retry.type = "button";
      retry.disabled = unwrap(state.controls?.featuresEnabled, true) === false || unwrap(state.controls?.features?.handoff, true) === false;
      retry.addEventListener("click", () => {
        enqueue("handoff.retry");
        setPanelNotice(ui, "上一轮已确认没有创建新会话，安全重试已提交。结果仍需读取新会话 ID 和报告正文回执。" );
      });
      section.appendChild(retry);
    }

    if (isReportReady) {
      const fullReport = reportText;
      const report = createElement("pre", "report");
      report.textContent = fullReport.length > 12000
        ? `${fullReport.slice(0, 12000)}\n\n[屏幕预览已截断，复制按钮保留完整报告]`
        : fullReport;
      const copy = createElement("button", "button", "复制完整交接报告");
      copy.type = "button";
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(fullReport);
          setPanelNotice(ui, "完整报告已复制到剪贴板。");
        } catch (_) {
          const textArea = createElement("textarea", "copy-buffer");
          textArea.value = fullReport;
          parent.appendChild(textArea);
          textArea.select();
          let copied = false;
          try { copied = document.execCommand("copy"); } catch (_) {}
          textArea.remove();
          setPanelNotice(ui, copied ? "完整报告已复制到剪贴板。" : "复制失败，请手动选择报告文本。");
        }
      });
      section.append(report, copy);
    } else {
      section.appendChild(createElement("p", "muted", "尚无可显示的交接报告。"));
    }
    parent.appendChild(section);
  };

  const renderStatusPanel = (parent, ui) => {
    const pendingStart = ui.pendingTaskStart;
    if (pendingStart && state.task?.objective === pendingStart.objective
        && state.task?.taskId && state.task.taskId !== pendingStart.previousTaskId
        && state.task?.selectedSessionId === pendingStart.selectedSessionId) {
      ui.newTaskDraft = "";
      ui.pendingTaskStart = null;
    }
    appendHostReadButton(parent, ui);
    renderTaskSummary(parent, ui);
    renderDynamicReport(parent);
    const metricsSection = createElement("section", "panel-section metrics-provenance-section");
    metricsSection.appendChild(createElement("h3", "section-title", "实时指标与来源"));
    appendDatumRow(metricsSection, "生成速度", metricData("tokensPerSecond"), " tok/s", true);
    appendDatumRow(metricsSection, "缓存命中率", formatPercentage(metricData("cacheHitRate")), "", true);
    appendDatumRow(metricsSection, "上下文占用", formatPercentage(metricData("contextUsage")), "", true);
    appendDatumRow(metricsSection, "账号累计 Token", metricData("tokenUsage"), " tok", true);
    parent.appendChild(metricsSection);
    const startableStatuses = new Set(["idle", "completed", "expired"]);
    if (startableStatuses.has(state.task?.status)) {
      const retryExecution = state.task?.retryExecution || {};
      const handoff = state.handoff || {};
      const unresolvedOperations = [];
      if (retryExecution.status === "submission-unverified") unresolvedOperations.push("续发消息提交结果未确认");
      if (handoff.status === "creation-unverified") unresolvedOperations.push("新会话创建结果未确认");
      if (handoff.status === "created-undelivered") unresolvedOperations.push("新会话已创建，但交接报告尚未确认送达");
      if (["delivery-unverified", "delivery-manual-review"].includes(handoff.status)) {
        unresolvedOperations.push("交接报告送达结果未确认");
      }
      if (handoff.status === "failed" && handoff.creation?.definitelyNotCreated !== true) {
        unresolvedOperations.push("新会话创建失败，但无法确认是否已经创建");
      }
      if (handoff.status === "delivery-failed" && handoff.delivery?.definitelyNotDelivered !== true) {
        unresolvedOperations.push("交接报告发送失败，但无法确认是否已经送达");
      }
      const pendingOperations = [];
      if (retryExecution.status === "pending") pendingOperations.push("续发消息仍在处理");
      if (retryExecution.awaitingOutcomeAttemptId) pendingOperations.push("已提交续发消息仍等待结果记录");
      if (handoff.status === "creation-pending") pendingOperations.push("新会话创建仍在处理");
      if (handoff.status === "delivery-pending") pendingOperations.push("交接报告发送仍在处理");
      const needsManualReview = unresolvedOperations.length > 0;
      const reviewOperationsKey = JSON.stringify(unresolvedOperations);
      if (ui.reviewOperationsKey !== reviewOperationsKey) {
        ui.reviewUnresolvedOperationsAcknowledged = false;
        ui.reviewEvidenceDraft = "";
      }
      ui.reviewOperationsKey = reviewOperationsKey;
      if (!needsManualReview) {
        ui.reviewUnresolvedOperationsAcknowledged = false;
        ui.reviewEvidenceDraft = "";
      }
      const startTaskSection = createElement("section", "panel-section task-start-section");
      startTaskSection.appendChild(createElement("h3", "section-title", "新任务"));
      startTaskSection.appendChild(createElement("p", "muted", "填写新目标后开始独立任务。最多 4000 字符。"));
      if (pendingOperations.length) {
        startTaskSection.appendChild(createElement("p", "task-review-warning", `仍有操作在处理中，当前不能开始新任务：${pendingOperations.join("；")}。`));
      }
      if (needsManualReview) {
        const unresolvedList = createElement("ul", "task-review-list");
        unresolvedOperations.forEach((operation) => unresolvedList.appendChild(createElement("li", "", operation)));
        startTaskSection.appendChild(createElement("p", "task-review-warning", "以下操作结果仍未核实。请先检查客户端记录，再决定是否接受这些结果继续新任务。"));
        startTaskSection.appendChild(unresolvedList);
      }
      const startTaskInput = createElement("textarea", "objective-input task-start-input");
      startTaskInput.maxLength = 4000;
      startTaskInput.placeholder = "写下清晰、可核验的新任务目标。";
      startTaskInput.value = ui.newTaskDraft;
      startTaskInput.setAttribute("aria-label", "新任务目标");
      const sessionSelectorLabel = createElement("label", "form-row task-session-label");
      sessionSelectorLabel.appendChild(createElement("span", "form-label", "巡检目标会话"));
      const sessionSelector = createElement("select", "control-select task-session-select");
      sessionSelector.setAttribute("aria-label", "新任务巡检目标会话");
      const availableSessionIds = openSessionIds();
      const preferredSessionId = typeof ui.selectedSessionDraft === "string" && availableSessionIds.includes(ui.selectedSessionDraft)
        ? ui.selectedSessionDraft
        : state.task?.selectedSessionId && availableSessionIds.includes(state.task.selectedSessionId)
          ? state.task.selectedSessionId
          : state.host?.sessionId?.status === "observed" && availableSessionIds.includes(state.host.sessionId.value)
            ? state.host.sessionId.value
            : "";
      const placeholderOption = createElement("option", "", availableSessionIds.length
        ? "选择已打开的会话"
        : "暂无新鲜的已打开会话");
      placeholderOption.value = "";
      sessionSelector.appendChild(placeholderOption);
      availableSessionIds.forEach((sessionId) => {
        const option = createElement("option", "", sessionId);
        option.value = sessionId;
        sessionSelector.appendChild(option);
      });
      sessionSelector.value = preferredSessionId;
      sessionSelector.disabled = availableSessionIds.length === 0;
      sessionSelectorLabel.appendChild(sessionSelector);
      sessionSelector.addEventListener("change", () => { ui.selectedSessionDraft = sessionSelector.value; });
      let reviewCheckbox = null;
      let reviewEvidenceInput = null;
      if (needsManualReview) {
        reviewCheckbox = createElement("input", "task-review-checkbox");
        reviewCheckbox.type = "checkbox";
        reviewCheckbox.checked = ui.reviewUnresolvedOperationsAcknowledged;
        reviewCheckbox.setAttribute("aria-label", "已人工检查客户端，并接受未核实操作结果保持不确定");
        const reviewLabel = createElement("label", "form-row form-check task-review-label");
        reviewLabel.append(reviewCheckbox, createElement("span", "form-label", "我已人工检查客户端，并接受上述结果继续保持未确定。"));
        reviewCheckbox.addEventListener("change", () => {
          ui.reviewUnresolvedOperationsAcknowledged = reviewCheckbox.checked;
        });
        reviewEvidenceInput = createElement("textarea", "retry-input task-review-evidence");
        reviewEvidenceInput.maxLength = 1000;
        reviewEvidenceInput.placeholder = "记录你核对过的客户端情况或作出该决定的依据（至少 8 个字符）。";
        reviewEvidenceInput.value = ui.reviewEvidenceDraft;
        reviewEvidenceInput.setAttribute("aria-label", "人工检查依据");
        reviewEvidenceInput.addEventListener("input", () => { ui.reviewEvidenceDraft = reviewEvidenceInput.value; });
        startTaskSection.append(reviewLabel, reviewEvidenceInput);
      }
      const startTaskButton = createElement("button", "button primary", "开始新任务");
      startTaskButton.type = "button";
      startTaskButton.disabled = unwrap(state.controls?.featuresEnabled, true) === false || unwrap(state.controls?.features?.monitor, true) === false;
      const canSubmitDraft = () => startTaskInput.value.trim().length > 0
        && availableSessionIds.includes(sessionSelector.value)
        && !pendingOperations.length
        && (!needsManualReview || (reviewCheckbox?.checked && reviewEvidenceInput?.value.trim().length >= 8));
      startTaskButton.disabled = !canSubmitDraft();
      startTaskInput.addEventListener("input", () => {
        ui.newTaskDraft = startTaskInput.value;
        startTaskButton.disabled = !canSubmitDraft();
      });
      sessionSelector.addEventListener("change", () => { startTaskButton.disabled = !canSubmitDraft(); });
      reviewCheckbox?.addEventListener("change", () => { startTaskButton.disabled = !canSubmitDraft(); });
      reviewEvidenceInput?.addEventListener("input", () => { startTaskButton.disabled = !canSubmitDraft(); });
      startTaskButton.addEventListener("click", () => {
        const objectiveText = startTaskInput.value.trim();
        if (!objectiveText) {
          setPanelNotice(ui, "请先填写新任务目标。");
          return;
        }
        if (objectiveText.length > 4000) {
          setPanelNotice(ui, "新任务目标最多 4000 字符。");
          return;
        }
        const selectedSessionId = sessionSelector.value;
        if (!availableSessionIds.includes(selectedSessionId)) {
          setPanelNotice(ui, "请选择最近观测到的已打开会话，不能新建空白会话作为巡检目标。");
          return;
        }
        if (pendingOperations.length) {
          setPanelNotice(ui, `新任务暂不能启动，仍有操作在处理中：${pendingOperations.join("；")}。`);
          return;
        }
        const acknowledgeUnresolvedOperations = needsManualReview && Boolean(reviewCheckbox?.checked);
        const reviewEvidence = needsManualReview ? reviewEvidenceInput?.value.trim() || "" : "";
        if (needsManualReview && !acknowledgeUnresolvedOperations) {
          setPanelNotice(ui, "请先勾选已人工检查客户端的确认项。");
          return;
        }
        if (needsManualReview && reviewEvidence.length < 8) {
          setPanelNotice(ui, "人工检查依据至少需要 8 个字符。");
          return;
        }
        ui.newTaskDraft = objectiveText;
        ui.selectedSessionDraft = selectedSessionId;
        ui.pendingTaskStart = {
          objective: objectiveText,
          selectedSessionId,
          previousTaskId: state.task?.taskId || null
        };
        enqueue("task.start", { objective: objectiveText, selectedSessionId, acknowledgeUnresolvedOperations, reviewEvidence });
        setPanelNotice(ui, "新任务请求已提交，等待运行时核验状态并保存目标。");
      });
      startTaskSection.append(sessionSelectorLabel, startTaskInput, startTaskButton);
      parent.appendChild(startTaskSection);
    }

    const taskHistory = Array.isArray(state.taskHistory) ? state.taskHistory : [];
    const recentHistory = taskHistory.slice(-20).reverse();
    const historySection = createElement("section", "panel-section task-history-section");
    historySection.appendChild(createElement("h3", "section-title", "最近任务与交接"));
    if (!recentHistory.length) {
      historySection.appendChild(createElement("p", "muted", "暂无已归档任务。"));
    } else {
      historySection.appendChild(createElement("p", "muted", `当前保留 ${recentHistory.length} 条任务记录（最多 20 条）。`));
      const historyList = createElement("div", "task-history-list");
      recentHistory.forEach((entry) => {
        const oldTask = entry?.task || {};
        const oldHandoff = entry?.handoff || {};
        const item = createElement("article", "task-history-item");
        const objectiveText = typeof oldTask.objective === "string" && oldTask.objective.trim()
          ? oldTask.objective.trim()
          : "未保存任务目标";
        item.appendChild(createElement("h4", "task-history-title", objectiveText));
        item.appendChild(createElement("p", "task-history-meta", `归档时间：${formatDate(entry?.archivedAt)}`));
        const taskStatus = statusText(oldTask.status);
        const handoffStatus = oldHandoff.status || oldHandoff.delivery?.status || oldHandoff.creation?.status;
        item.appendChild(createElement("p", "task-history-meta", `任务：${taskStatus} · 交接：${handoffStatus ? handoffStatusText(handoffStatus) : "无记录"}`));
        const reportContent = typeof oldHandoff.report === "string"
          ? oldHandoff.report
          : typeof oldHandoff.report?.content === "string" ? oldHandoff.report.content : "";
        if (reportContent.trim()) {
          const reportDetails = createElement("details", "task-history-report");
          reportDetails.appendChild(createElement("summary", "", "查看归档交接报告"));
          reportDetails.appendChild(createElement("pre", "report", reportContent));
          item.appendChild(reportDetails);
        }
        if (entry?.reviewAcknowledgement) {
          item.appendChild(createElement(
            "p",
            "task-history-meta",
            `人工检查依据（${entry.reviewAcknowledgement.source || "user-provided"}）：${entry.reviewAcknowledgement.evidence || ""}`
          ));
        }
        historyList.appendChild(item);
      });
      historySection.appendChild(historyList);
    }
    parent.appendChild(historySection);

    const objective = createElement("section", "panel-section");
    objective.appendChild(createElement("h3", "section-title", "任务信息"));
    const objectiveInput = createElement("textarea", "objective-input");
    objectiveInput.maxLength = 8000;
    objectiveInput.placeholder = "填写本地任务目标，保存后用于巡检状态和交接报告。";
    const savedObjective = typeof state.task?.objective === "string" ? state.task.objective : "";
    if (ui.objectiveDraft === savedObjective) ui.objectiveDraft = undefined;
    objectiveInput.value = typeof ui.objectiveDraft === "string" ? ui.objectiveDraft : savedObjective;
    objectiveInput.setAttribute("aria-label", "本地任务目标");
    objectiveInput.addEventListener("input", () => { ui.objectiveDraft = objectiveInput.value; });
    const setObjective = createElement("button", "button", "保存任务目标");
    setObjective.type = "button";
    setObjective.addEventListener("click", () => {
      enqueue("task.set-objective", { objective: objectiveInput.value.trim() });
      setPanelNotice(ui, "任务目标已提交到本地保存流程。");
    });
    objective.append(objectiveInput, setObjective);

    const validReport = state.task?.validReport || {};
    const savedValidReport = {
      content: typeof validReport.content === "string" ? validReport.content : "",
      evidence: typeof validReport.evidence === "string" ? validReport.evidence : ""
    };
    if (ui.validReportDraft && Object.keys(savedValidReport).every((key) => ui.validReportDraft[key] === savedValidReport[key])) {
      ui.validReportDraft = null;
    }
    const validReportInputs = ui.validReportDraft || savedValidReport;
    const validReportSection = createElement("section", "panel-section");
    validReportSection.appendChild(createElement("h3", "section-title", "此前有效报告"));
    appendDatumRow(validReportSection, "报告状态", validReport.status
      ? { value: statusText(validReport.status), status: "available", source: validReport.source || "来源未知", observedAt: validReport.observedAt }
      : null);
    appendDatumRow(validReportSection, "报告来源", validReport.source ? localTracked(validReport.source) : null);
    appendDatumRow(validReportSection, "记录时间", validReport.observedAt
      ? { value: formatDate(validReport.observedAt), status: "available", source: validReport.source || "来源未知" }
      : null);
    appendDatumRow(validReportSection, "来源证据", validReport.evidence ? localTracked(validReport.evidence) : null);
    if (typeof validReport.content === "string" && validReport.content.trim()) {
      const savedReportDetails = createElement("details", "report-details");
      savedReportDetails.appendChild(createElement("summary", "", "查看当前有效报告"));
      savedReportDetails.appendChild(createElement("pre", "report", validReport.content));
      validReportSection.appendChild(savedReportDetails);
    } else {
      validReportSection.appendChild(createElement("p", "muted", "尚未保存此前有效报告。"));
    }

    const validReportInput = createElement("textarea", "valid-report-input");
    validReportInput.maxLength = 12000;
    validReportInput.placeholder = "粘贴至少 40 个字符的此前有效报告，最多 12000 个字符。此记录标记为用户提供，不代表宿主已验证内容。";
    validReportInput.value = validReportInputs.content;
    validReportInput.setAttribute("aria-label", "此前有效报告内容（用户提供）");
    const validReportEvidenceInput = createElement("textarea", "retry-input");
    validReportEvidenceInput.maxLength = 1000;
    validReportEvidenceInput.placeholder = "填写至少 8 个字符的报告来源或有效性依据。";
    validReportEvidenceInput.value = validReportInputs.evidence;
    validReportEvidenceInput.setAttribute("aria-label", "此前有效报告的来源证据");
    const updateValidReportDraft = () => {
      ui.validReportDraft = { content: validReportInput.value, evidence: validReportEvidenceInput.value };
    };
    validReportInput.addEventListener("input", updateValidReportDraft);
    validReportEvidenceInput.addEventListener("input", updateValidReportDraft);
    const saveValidReport = createElement("button", "button primary", "保存此前有效报告");
    saveValidReport.type = "button";
    saveValidReport.addEventListener("click", () => {
      const content = validReportInput.value.trim();
      const evidence = validReportEvidenceInput.value.trim();
      if (content.length < 40) {
        setPanelNotice(ui, "此前有效报告至少需要 40 个字符。");
        return;
      }
      if (content.length > 12000) {
        setPanelNotice(ui, "此前有效报告最多为 12000 个字符。");
        return;
      }
      if (evidence.length < 8) {
        setPanelNotice(ui, "请提供至少 8 个字符的报告来源或有效性依据。");
        return;
      }
      enqueue("task.set-valid-report", { content, evidence });
      setPanelNotice(ui, "此前有效报告已提交为用户提供记录，尚未由宿主核验。");
    });
    validReportSection.append(validReportInput, validReportEvidenceInput, saveValidReport);
    objective.appendChild(validReportSection);

    const progress = state.task?.progress || {};
    const savedProgress = {
      completedItems: Array.isArray(progress.completedItems) ? progress.completedItems.join("\n") : "",
      pendingItems: Array.isArray(progress.pendingItems) ? progress.pendingItems.join("\n") : "",
      evidence: typeof progress.evidence === "string" ? progress.evidence : ""
    };
    if (ui.progressDraft && Object.keys(savedProgress).every((key) => ui.progressDraft[key] === savedProgress[key])) {
      ui.progressDraft = null;
    }
    const progressInputs = ui.progressDraft || {
      ...savedProgress
    };
    const completedInput = createElement("textarea", "retry-input");
    completedInput.maxLength = 8000;
    completedInput.placeholder = "每行填写一项已完成事项。留空表示没有已记录的完成项。";
    completedInput.value = progressInputs.completedItems;
    completedInput.setAttribute("aria-label", "已完成事项，每行一项");
    const pendingInput = createElement("textarea", "retry-input");
    pendingInput.maxLength = 8000;
    pendingInput.placeholder = "每行填写一项未完成事项。";
    pendingInput.value = progressInputs.pendingItems;
    pendingInput.setAttribute("aria-label", "未完成事项，每行一项");
    const progressEvidence = createElement("textarea", "retry-input");
    progressEvidence.maxLength = 1000;
    progressEvidence.placeholder = "说明进度的用户确认依据。";
    progressEvidence.value = progressInputs.evidence;
    progressEvidence.setAttribute("aria-label", "用户确认的进度依据");
    const saveProgress = createElement("button", "button", "保存交接进度");
    saveProgress.type = "button";
    const updateProgressDraft = () => {
      ui.progressDraft = {
        completedItems: completedInput.value,
        pendingItems: pendingInput.value,
        evidence: progressEvidence.value
      };
    };
    completedInput.addEventListener("input", updateProgressDraft);
    pendingInput.addEventListener("input", updateProgressDraft);
    progressEvidence.addEventListener("input", updateProgressDraft);
    saveProgress.addEventListener("click", () => {
      const evidence = progressEvidence.value.trim();
      const completedItems = completedInput.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
      const pendingItems = pendingInput.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
      if (evidence.length < 8) {
        setPanelNotice(ui, "请提供至少 8 个字符的进度依据。" );
        return;
      }
      if (completedItems.length + pendingItems.length === 0) {
        setPanelNotice(ui, "请至少记录一项已完成或未完成事项。" );
        return;
      }
      if (completedItems.length > 50 || pendingItems.length > 50 || [...completedItems, ...pendingItems].some((item) => item.length > 1000)) {
        setPanelNotice(ui, "每类最多 50 项，每项最多 1000 字符。" );
        return;
      }
      enqueue("task.set-progress", { completedItems, pendingItems, evidence });
      setPanelNotice(ui, "交接进度已提交为用户提供记录，宿主尚未确认这些事项。" );
    });
    objective.append(
      createElement("h3", "section-title", "交接进度（用户提供）"),
      completedInput,
      pendingInput,
      progressEvidence,
      saveProgress
    );

    const retryEvidence = createElement("textarea", "retry-input");
    retryEvidence.maxLength = 4000;
    retryEvidence.placeholder = "填写已核验的重试结果或错误证据。该按钮只登记结果，不会伪装成已发送重试。";
    retryEvidence.setAttribute("aria-label", "已核验的重试结果证据");
    retryEvidence.value = ui.retryEvidenceDraft || "";
    retryEvidence.addEventListener("input", () => { ui.retryEvidenceDraft = retryEvidence.value; });
    const retryButtons = createElement("div", "button-row");
    const recordInvalid = createElement("button", "button", "记录无效重试");
    recordInvalid.type = "button";
    recordInvalid.addEventListener("click", () => {
      const evidence = retryEvidence.value.trim();
      if (evidence.length < 8) {
        setPanelNotice(ui, "请填写至少 8 个字符的失败说明，作为用户提供的证据来源。");
        return;
      }
      enqueue("retry.record", { outcome: "invalid", evidence, attemptId: state.task?.retryExecution?.awaitingOutcomeAttemptId || null });
      setPanelNotice(ui, "无效结果已提交登记。客户端重试是否执行仍以宿主回执为准。");
    });
    const recordProgress = createElement("button", "button", "记录有效进展");
    recordProgress.type = "button";
    recordProgress.addEventListener("click", () => {
      const evidence = retryEvidence.value.trim();
      if (!evidence) {
        setPanelNotice(ui, "请先填写可核验的进展证据。");
        return;
      }
      enqueue("retry.record", { outcome: "progress", evidence, attemptId: state.task?.retryExecution?.awaitingOutcomeAttemptId || null });
      setPanelNotice(ui, "进展已提交登记。");
    });
    retryButtons.append(recordInvalid, recordProgress);
    objective.append(retryEvidence, retryButtons);
    const retryExecution = state.task?.retryExecution;
    if (retryExecution?.status === "failed" && retryExecution.definitelyNotSubmitted === true) {
      const retrySubmit = createElement("button", "button primary", "安全重试未提交的续发消息");
      retrySubmit.type = "button";
      retrySubmit.disabled = unwrap(state.controls?.featuresEnabled, true) === false || unwrap(state.controls?.features?.monitor, true) === false;
      retrySubmit.addEventListener("click", () => {
        enqueue("retry.submit");
        setPanelNotice(ui, "上一条续发有证据确认未提交，安全重试请求已提交。" );
      });
      objective.appendChild(retrySubmit);
    }
    const complete = createElement("button", "button danger", "确认任务已完成并停止巡检");
    complete.type = "button";
    complete.addEventListener("click", () => {
      if (!window.confirm("确认该任务已真实完成，并立即停止巡检与后续重试？")) return;
      enqueue("task.complete", { confirmedBy: "user" });
      setPanelNotice(ui, "完成确认已提交，本地运行时将停止该任务的巡检与重试。");
    });
    objective.appendChild(complete);
    parent.appendChild(objective);
  };

  const panelTitle = {
    status: "工作台",
    team: "团队",
    model: "模型/权限",
    memory: "记忆",
    parameters: "参数",
    handoff: "任务",
    appearance: "设置",
    tools: "更多工具与本地偏好"
  };

  const capturePanelDetails = (root) => {
    const entries = [];
    const occurrences = new Map();
    const visit = (node) => {
      for (const child of node?.children || []) {
        if (child.tagName === "DETAILS") {
          const summary = (child.children || []).find((item) => item.tagName === "SUMMARY");
          const summaryText = String(summary?.textContent || "").trim().replace(/\s+\d+$/, "");
          const base = `${child.className || ""}::${summaryText}`;
          const occurrence = occurrences.get(base) || 0;
          occurrences.set(base, occurrence + 1);
          entries.push({ key: `${base}#${occurrence}`, open: child.open === true });
        }
        visit(child);
      }
    };
    visit(root);
    return entries;
  };

  const restorePanelDetails = (root, entries) => {
    const saved = new Map((Array.isArray(entries) ? entries : []).map((entry) => [entry.key, entry.open === true]));
    const occurrences = new Map();
    const visit = (node) => {
      for (const child of node?.children || []) {
        if (child.tagName === "DETAILS") {
          const summary = (child.children || []).find((item) => item.tagName === "SUMMARY");
          const summaryText = String(summary?.textContent || "").trim().replace(/\s+\d+$/, "");
          const base = `${child.className || ""}::${summaryText}`;
          const occurrence = occurrences.get(base) || 0;
          occurrences.set(base, occurrence + 1);
          const key = `${base}#${occurrence}`;
          if (saved.has(key)) child.open = saved.get(key);
        }
        visit(child);
      }
    };
    visit(root);
  };

  const panelSignature = (name) => {
    const task = state.task || {};
    const team = state.team || {};
    const handoff = state.handoff || {};
    const host = state.host || {};
    const signatureValue = {
      name,
      // Tool controls are patched in place by renderState, not by replacing the panel DOM.
      tools: name === "tools" ? { view: "tools" } : undefined,
      task: name === "status" ? {
        status: task.status,
        taskHistory: Array.isArray(state.taskHistory) ? state.taskHistory.slice(-20).map((entry) => {
          const report = typeof entry?.handoff?.report === "string"
            ? entry.handoff.report
            : typeof entry?.handoff?.report?.content === "string" ? entry.handoff.report.content : "";
          return {
            archivedAt: entry?.archivedAt,
            objective: entry?.task?.objective,
            selectedSessionId: entry?.task?.selectedSessionId,
            status: entry?.task?.status,
            stopReason: entry?.task?.stopReason,
            handoffStatus: entry?.handoff?.status || entry?.handoff?.delivery?.status || entry?.handoff?.creation?.status,
            reportLength: report.length,
            reportTail: report.slice(-96),
            reviewAcknowledgement: entry?.reviewAcknowledgement
          };
        }) : [],
        startedAt: task.startedAt,
        deadlineAt: task.deadlineAt,
        nextInspectionAt: task.nextInspectionAt,
        inspectionCount: task.inspectionCount,
        lastInspection: task.lastInspection,
        consecutiveInvalidRetries: task.consecutiveInvalidRetries,
        stopReason: task.stopReason,
        objective: task.objective,
        validReport: task.validReport,
        dynamicReport: task.dynamicReport,
        dynamicReportHistory: task.dynamicReportHistory,
        remainingMs: task.remainingMs,
        connection: host.connection,
        sessionId: host.sessionId,
        generation: host.generation,
        metrics: host.metrics,
        selectedSessionId: task.selectedSessionId,
        openSessionIds: host.openSessionIds,
        retryExecution: task.retryExecution ? {
          status: task.retryExecution.status,
          awaitingOutcomeAttemptId: task.retryExecution.awaitingOutcomeAttemptId,
          definitelyNotSubmitted: task.retryExecution.definitelyNotSubmitted
        } : null,
        handoffReview: {
          status: handoff.status,
          replyStatus: handoff.replyStatus,
          creationStatus: handoff.creation?.status,
          definitelyNotCreated: handoff.creation?.definitelyNotCreated,
          deliveryStatus: handoff.delivery?.status,
          definitelyNotDelivered: handoff.delivery?.definitelyNotDelivered
        },
      } : undefined,
      team: name === "team" ? {
        enabled: team.enabled,
        currentSessionId: team.currentSessionId,
        roles: team.roles,
        totalRecords: team.totalRecords,
        records: Array.isArray(team.records) ? team.records.slice(-30) : [],
        memberCount: host.teamMemberCount
      } : undefined,
      model: name === "model" || name === "parameters" ? {
        model: host.model,
        reasoning: host.reasoning,
        permissions: host.permissions,
        clientStatus: host.clientStatus,
        providerConfig: host.appServer?.providerConfig,
        parameters: state.controls?.parameters
      } : undefined,
      memory: name === "memory" ? {
        objective: task.objective,
        status: task.status,
        metrics: host.metrics,
        handoffStatus: handoff.status
      } : undefined,
      handoff: name === "handoff" ? {
        status: handoff.status,
        reportLength: typeof handoff.report === "string" ? handoff.report.length : handoff.report?.content?.length,
        reportTail: typeof handoff.report === "string" ? handoff.report.slice(-96) : handoff.report?.content?.slice(-96),
        creation: handoff.creation,
        delivery: handoff.delivery,
        oldSessionId: handoff.oldSessionId,
        newSessionId: handoff.newSessionId,
        reportDelivered: handoff.reportDelivered,
        evidence: handoff.evidence,
        updatedAt: handoff.updatedAt
      } : undefined,
      appearance: name === "appearance" ? uiAppearanceSignature(state) : undefined
    };
    try { return JSON.stringify(signatureValue); } catch (_) { return `${name}:unserializable-state`; }
  };

  const positionPanel = (ui) => {
    if (!ui.panelOpen || ui.panel.hidden || ui.panelDrag) return;
    const editor = findComposer();
    const rect = editor?.getBoundingClientRect?.();
    const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 1024;
    const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 768;
    const width = Math.max(220, Math.min(520, rect?.width || 520, viewportWidth - 24));
    ui.panel.style.position = "fixed";
    ui.panel.style.right = "auto";
    ui.panel.style.width = `${width}px`;

    // All views use one floating shell. Migrate the first legacy per-view point
    // to a shared anchor so switching the view cannot move the window.
    const legacySaved = ui.panelPositions?.[ui.activePanel];
    const saved = ui.panelPositions?.shared || legacySaved;
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      const left = Math.max(8, Math.min(saved.x, viewportWidth - width - 8));
      const top = Math.max(8, Math.min(saved.y, viewportHeight - 120));
      if (!ui.panelPositions.shared) {
        ui.panelPositions.shared = { x: left, y: top };
        savePanelPositions(ui.panelPositions);
      }
      ui.panelAutoPosition = { left, top, bottom: null, maxHeight: viewportHeight * 0.72 };
      ui.panel.style.left = `${left}px`;
      ui.panel.style.top = `${top}px`;
      ui.panel.style.bottom = "auto";
      ui.panel.style.maxHeight = `${Math.min(viewportHeight * 0.72, viewportHeight - top - 8)}px`;
      return;
    }

    // Keep the initial composer-relative anchor stable across heartbeat and scroll.
    // Viewport changes only clamp the cached point; they do not re-anchor to a moving composer.
    if (ui.panelAutoPosition) {
      const cached = ui.panelAutoPosition;
      const left = Math.max(8, Math.min(cached.left, viewportWidth - width - 8));
      ui.panel.style.left = `${left}px`;
      if (Number.isFinite(cached.top)) {
        const top = Math.max(8, Math.min(cached.top, viewportHeight - 120));
        ui.panel.style.top = `${top}px`;
        ui.panel.style.bottom = "auto";
        ui.panel.style.maxHeight = `${Math.min(viewportHeight * 0.72, viewportHeight - top - 8)}px`;
        ui.panelAutoPosition = { ...cached, left, top };
      } else {
        const bottom = Math.max(8, Math.min(Number(cached.bottom) || 8, viewportHeight - 8));
        ui.panel.style.top = "auto";
        ui.panel.style.bottom = `${bottom}px`;
        ui.panel.style.maxHeight = `${Math.min(Number(cached.maxHeight) || viewportHeight * 0.62, viewportHeight * 0.62, viewportHeight - bottom - 8)}px`;
        ui.panelAutoPosition = { ...cached, left, bottom };
      }
      return;
    }

    if (!rect) {
      const left = 12;
      const top = Math.max(12, Math.round(viewportHeight * 0.2));
      ui.panel.style.left = `${left}px`;
      ui.panel.style.top = `${top}px`;
      ui.panel.style.bottom = "auto";
      ui.panel.style.maxHeight = `${Math.max(160, viewportHeight - top - 12)}px`;
      ui.panelAutoPosition = { left, top, bottom: null, maxHeight: viewportHeight - top - 12 };
      return;
    }
    const editorTop = rect.top || viewportHeight - 160;
    const launcherTop = Math.max(8, editorTop - LAUNCHER_OFFSET);
    const left = Math.max(12, Math.min(rect.left || 12, viewportWidth - width - 12));
    ui.panel.style.left = `${left}px`;
    ui.panel.style.top = "auto";
    if (launcherTop >= 160) {
      const bottom = viewportHeight - launcherTop + 8;
      const maxHeight = Math.min(viewportHeight * 0.62, launcherTop - 16);
      ui.panel.style.bottom = `${bottom}px`;
      ui.panel.style.maxHeight = `${maxHeight}px`;
      ui.panelAutoPosition = { left, top: null, bottom, maxHeight };
    } else {
      const belowTop = Math.min(viewportHeight - 140, rect.bottom + 8);
      const top = Math.max(8, belowTop);
      const maxHeight = Math.min(viewportHeight * 0.62, viewportHeight - belowTop - 8);
      ui.panel.style.top = `${top}px`;
      ui.panel.style.bottom = "auto";
      ui.panel.style.maxHeight = `${maxHeight}px`;
      ui.panelAutoPosition = { left, top, bottom: null, maxHeight };
    }
  };

  const positionLauncher = (ui) => {
    const editor = findComposer();
    const rect = editor?.getBoundingClientRect?.();
    const appearance = ui.appearance || defaultAppearance;
    const followsComposer = appearance.anchorMode === "composer";
    const useComposerAnchor = Boolean(rect) && followsComposer;
    const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 1024;
    const viewportHeight = window.innerHeight || 768;
    const preferredWidth = numberInRange(appearance.launcherWidth, defaultAppearance.launcherWidth, 220, 720);
    const width = Math.min(preferredWidth, Math.max(0, viewportWidth - 24));
    const baseLeft = useComposerAnchor ? (rect?.left || 12) : 12;
    const editorTop = rect?.top || viewportHeight - 160;
    const baseTop = useComposerAnchor ? Math.max(8, editorTop - LAUNCHER_OFFSET) : Math.max(8, viewportHeight - 82);
    const anchorLeft = Math.max(12, Math.min(baseLeft, viewportWidth - width - 12));
    const minOffsetX = 12 - anchorLeft;
    const maxOffsetX = viewportWidth - width - 12 - anchorLeft;
    const boundedOffsetX = Math.max(minOffsetX, Math.min(maxOffsetX, appearance.launcherOffsetX));
    const minOffsetY = 8 - baseTop;
    const maxOffsetY = viewportHeight - 30 - 8 - baseTop;
    const boundedOffsetY = Math.max(minOffsetY, Math.min(maxOffsetY, appearance.launcherOffsetY));
    ui.host.style.setProperty?.("--gca-launcher-offset-x", `${boundedOffsetX}px`);
    ui.host.style.setProperty?.("--gca-launcher-offset-y", `${boundedOffsetY}px`);
    ui.launcher.style.position = "fixed";
    ui.launcher.style.left = `calc(${anchorLeft}px + var(--gca-launcher-offset-x, 0px))`;
    ui.launcher.style.width = `min(${width}px, var(--gca-launcher-width, ${preferredWidth}px))`;
    ui.launcher.style.top = `calc(${baseTop}px + var(--gca-launcher-offset-y, 0px))`;
  };

  // The telemetry strip is deliberately outside the popup. It remains visible
  // under the composer while the feature panel is opened or closed.
  const positionMetricsBar = (ui) => {
    const editor = findComposer();
    const rect = editor?.getBoundingClientRect?.();
    const appearance = ui.appearance || defaultAppearance;
    // Keep the status strip visible while Composer is mounting.
    const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 1024;
    const viewportHeight = window.innerHeight || 768;
    const launcherRect = ui.launcher.getBoundingClientRect?.();
    const launcherLeft = Number.isFinite(launcherRect?.left) ? launcherRect.left : (rect?.left || 12);
    const launcherTop = Number.isFinite(launcherRect?.top)
      ? launcherRect.top
      : rect && appearance.anchorMode === "composer" ? Math.max(8, (rect.top || 0) - LAUNCHER_OFFSET) : Math.max(8, viewportHeight - 82);
    const measuredLauncherWidth = Number.isFinite(launcherRect?.width) && launcherRect.width > 0
      ? launcherRect.width
      : numberInRange(appearance.launcherWidth, defaultAppearance.launcherWidth, 220, 720);
    const preferredWidth = numberInRange(appearance.metricsWidth, defaultAppearance.metricsWidth, 220, 900);
    const availableRight = viewportWidth - (launcherLeft + measuredLauncherWidth + 6) - 12;
    const placeBesideLauncher = availableRight >= 150;
    const metricsWidth = placeBesideLauncher
      ? Math.min(preferredWidth, availableRight)
      : Math.min(preferredWidth, viewportWidth - 24);
    const metricsLeft = placeBesideLauncher
      ? launcherLeft + measuredLauncherWidth + 6
      : Math.max(12, Math.min(launcherLeft, viewportWidth - metricsWidth - 12));
    const metricsTop = placeBesideLauncher
      ? launcherTop
      : Math.max(8, launcherTop - 32);
    const launcherHeight = Number.isFinite(launcherRect?.height) && launcherRect.height > 0 ? launcherRect.height : 30;
    const launcherRight = launcherLeft + measuredLauncherWidth;
    const launcherBottom = launcherTop + launcherHeight;
    const metricsHeight = 26;
    let finalLeft = Math.max(12, Math.min(metricsLeft + appearance.metricsOffsetX, viewportWidth - metricsWidth - 12));
    let finalTop = Math.max(8, Math.min(metricsTop + appearance.metricsOffsetY, viewportHeight - metricsHeight - 8));
    const overlapsLauncher = () => finalLeft < launcherRight && finalLeft + metricsWidth > launcherLeft
      && finalTop < launcherBottom && finalTop + metricsHeight > launcherTop;
    if (overlapsLauncher()) {
      const aboveTop = launcherTop - metricsHeight - 6;
      const belowTop = launcherBottom + 6;
      if (aboveTop >= 8) {
        finalTop = aboveTop;
      } else if (belowTop + metricsHeight <= viewportHeight - 8) {
        finalTop = belowTop;
      } else {
        const leftCandidate = launcherLeft - metricsWidth - 6;
        const rightCandidate = launcherRight + 6;
        if (leftCandidate >= 12) finalLeft = leftCandidate;
        else if (rightCandidate + metricsWidth <= viewportWidth - 12) finalLeft = rightCandidate;
        else finalTop = Math.max(8, Math.min(launcherTop - metricsHeight - 6, viewportHeight - metricsHeight - 8));
      }
    }
    ui.metricsBar.style.position = "fixed";
    ui.metricsBar.style.left = `${finalLeft}px`;
    ui.metricsBar.style.width = `${metricsWidth}px`;
    ui.metricsBar.style.top = `${finalTop}px`;
    ui.metricsBar.style.opacity = String(appearance.metricsOpacity);
    ui.metricsBar.classList?.toggle("metrics-above-launcher", finalTop < launcherTop);
  };

  const renderAppearancePanel = (parent, ui) => {
    const appearance = ui.appearance || readAppearance();
    const description = createElement("p", "muted", "设置菜单锚点、显示字段和浮层位置。修改仅保存在本机。拖动定位开启后，可拖动菜单与状态栏上的点状手柄。");
    parent.appendChild(description);
    const themeRow = createElement("label", "form-row");
    themeRow.appendChild(createElement("span", "form-label", "统一主题"));
    const themeSelect = createElement("select", "control-select appearance-theme");
    themeSelect.setAttribute("aria-label", "助手统一主题");
    for (const [value, label] of [["system", "跟随系统"], ["light", "浅色"], ["dark", "深色"]]) {
      const option = createElement("option", "", label);
      option.value = value;
      option.selected = appearance.themeMode === value;
      themeSelect.appendChild(option);
    }
    themeSelect.value = appearance.themeMode;
    themeSelect.addEventListener("change", () => applyAppearance(ui, { ...ui.appearance, themeMode: themeSelect.value }));
    themeRow.appendChild(themeSelect);
    parent.appendChild(themeRow);
    const anchorRow = createElement("label", "form-row");
    anchorRow.appendChild(createElement("span", "form-label", "位置锚点"));
    const anchorSelect = createElement("select", "control-select appearance-anchor");
    anchorSelect.setAttribute("aria-label", "助手浮层位置锚点");
    anchorSelect.setAttribute("data-appearance-key", "anchorMode");
    for (const [value, label] of [["composer", "跟随输入栏"], ["screen", "自由浮动·左下"]]) {
      const option = createElement("option", "", label);
      option.value = value;
      if (appearance.anchorMode === value) option.selected = true;
      anchorSelect.appendChild(option);
    }
    anchorSelect.addEventListener("change", () => applyAppearance(ui, { ...ui.appearance, anchorMode: anchorSelect.value }));
    anchorRow.appendChild(anchorSelect);
    parent.appendChild(anchorRow);

    const dragRow = createElement("label", "form-row appearance-check-row");
    const dragToggle = createElement("input", "appearance-input appearance-checkbox");
    dragToggle.type = "checkbox";
    dragToggle.checked = appearance.dragEnabled;
    dragToggle.setAttribute("aria-label", "开启拖动定位");
    dragToggle.setAttribute("data-appearance-key", "dragEnabled");
    dragToggle.addEventListener("change", () => applyAppearance(ui, { ...ui.appearance, dragEnabled: dragToggle.checked }));
    dragRow.append(dragToggle, createElement("span", "form-label", "开启拖动定位"));
    parent.appendChild(dragRow);

    const layoutRow = createElement("label", "form-row");
    layoutRow.appendChild(createElement("span", "form-label", "菜单布局"));
    const layoutSelect = createElement("select", "control-select");
    layoutSelect.setAttribute("aria-label", "菜单布局密度");
    layoutSelect.setAttribute("data-appearance-key", "launcherLayout");
    for (const [value, label] of [["compact", "紧凑"], ["adaptive", "自适应"], ["spacious", "宽松"]]) {
      const option = createElement("option", "", label); option.value = value; layoutSelect.appendChild(option);
    }
    layoutSelect.value = appearance.launcherLayout;
    layoutSelect.addEventListener("change", () => applyAppearance(ui, { ...ui.appearance, launcherLayout: layoutSelect.value }));
    layoutRow.appendChild(layoutSelect);
    parent.appendChild(layoutRow);

    const fields = [
      ["菜单宽度", "launcherWidth", 220, 720, 10, "px"],
      ["菜单透明度", "launcherOpacity", 0.25, 1, 0.05, ""],
      ["菜单横向偏移", "launcherOffsetX", -600, 600, 1, "px"],
      ["菜单纵向偏移", "launcherOffsetY", -300, 300, 1, "px"],
      ["状态栏宽度", "metricsWidth", 220, 900, 10, "px"],
      ["状态栏透明度", "metricsOpacity", 0.25, 1, 0.05, ""],
      ["状态栏横向偏移", "metricsOffsetX", -600, 600, 1, "px"],
      ["状态栏纵向偏移", "metricsOffsetY", -300, 300, 1, "px"]
    ];
    for (const [label, key, min, max, step, suffix] of fields) {
      const row = createElement("label", "form-row");
      row.appendChild(createElement("span", "form-label", label));
      const input = createElement("input", "appearance-input");
      input.type = "number";
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(appearance[key]);
      input.setAttribute("data-appearance-key", key);
      const unit = createElement("span", "inline-status", suffix || "0–1");
      input.addEventListener("input", () => {
        const next = normalizeAppearance({ ...ui.appearance, [key]: input.value });
        applyAppearance(ui, next);
      });
      row.append(input, unit);
      parent.appendChild(row);
    }

    const visibilityHeading = createElement("h3", "section-title", "状态栏显示字段");
    parent.appendChild(visibilityHeading);
    const visibilityGrid = createElement("div", "appearance-visibility-grid");
    const metricLabels = {
      rounds: "轮次",
      steps: "步骤",
      tokensPerSecond: "生成速度",
      tokenUsage: "账号累计 Token",
      cacheHitRate: "缓存命中率",
      contextUsage: "上下文占用"
    };
    for (const key of METRIC_KEYS) {
      const label = createElement("label", "appearance-metric-toggle");
      const checkbox = createElement("input", "appearance-input appearance-checkbox");
      checkbox.type = "checkbox";
      checkbox.checked = appearance.visibleMetrics[key];
      checkbox.setAttribute("aria-label", `显示${metricLabels[key]}`);
      checkbox.setAttribute("data-appearance-metric", key);
      checkbox.addEventListener("change", () => {
        const visibleMetrics = { ...ui.appearance.visibleMetrics, [key]: checkbox.checked };
        applyAppearance(ui, { ...ui.appearance, visibleMetrics });
      });
      label.append(checkbox, createElement("span", "form-label", metricLabels[key]));
      visibilityGrid.appendChild(label);
    }
    parent.appendChild(visibilityGrid);
    const apply = makeButton("确认并立即更新状态栏", "应用显示字段和透明度设置");
    apply.addEventListener("click", () => {
      applyAppearance(ui, ui.appearance);
      renderMetrics(ui);
      setPanelNotice(ui, "状态栏显示字段和菜单透明度已立即更新。");
    });
    const reset = makeButton("恢复默认", "恢复助手菜单、状态栏和浮动面板默认布局");
    reset.addEventListener("click", () => {
      ui.panelPositions = {};
        ui.panelAutoPosition = null;
      ui.panelSections = {};
      savePanelPositions(ui.panelPositions);
      savePanelSections(ui.panelSections);
      applyAppearance(ui, { ...defaultAppearance });
      renderPanel(ui, { force: true });
    });
    parent.append(apply, reset);
  };

  const buildDiagnosticPayload = (description) => {
    const sensitiveKey = /(?:api.?key|access.?token|refresh.?token|authorization|cookie|password|secret|session.?id|thread.?id|turn.?id|envkeyvalue)/i;
    const clean = (value, key = "", depth = 0) => {
      if (sensitiveKey.test(key)) return "[已脱敏]";
      if (depth > 8) return "[深度限制]";
      if (value === null || typeof value === "boolean" || typeof value === "number") return value;
      if (typeof value === "string") return value.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,"Bearer [已脱敏]").replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)\s*[:=]\s*)[^\s,;]+/gi,"$1[已脱敏]").replace(/([?&](?:token|key|auth|signature)=)[^&#\s]+/gi,"$1[已脱敏]").slice(0,4000);
      if (Array.isArray(value)) return value.slice(-50).map(v=>clean(v,key,depth+1));
      if (typeof value === "object") { const out={}; for(const [k,v] of Object.entries(value).slice(0,100)){if(/^(?:messages|conversationBody|rawHtml|promptContent)$/i.test(k))continue;out[k]=clean(v,k,depth+1);}return out; }
      return String(value).slice(0,1000);
    };
    const current=stateRef.current||{},task=current.task||{},host=current.host||{};
    return {
      format:"gpt-client-assistant-diagnostic",schemaVersion:1,pluginVersion:"0.4.4",
      generatedAt:new Date().toISOString(),description:String(description||"").trim().slice(0,4000),
      privacy:{secretsRedacted:true,conversationBodyIncluded:false,sessionAndThreadIdentifiersRedacted:true,note:"导出前仍应人工检查；本文件不会自动上传。"},
      task:clean({taskId:task.taskId,objective:task.objective,status:task.status,startedAt:task.startedAt,stoppedAt:task.stoppedAt,stopReason:task.stopReason,progress:task.progress,dynamicReport:task.dynamicReport,dynamicReportHistory:(task.dynamicReportHistory||[]).slice(-30),retryExecution:task.retryExecution,retryReasons:task.retryReasons,history:(current.taskHistory||[]).slice(-10)}),
      host:clean({connection:host.connection,clientStatus:host.clientStatus,model:host.model,reasoning:host.reasoning,permissions:host.permissions,metrics:host.metrics,appServer:host.appServer,observations:(host.observations||[]).slice(-20)}),
      team:clean({enabled:current.team?.enabled,roles:(current.team?.roles||[]).map(role=>({id:role.id,enabled:role.enabled,dispatch:role.dispatch})),records:(current.team?.records||[]).slice(-30),totalRecords:current.team?.totalRecords}),
      handoff:clean(current.handoff||{}),
      controls:clean({featuresEnabled:current.controls?.featuresEnabled,features:current.controls?.features,puaEnabled:current.controls?.puaEnabled,complexity:current.controls?.complexity,puaModule:current.controls?.puaModule})
    };
  };
  const createDiagnosticExportWindow = (parent, ui) => {
    const dialog=createElement("section","panel-section diagnostic-export-window");
    dialog.hidden=true;dialog.setAttribute("role","dialog");dialog.setAttribute("aria-modal","true");dialog.setAttribute("aria-label","Bug 反馈与诊断导出");
    const heading=createElement("div","panel-heading");heading.appendChild(createElement("h3","section-title","Bug 反馈与诊断导出"));
    const close=makeButton("关闭诊断窗口","关闭 Bug 诊断窗口");close.addEventListener("click",()=>{dialog.hidden=true;});heading.appendChild(close);
    const description=createElement("textarea","diagnostic-description");description.setAttribute("aria-label","问题描述与复现步骤");description.setAttribute("placeholder","描述问题、复现步骤、预期结果……");description.rows=4;
    const privacy=createElement("p","notice","导出包含当前任务、动态报告、最近宿主观测、团队记录和交接证据；不包含会话正文。密钥和会话/线程标识会脱敏。导出仅保存在本机，不会自动上传。");
    const preview=createElement("pre","diagnostic-preview");preview.hidden=true;
    const buttons=createElement("div","button-row");
    const previewButton=makeButton("预览脱敏报告","生成并检查即将导出的诊断内容");
    previewButton.addEventListener("click",()=>{const payload=buildDiagnosticPayload(description.value);preview.textContent=JSON.stringify(payload,null,2);preview.hidden=false;ui.diagnosticPreview=preview.textContent;});
    const exportButton=makeButton("导出诊断 JSON","下载脱敏后的本地诊断包","button primary");
    exportButton.addEventListener("click",()=>{const payload=buildDiagnosticPayload(description.value);const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json;charset=utf-8"});const objectUrl=URL.createObjectURL(blob);const link=createElement("a");link.href=objectUrl;link.download="gca-bug-diagnostic-"+new Date().toISOString().replace(/[:.]/g,"-")+".json";link.click();URL.revokeObjectURL(objectUrl);});
    buttons.append(previewButton,exportButton);dialog.append(heading,description,privacy,buttons,preview);parent.appendChild(dialog);ui.diagnosticExportWindow=dialog;ui.diagnosticPreview="";return dialog;
  };

  const renderToolsPanel = (parent, ui) => {
    const section = createElement("section", "panel-section tools-panel-section");
    section.appendChild(createElement("h3", "section-title", "常用功能入口"));
    section.appendChild(createElement("p", "muted", "常用操作集中在同一行；屏幕较窄时自动换行。开关与本地偏好按需展开。"));
    const bugExportButton = makeButton("Bug 导出", "打开故障反馈、脱敏预览和诊断导出窗口");
    bugExportButton.addEventListener("click", () => {
      const dialog = ui.diagnosticExportWindow?.parentElement === section ? ui.diagnosticExportWindow : createDiagnosticExportWindow(section, ui);
      dialog.hidden = false;
    });
    section.appendChild(bugExportButton);

    parent.appendChild(section);
  };

  const renderPanel = (ui, options = {}) => {
    const force = options.force === true;
    const panel = ui.panel;
    const name = ui.activePanel;
    panel.hidden = !ui.panelOpen;
    ui.launchButton.setAttribute("aria-expanded", String(ui.panelOpen));
    setText(ui.launchButton, ui.panelOpen ? "收起 ▴" : "功能 ▾");
    ui.launchButton.title = ui.panelOpen ? "收起功能面板" : "打开功能面板";
    if (!name) {
      ui.panelBody.hidden = true;
      setText(ui.panelTitle, "功能面板");
      ui.renderedPanel = null;
      ui.lastPanelSignature = null;
      positionLauncher(ui);
      positionPanel(ui);
      positionMetricsBar(ui);
      return;
    }
    const signature = panelSignature(name);
    const activeElement = ui.shadow.activeElement;
    ui.panelBody.hidden = false;
    if (ui.renderedPanel === name && ui.lastPanelSignature === signature && !force) {
      positionPanel(ui);
      return;
    }
    const isEditingText = activeElement && panel.contains(activeElement)
      && (activeElement.tagName === "TEXTAREA" || (activeElement.tagName === "INPUT" && activeElement.type !== "checkbox"));
    if (ui.renderedPanel === name && isEditingText) {
      ui.panelDirty = true;
      return;
    }
    if (ui.renderedPanel === name && ui.panelOpen && !force) {
      // Never replace a visible panel during a background state heartbeat.
      // Patch live counters in place and defer the full snapshot refresh to the user.
      ui.panelDirty = true;
      ui.refreshButton?.setAttribute?.("data-dirty", "true");
      if (ui.refreshButton) {
        ui.refreshButton.title = "数据已更新，点击刷新当前面板";
        setText(ui.refreshButton, "刷新 •");
      }
      positionPanel(ui);
      return;
    }
    if (ui.renderedPanel) {
      ui.panelDetails ||= Object.create(null);
      ui.panelScrollPositions ||= Object.create(null);
      ui.panelDetails[ui.renderedPanel] = capturePanelDetails(ui.panelBody);
      ui.panelScrollPositions[ui.renderedPanel] = Number(ui.panelBody.scrollTop) || 0;
    }
    setText(ui.panelTitle, panelTitle[name] || "运行信息");
    ui.panelBody.replaceChildren();
    ui.noticeElement = createElement("p", "notice panel-notice", ui.notice || "状态按来源区分，当前不可读取的字段不会填入示例值。");
    ui.panelBody.appendChild(ui.noticeElement);
    if (name === "status") renderStatusPanel(ui.panelBody, ui);
    if (name === "team") renderTeamPanel(ui.panelBody, ui);
    if (name === "model" || name === "parameters") renderModelPanel(ui.panelBody, ui);
    if (name === "memory") renderMemoryPanel(ui.panelBody);
    if (name === "handoff") renderHandoffPanel(ui.panelBody, ui);
    if (name === "appearance") renderAppearancePanel(ui.panelBody, ui);
    if (name === "tools") renderToolsPanel(ui.panelBody, ui);
    restorePanelDetails(ui.panelBody, ui.panelDetails?.[name]);
    ui.panelBody.scrollTop = Number(ui.panelScrollPositions?.[name]) || 0;
    ui.panelDetails ||= Object.create(null);
    ui.panelDetails[name] = capturePanelDetails(ui.panelBody);
    ui.panelScrollPositions ||= Object.create(null);
    ui.panelScrollPositions[name] = Number(ui.panelBody.scrollTop) || 0;
    ui.renderedPanel = name;
    ui.lastPanelSignature = signature;
    ui.panelDirty = false;
    ui.refreshButton?.setAttribute?.("data-dirty", "false");
    if (ui.refreshButton) {
      ui.refreshButton.title = "刷新当前面板数据";
      setText(ui.refreshButton, "刷新");
    }
    positionLauncher(ui);
    positionPanel(ui);
    positionMetricsBar(ui);
  };

  const addStyle = (shadowRoot) => {
    const style = document.createElement("style");
    style.textContent = `
      :host { all:initial; display:block; width:100%; height:100%; box-sizing:border-box; color:var(--gca-text); font-family:Inter,Segoe UI,sans-serif; --gca-text:#182230; --gca-muted:#475569; --gca-surface:#fff; --gca-surface-soft:#f8fafc; --gca-control:#f1f5f9; --gca-hover:#e2e8f0; --gca-border:#cbd5e1; --gca-primary-text:#123b78; --gca-primary-bg:#dbeafe; --gca-primary-border:#3b82f6; --gca-launcher-width:300px; --gca-launcher-opacity:.72; --gca-launcher-offset-x:0px; --gca-launcher-offset-y:0px; --gca-metrics-opacity:.78; --gca-metrics-offset-x:0px; --gca-metrics-offset-y:6px; }
      :host([data-theme="dark"]) { --gca-text:#f1f5f9; --gca-muted:#cbd5e1; --gca-surface:#17212f; --gca-surface-soft:#202c3d; --gca-control:#263244; --gca-hover:#334155; --gca-border:#475569; --gca-primary-text:#dbeafe; --gca-primary-bg:#1e3a5f; --gca-primary-border:#60a5fa; }
      @media (prefers-color-scheme:dark) { :host([data-theme="system"]) { --gca-text:#f1f5f9; --gca-muted:#cbd5e1; --gca-surface:#17212f; --gca-surface-soft:#202c3d; --gca-control:#263244; --gca-hover:#334155; --gca-border:#475569; --gca-primary-text:#dbeafe; --gca-primary-bg:#1e3a5f; --gca-primary-border:#60a5fa; } }
      * { box-sizing:border-box; }
      .shell { position:fixed; inset:0; width:auto; color:var(--gca-text); overflow:visible; pointer-events:none; }
      .launcher { display:flex; align-items:center; gap:5px; height:30px; min-height:30px; max-width:calc(100vw - 24px); padding:2px 5px; border:1px solid rgba(203,213,225,.84); border-radius:10px; background:var(--gca-surface); box-shadow:0 3px 12px rgba(15,23,42,.12); backdrop-filter:blur(12px) saturate(1.15); -webkit-backdrop-filter:blur(12px) saturate(1.15); pointer-events:auto; overflow-x:auto; scrollbar-width:none; }
      .launcher::-webkit-scrollbar { display:none; }
      .launcher .panel-nav { flex:0 0 auto; min-width:0; padding:0; border:0; flex-wrap:nowrap; }
      .launcher button:not(.appearance-drag-handle) { min-height:26px; height:26px; padding:4px 7px; line-height:16px; border-radius:8px; }
      .launcher .panel-nav button { padding:4px 7px; font-size:10px; }
      .launcher .operating-layer { display:flex; flex:1 1 100%; flex-direction:column; align-items:stretch; min-width:0; width:100%; gap:6px; }
      .launcher .operating-layer .form-row { gap:6px; }
      .launcher .operating-layer .form-label { display:inline; }
      .launcher .operating-layer .inline-status { display:none; }
      .launcher[data-layout="compact"] { gap:3px; }
      .launcher[data-layout="compact"] .operating-layer, .launcher[data-layout="compact"] .tools-action-row { gap:3px; }
      .launcher[data-layout="spacious"] { gap:8px; padding:5px 8px; }
      .launcher[data-layout="spacious"] .operating-layer, .launcher[data-layout="spacious"] .tools-action-row { gap:8px; }
      .launcher[data-layout="adaptive"] .operating-layer { gap:6px; }
       .operating-layer { display:flex; flex-direction:column; align-items:stretch; width:100%; gap:9px; }
      .tools-action-row { display:flex; flex-wrap:wrap; align-items:center; gap:6px; width:100%; }
      .tools-action-row button { flex:0 0 auto; }
      .tools-preferences { border:1px solid var(--gca-border); border-radius:8px; background:var(--gca-surface-soft); padding:6px 8px; }
      .tools-preferences > summary { cursor:pointer; color:var(--gca-muted); font-size:10px; }
      .tools-preferences-body { display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding-top:8px; }
      .tools-preferences-body .form-row { justify-content:space-between; }
      .feature-toggle-grid { display:flex; flex-wrap:wrap; align-items:stretch; gap:6px 10px; }
      .feature-toggle-row { min-width:0; flex:1 1 180px; align-items:flex-start; }
      .feature-toggle-copy { display:flex; flex-direction:column; min-width:0; gap:2px; }
      .feature-toggle-category { color:var(--gca-primary-text); font-size:9px; font-weight:600; line-height:1.2; }
      .feature-toggle-description { color:var(--muted); font-size:10px; line-height:1.35; white-space:normal; }
      .feature-toggle-row { display:inline-flex; align-items:center; gap:5px; min-height:22px; padding:2px 4px; border:1px solid var(--gca-border); border-radius:6px; background:var(--gca-surface); }
      .feature-toggle-checkbox { width:14px; height:14px; accent-color:#2563eb; }
      .menu-editor { position:relative; flex:0 0 auto; }
      .menu-editor > summary { list-style:none; display:inline-flex; align-items:center; min-height:26px; padding:4px 8px; border:1px solid var(--gca-border); border-radius:8px; background:var(--gca-surface-soft); color:var(--gca-muted); font-size:10px; cursor:pointer; white-space:nowrap; }
      .menu-editor > summary::-webkit-details-marker { display:none; }
      .menu-editor[open] > summary { color:var(--gca-primary-text); border-color:var(--gca-primary-border); }
      .menu-editor-body { position:absolute; top:calc(100% + 6px); right:0; z-index:5; display:grid; gap:6px; width:min(260px,calc(100vw - 24px)); padding:10px; border:1px solid var(--gca-border); border-radius:10px; background:var(--gca-surface); box-shadow:0 8px 24px rgba(15,23,42,.2); }
      .menu-editor-title { font-size:10px; font-weight:700; color:var(--gca-text); }
      .menu-editor-row { display:flex; align-items:center; gap:8px; min-height:26px; padding:3px 5px; border-radius:6px; background:var(--gca-surface-soft); cursor:pointer; }
      .menu-feature-checkbox { width:14px; height:14px; accent-color:#2563eb; }
      .menu-editor-label { color:var(--gca-text); font-size:10px; }
      .menu-editor-note { margin:2px 0 0; color:var(--gca-muted); font-size:9px; line-height:1.4; }
      .team-records-details { margin-top:6px; border:1px solid var(--gca-border); border-radius:8px; padding:6px 8px; }
      .team-records-details > summary { cursor:pointer; user-select:none; }
      .team-record-list { display:grid; gap:6px; padding-top:8px; }
      .team-record-row { padding:6px 8px; border-radius:6px; background:var(--gca-surface); }
      .team-record-title { margin:0 0 3px; font-weight:600; }
      .launcher { flex-wrap:wrap; height:auto; min-height:30px; overflow:visible; }
      .launcher .panel-nav { flex-wrap:wrap; }
      .launcher .more-tools-button { flex:0 1 auto; max-width:220px; white-space:normal; }
      .team-count-button::after { content:attr(data-team-count); margin-left:3px; color:#64748b; font-size:9px; font-weight:500; }
      .team-count-button[data-local-preference-enabled="false"]::before { content:"关"; margin-right:3px; color:#b45309; font-size:9px; font-weight:700; }
      .layer { display:flex; align-items:center; flex-wrap:wrap; gap:6px; padding:7px 9px; }
      .layer-title { width:100%; color:var(--gca-muted,#a4a4a4); font-size:10px; font-weight:650; letter-spacing:.02em; }
      .brand { color:var(--gca-text); font-size:11px; font-weight:700; margin-right:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:140px; flex:0 1 auto; }
      button, select, input, textarea { color:inherit; font:inherit; }
      button { appearance:none; color:var(--gca-text); border:1px solid var(--gca-border); background:var(--gca-control); border-radius:8px; padding:6px 9px; font-size:11px; line-height:1.2; cursor:pointer; }
      button:hover { background:var(--gca-hover); }
      button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible { outline:2px solid var(--gca-focus,#6b9cff); outline-offset:2px; }
      button:disabled { opacity:.55; cursor:wait; }
      .primary { color:var(--gca-primary-text); background:var(--gca-primary-bg); border-color:var(--gca-primary-border); }
      .danger { border-color:rgba(230,90,90,.45); }
      .launcher-button { margin-left:auto; min-width:56px; padding:5px 8px; flex:0 0 auto; }
      .launcher .appearance-button { position:static; z-index:auto; flex:0 0 auto; margin-left:0; min-height:26px; height:26px; padding:4px 7px; background:var(--gca-surface); box-shadow:none; }
      .appearance-drag-handle { display:inline-flex; align-items:center; justify-content:center; flex:0 0 auto; width:18px; min-width:18px; height:20px; min-height:20px; padding:0; border:1px solid var(--gca-border); border-radius:5px; background:var(--gca-control); color:var(--gca-muted); font-size:13px; line-height:1; cursor:grab; touch-action:none; }
      .appearance-drag-handle:active { cursor:grabbing; }
      .shell.appearance-drag-enabled .appearance-drag-handle { display:inline-flex; }
      .metrics-status-bar .appearance-drag-handle { pointer-events:auto; margin-right:3px; }
      .inline-status { color:var(--gca-muted); font-size:10px; }
      .appearance-checkbox { width:14px; height:14px; accent-color:#2563eb; }
      .appearance-check-row { justify-content:flex-start; }
      .appearance-visibility-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:4px 10px; margin:4px 0 8px; }
      .appearance-metric-toggle { display:flex; align-items:center; gap:6px; min-width:0; padding:3px 4px; border:1px solid var(--gca-border); border-radius:6px; background:var(--gca-surface-soft); }
      .appearance-metric-toggle .form-label { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .control-select { color:var(--gca-text); padding:5px 7px; border:1px solid var(--gca-border); border-radius:8px; background:var(--gca-surface-soft); font-size:11px; }
      .metrics { display:grid; width:100%; grid-template-columns:repeat(6,minmax(85px,1fr)); gap:6px; }
      .metrics-status-bar { position:fixed; z-index:2147482999; pointer-events:none; display:flex; align-items:center; height:26px; min-height:26px; overflow-x:auto; max-width:calc(100vw - 24px); padding:2px 5px; border:1px solid var(--gca-border); border-radius:8px; background:var(--gca-surface); box-shadow:0 2px 8px rgba(15,23,42,.08); color:var(--gca-muted); white-space:nowrap; scrollbar-width:none; }
      .metrics-status-bar::-webkit-scrollbar { display:none; }
      .metrics-status-bar .layer-title { display:none; }
      .metrics-status-bar .metrics { display:flex; width:auto; align-items:center; gap:0; }
      .metrics-status-bar .metric { display:inline-flex; align-items:center; gap:3px; min-width:auto; height:20px; padding:0 6px; border:0; border-right:1px solid var(--gca-border); border-radius:0; background:transparent; pointer-events:auto; cursor:help; }
      .metrics-status-bar .metric:last-child { border-right:0; }
      .metrics-status-bar .metric-label { display:inline; margin:0; color:var(--gca-muted); font-size:9px; font-weight:500; line-height:1.1; }
      .metrics-status-bar .metric-label::before { color:#9ca3af; margin-right:2px; font-size:10px; }
      .metrics-status-bar .metric-rounds .metric-label::before { content:"◷"; }
      .metrics-status-bar .metric-steps .metric-label::before { content:"◌"; }
      .metrics-status-bar .metric-tokensPerSecond .metric-label::before { content:"ϟ"; }
      .metrics-status-bar .metric-tokenUsage .metric-label::before { content:"◈"; }
      .metrics-status-bar .metric-cacheHitRate .metric-label::before { content:"◔"; }
      .metrics-status-bar .metric-contextUsage .metric-label::before { content:"⌁"; }
      .metrics-status-bar .metric-value { display:inline; color:var(--gca-text); font-size:9px; font-weight:600; line-height:1.1; }
      .metrics-status-bar .metric-source { display:none; }
      .metric { min-width:0; padding:6px 7px; border:1px solid var(--gca-border); border-radius:8px; background:var(--gca-surface-soft); }
      .metric-label { display:block; color:var(--gca-muted); font-size:9px; margin-bottom:2px; }
      .metric-value { display:block; color:var(--gca-text); font-size:11px; font-weight:650; overflow-wrap:anywhere; }
      .metric-source { display:block; color:var(--gca-muted); font-size:9px; margin-top:2px; }
      .prompt-actions { margin-top:3px; border-top:1px solid #cbd5e1; padding:0 0 6px; }
      .prompt-actions summary { padding:8px 2px 4px; color:var(--gca-muted); font-size:10px; cursor:pointer; }
      .prompt-row { display:flex; flex-wrap:wrap; gap:5px; padding-top:6px; }
      .panel { position:fixed; z-index:2147483000; pointer-events:auto; margin:0; padding:10px; color:var(--gca-text); border:1px solid var(--gca-border); border-radius:12px; background:var(--gca-surface); box-shadow:0 12px 34px rgba(15,23,42,.28); max-height:min(62vh,560px); overflow:auto; }
      .panel[hidden] { display:none; }
      .panel-heading { display:flex; align-items:center; justify-content:space-between; gap:8px; position:sticky; top:-10px; z-index:1; padding:4px 0 8px; color:var(--gca-text); background:var(--gca-surface); }
       .panel-heading h2 { margin:0; font-size:13px; cursor:move; user-select:none; touch-action:none; }
      .panel-nav { padding:4px 0 8px; border-bottom:1px solid #cbd5e1; }
      .panel-nav button { padding:6px 8px; }
      .panel-group { margin:6px 0 0; border-top:1px solid #cbd5e1; }
      .panel-group > summary { padding:8px 2px 4px; color:var(--gca-muted); font-size:10px; cursor:pointer; }
      .panel-group .layer { padding:5px 0 8px; }
      .task-history-list { display:flex; flex-direction:column; gap:7px; }
      .task-history-item { min-width:0; padding:8px; border:1px solid var(--gca-border); border-radius:8px; background:var(--gca-surface-soft); }
      .task-history-title { margin:0 0 4px; font-size:11px; font-weight:650; overflow-wrap:anywhere; }
      .task-history-meta { margin:2px 0; color:var(--gca-muted); font-size:10px; overflow-wrap:anywhere; }
      .task-history-report { margin-top:5px; }
      .task-history-report > summary { color:var(--gca-muted); font-size:10px; cursor:pointer; }
      .task-review-warning { margin:4px 0; padding:7px 8px; color:#7f1d1d; border:1px solid #fca5a5; border-radius:7px; background:#fef2f2; font-size:10px; line-height:1.45; }
      .task-review-list { margin:0 0 4px; padding-left:20px; color:#7f1d1d; font-size:10px; line-height:1.45; }
      .task-review-label .form-label { min-width:0; }
      .task-review-checkbox { flex:none; }
      .panel-body { font-size:11px; }
      .panel-section { display:flex; flex-direction:column; gap:6px; padding:7px 0 10px; border-top:1px solid #cbd5e1; }
      .section-title { margin:2px 0 3px; font-size:11px; font-weight:700; }
      .data-row { display:grid; grid-template-columns:minmax(115px,.7fr) minmax(90px,1.2fr) minmax(70px,.6fr); align-items:start; gap:8px; }
      .data-label, .data-source { color:var(--gca-muted); }
      .data-value { overflow-wrap:anywhere; }
      .data-source { color:var(--gca-muted); font-size:9px; text-align:right; }
      .notice { margin:3px 0; color:var(--gca-muted); line-height:1.45; }
      .muted { margin:2px 0; color:var(--gca-muted); }
      .form-row, .form-check { display:flex; align-items:center; gap:8px; }
      .form-label { min-width:90px; color:var(--gca-muted); font-size:10px; }
      input[type="checkbox"] { width:14px; height:14px; accent-color:#6b9cff; }
      .role-list { display:flex; flex-direction:column; gap:5px; }
      .role-card { min-width:0; border:1px solid var(--gca-border); border-radius:8px; background:var(--gca-surface-soft); }
      .role-summary { display:flex; align-items:center; justify-content:space-between; gap:8px; min-height:30px; padding:4px 8px; color:var(--gca-muted); font-size:10px; cursor:pointer; }
      .role-summary .form-label { min-width:0; font-weight:650; }
      .role-enabled-checkbox { width:14px; height:14px; accent-color:#2563eb; }
      .role-details-body { display:grid; grid-template-columns:minmax(130px,1.5fr) minmax(110px,1.2fr) minmax(60px,.5fr) minmax(80px,.7fr) minmax(75px,.7fr); gap:5px; align-items:center; padding:5px 7px 7px; border-top:1px solid var(--gca-border); }
      .session-input, .objective-input, .retry-input { width:100%; min-width:0; color:var(--gca-text); border:1px solid var(--gca-border); border-radius:7px; padding:6px 7px; background:var(--gca-surface); font-size:10px; }
      .objective-input, .retry-input { min-height:58px; resize:vertical; }
      .role-status { overflow-wrap:anywhere; }
      .button-row { display:flex; flex-wrap:wrap; gap:5px; }
      .record-list { margin:2px 0; padding-left:20px; }
      .record-item { margin:4px 0; overflow-wrap:anywhere; }
      .report { max-height:240px; overflow:auto; color:var(--gca-text); white-space:pre-wrap; overflow-wrap:anywhere; padding:8px; border:1px solid var(--gca-border); border-radius:8px; background:var(--gca-surface-soft); font:10px/1.4 ui-monospace,Consolas,monospace; }
      .copy-buffer { position:fixed; left:-10000px; top:-10000px; }
      @media (max-width:760px) { .metrics { grid-template-columns:repeat(3,minmax(80px,1fr)); } }
      @media (max-width:470px) { .metrics { grid-template-columns:repeat(2,minmax(80px,1fr)); } .role-details-body { grid-template-columns:1fr 1fr; } .data-row { grid-template-columns:minmax(85px,.6fr) minmax(90px,1fr); } .data-source { grid-column:2; text-align:left; } }
    `;
    shadowRoot.appendChild(style);
  };

  const makeButton = (label, title, className = "button") => {
    const button = createElement("button", className, label);
    button.type = "button";
    button.title = title || label;
    return button;
  };

  const ensureUi = (host) => {
    if (host.__gcaUi) {
      host.__gcaUi.stateRef.current = stateRef.current;
      return host.__gcaUi;
    }
    const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
    addStyle(shadow);
    const shell = createElement("div", "shell");
    const launcher = createElement("div", "launcher");
    const topLayer = createElement("div", "layer primary-layer panel-nav");
    const operatingLayer = createElement("div", "layer operating-layer");
    const metricsLayer = createElement("div", "layer metrics-layer");
    const metricsBar = createElement("div", "metrics-status-bar");
    const promptActions = createElement("details", "prompt-actions");
    const controlsDetails = createElement("details", "panel-group controls-details");
    controlsDetails.hidden = true;
    const panel = createElement("section", "panel");
    panel.hidden = true;

    const brand = createElement("span", "brand", actionsConfig.toolbarTitle || "GPT 客户端助手");
    const launchButton = makeButton("功能 ▾", "打开功能面板", "button primary launcher-button");
    const launcherDragHandle = makeButton("⠿", "拖动菜单位置", "appearance-drag-handle launcher-drag-handle");
    launcherDragHandle.setAttribute("aria-label", "拖动菜单位置");
    launchButton.setAttribute("aria-expanded", "false");
    launcher.append(brand, launcherDragHandle, launchButton);

    const configuredActions = Array.isArray(actionsConfig.actions) ? actionsConfig.actions : [];
    const promptActionFor = (panelName, label) => configuredActions.find((action) =>
      action && (action.id === panelName || action.label === label)
    );
    const insertConfiguredPrompt = (action, sourceButton) => {
      if (!action?.prompt) return false;
      const currentEditor = findComposer();
      if (!currentEditor) {
        setPanelNotice(ui, "没有找到可用输入框，提示词未插入。");
        ui.activePanel = "status";
        ui.lastPanelSignature = null;
        renderPanel(ui, { force: true });
        return false;
      }
      if (!insertPrompt(currentEditor, action.prompt)) return false;
      sourceButton?.setAttribute?.("aria-label", `${action.label || action.id}：已插入输入框，需手动审核发送`);
      window.setTimeout?.(() => sourceButton?.setAttribute?.("aria-label", action.title || action.label || "右键输入提示词"), 1800);
      setPanelNotice(ui, `已将“${action.label || action.id || "提示词"}”输入当前 Composer，请审核后手动发送。`);
      return true;
    };
    const bindPromptContext = (button, panelName, label) => {
      const action = promptActionFor(panelName, label);
      button.addEventListener("contextmenu", (event) => {
        event.preventDefault?.();
        insertConfiguredPrompt(action, button);
      });
      button.title = `${button.title || label}。右键输入提示词`;
      return button;
    };
    const panelButton = (label, title, panelName) => {
      const button = makeButton(label, title);
      button.addEventListener("click", () => {
        // Selecting the current view refreshes it; it never collapses the content body.
        ui.activePanel = panelName;
        ui.panelOpen = true;
        setPanelNotice(ui, "状态按来源区分。不可读取的字段不会用示例值填充。");
        ui.lastPanelSignature = null;
        renderPanel(ui, { force: true });
      });
      return bindPromptContext(button, panelName, label);
    };

    const selectSessionButton = makeButton("选择会话并巡检", "选择一个已打开会话并进入巡检设置", "button");
    selectSessionButton.addEventListener("click", () => {
      ui.activePanel = "status";
      ui.panelOpen = true;
      ui.lastPanelSignature = null;
      setPanelNotice(ui, "请选择当前已打开的会话并填写任务目标，再启动巡检。");
      renderPanel(ui, { force: true });
    });
    bindPromptContext(selectSessionButton, "monitor", "巡检");
    const monitorButton = makeButton("巡检", "启动或暂停本地 5 分钟巡检调度", "button primary");
    monitorButton.addEventListener("click", () => {
      const status = state.task?.status;
      if (["idle", "completed", "expired"].includes(status)) {
        ui.activePanel = "status";
        ui.panelOpen = true;
        ui.lastPanelSignature = null;
        setPanelNotice(ui, status === "idle"
          ? "选择一个已打开会话并填写任务目标，再开始巡检。"
          : "当前任务已结束。选择一个已打开会话并填写新目标，可开始下一项任务。");
        renderPanel(ui, { force: true });
        return;
      }
      const isRunning = state.task?.status === "running" || state.task?.status === "active";
      enqueue(isRunning ? "monitor.pause" : "monitor.start");
      setPanelNotice(ui, isRunning ? "暂停请求已提交，等待运行时状态。" : "启动请求已提交，等待运行时确认。");
      ui.activePanel = "status";
      ui.panelOpen = true;
      ui.lastPanelSignature = null;
      renderPanel(ui, { force: true });
    });
    bindPromptContext(monitorButton, "monitor", "巡检");
    const handoffButton = makeButton("交接", "生成本地交接报告并查看新会话/交付状态");
    handoffButton.addEventListener("click", () => {
      enqueue("handoff.generate");
      setPanelNotice(ui, "交接报告生成请求已提交。报告就绪、新会话创建和交付成功会分别显示。");
      ui.activePanel = "handoff";
      ui.panelOpen = true;
      ui.lastPanelSignature = null;
      renderPanel(ui, { force: true });
    });
    bindPromptContext(handoffButton, "handoff", "交接");
    const primaryTeamButton = panelButton("团队", "查看五个角色绑定和配置记录", "team");
    primaryTeamButton.className += " team-count-button";
    const overviewButton = panelButton("工作台", "查看当前运行状态、任务阶段与异常", "status");
    const tasksButton = panelButton("任务", "查看任务进度、交接报告和历史", "handoff");
    const settingsButton = panelButton("设置", "统一外观、模型、记忆与本地执行偏好", "appearance");
    settingsButton.className += " appearance-button";

    const statusDetailsButton = panelButton("状态", "查看任务状态、阶段、失败原因和重试", "status");
    const modelButton = panelButton("模型/权限", "查看宿主实际可读取的模型和权限", "model");
    const memoryButton = panelButton("记忆", "查看本地任务记录和宿主上下文状态", "memory");
    const puaButton = makeButton("PUA", "打开 PUA 本地执行偏好与模块设置");
    puaButton.addEventListener("click", () => {
      ui.activePanel = "parameters";
      ui.panelOpen = true;
      ui.lastPanelSignature = null;
      setPanelNotice(ui, "PUA 开关和模块仅影响本地提示词注入，不改变宿主权限。");
      renderPanel(ui, { force: true });
    });
    // Optional feature-navigation keys; visibility never changes execution gates or saved data.
    const featureMenuButtons = { monitor: overviewButton, team: primaryTeamButton, handoff: tasksButton, memory: memoryButton, pua: puaButton };
    const initialVisibleFeatures = normalizeAppearance(readAppearance()).visibleFeatures;
    const menuVisibilityToggles = {};
    const menuEditor = createElement("details", "menu-editor");
    menuEditor.appendChild(createElement("summary", "", "编辑菜单"));
    const menuEditorBody = createElement("div", "menu-editor-body");
    menuEditorBody.appendChild(createElement("span", "menu-editor-title", "菜单栏显示"));
    for (const definition of featureRegistry) {
      const row = createElement("label", "menu-editor-row");
      const checkbox = createElement("input", "menu-feature-checkbox");
      checkbox.type = "checkbox";
      checkbox.checked = initialVisibleFeatures[definition.id] !== false;
      checkbox.setAttribute("data-menu-feature", definition.id);
      checkbox.setAttribute("aria-label", "在菜单栏显示" + definition.label);
      row.append(checkbox, createElement("span", "menu-editor-label", definition.label));
      menuEditorBody.appendChild(row);
      menuVisibilityToggles[definition.id] = checkbox;
      checkbox.addEventListener("change", () => {
        const next = normalizeAppearance({ ...ui.appearance, visibleFeatures: { ...ui.appearance.visibleFeatures, [definition.id]: checkbox.checked } });
        ui.appearance = next;
        saveAppearance(next);
        renderFeatureMenu();
        setPanelNotice(ui, checkbox.checked ? "已在菜单栏显示“" + definition.label + "”。" : "已从菜单栏隐藏“" + definition.label + "”；功能配置和历史记录保留。");
      });
    }
    menuEditorBody.appendChild(createElement("p", "menu-editor-note", "这里只控制菜单栏入口显示；功能执行开关仍在功能偏好中独立管理。"));
    menuEditor.appendChild(menuEditorBody);
    const complexityLabel = createElement("label", "form-row");
    complexityLabel.appendChild(createElement("span", "form-label", "复杂度"));
    const complexity = createElement("select", "control-select");
    complexity.setAttribute("aria-label", "本地任务复杂度");
    [
      ["T1", "T1 · 简单"],
      ["T2", "T2 · 中等"],
      ["T3", "T3 · 复杂"]
    ].forEach(([value, label]) => {
      const option = createElement("option", "", label);
      option.value = value;
      complexity.appendChild(option);
    });
    complexity.addEventListener("change", () => {
      enqueue("controls.set-complexity", { complexity: complexity.value });
      setPanelNotice(ui, "本地复杂度偏好已提交，不会替宿主修改模型参数。");
    });
    complexityLabel.appendChild(complexity);
    complexityLabel.appendChild(createElement("span", "inline-status", "本地偏好"));
    const puaModuleLabel = createElement("label", "form-row");
    puaModuleLabel.appendChild(createElement("span", "form-label", "PUA 模块"));
    const puaModuleSelect = createElement("select", "control-select");
    puaModuleSelect.setAttribute("aria-label", "本地 PUA 执行模块");
    [
      ["core", "核心执行"], ["debugging", "深度调试"], ["evidence", "证据闭环"],
      ["again", "换方法重试"], ["done-check", "完成核验"],
      ["p7", "P7 执行"], ["p9", "P9 协调"], ["p10", "P10 架构"], ["bounded-loop", "有界迭代"]
    ].forEach(([value, label]) => {
      const option = createElement("option", "", label);
      option.value = value;
      puaModuleSelect.appendChild(option);
    });
    puaModuleSelect.value = unwrap(state.controls?.puaModule, "core");
    puaModuleSelect.addEventListener("change", () => {
      enqueue("controls.set-pua-module", { module: puaModuleSelect.value });
      setPanelNotice(ui, "PUA 模块切换请求已提交；仅在本地 PUA 开启时注入模块规则。");
    });
    puaModuleLabel.appendChild(puaModuleSelect);
    const puaEnabledLabel = createElement("label", "feature-toggle-row");
    const puaEnabledCheckbox = createElement("input", "feature-toggle-checkbox");
    puaEnabledCheckbox.type = "checkbox";
    puaEnabledCheckbox.checked = unwrap(state.controls?.puaEnabled, false) === true;
    puaEnabledCheckbox.setAttribute("aria-label", "启用本地 PUA 执行");
    puaEnabledCheckbox.addEventListener("change", () => {
      enqueue("controls.set-pua", { enabled: puaEnabledCheckbox.checked });
      setPanelNotice(ui, puaEnabledCheckbox.checked ? "正在启用本地 PUA 执行；仅影响本地提示词策略。" : "正在关闭本地 PUA 执行。");
    });
    puaEnabledLabel.append(puaEnabledCheckbox, createElement("span", "form-label", "本地 PUA 执行"));
    const parametersButton = panelButton("参数", "查看宿主可读参数", "parameters");
    const featureToggleRows = createElement("div", "feature-toggle-grid");
    const featuresEnabledLabel = createElement("label", "feature-toggle-row feature-toggle-global");
    const featuresEnabledCheckbox = createElement("input", "feature-toggle-checkbox");
    featuresEnabledCheckbox.type = "checkbox";
    featuresEnabledCheckbox.checked = unwrap(state.controls?.featuresEnabled, true) !== false;
    featuresEnabledCheckbox.setAttribute("aria-label", "启用全部功能");
    featuresEnabledCheckbox.addEventListener("change", () => {
      enqueue("controls.set-features-enabled", { enabled: featuresEnabledCheckbox.checked });
      setPanelNotice(ui, featuresEnabledCheckbox.checked ? "正在重新启用本地功能；已暂停的任务不会自动恢复。" : "正在关闭全部本地功能；运行中的巡检会安全暂停。");
    });
    featuresEnabledLabel.append(featuresEnabledCheckbox, createElement("span", "form-label", "功能总开关"));
    const featureToggles = {};
    for (const definition of featureRegistry) {
      const { id: feature, label } = definition;
      const row = createElement("label", "feature-toggle-row");
      row.setAttribute("data-feature-id", feature);
      row.setAttribute("data-feature-category", definition.category);
      row.title = `${definition.purpose} ${definition.effect}`;
      const checkbox = createElement("input", "feature-toggle-checkbox");
      checkbox.type = "checkbox";
      checkbox.checked = unwrap(state.controls?.features?.[feature], true) !== false;
      checkbox.setAttribute("aria-label", `启用${label}`);
      checkbox.addEventListener("change", () => {
        enqueue("controls.set-feature", { feature, enabled: checkbox.checked });
        setPanelNotice(ui, `${label}功能开关已提交；${definition.effect}`);
      });
      const copy = createElement("span", "feature-toggle-copy");
      copy.append(createElement("span", "feature-toggle-category", definition.category));
      copy.append(createElement("span", "form-label", label));
      copy.append(createElement("span", "feature-toggle-description", definition.effect));
      row.append(checkbox, copy);
      featureToggleRows.appendChild(row);
      featureToggles[feature] = checkbox;
    }
    const toolsActions = createElement("div", "tools-action-row");
    toolsActions.append(selectSessionButton, monitorButton, handoffButton, statusDetailsButton, modelButton);
    const preferences = createElement("details", "tools-preferences");
    preferences.appendChild(createElement("summary", "", "功能开关与本地偏好"));
    const preferencesBody = createElement("div", "tools-preferences-body");
    preferencesBody.append(featuresEnabledLabel, featureToggleRows, puaEnabledLabel, complexityLabel, puaModuleLabel, parametersButton);
    preferencesBody.appendChild(createElement("p", "menu-editor-note", "记忆与 PUA 面板入口由菜单栏“编辑菜单”管理；执行门禁与菜单显示互不替代。"));
    preferences.appendChild(preferencesBody);
    operatingLayer.appendChild(createElement("span", "layer-title", "常用工具"));
    operatingLayer.append(toolsActions, preferences);
    launcher.appendChild(operatingLayer);

    metricsLayer.appendChild(createElement("span", "layer-title", "实时运行指标"));
    const metricGrid = createElement("div", "metrics");
    const metricRefs = {};
    [
      ["rounds", "轮次"],
      ["steps", "步骤"],
      ["tokensPerSecond", "生成速度", " tok/s"],
      ["tokenUsage", "账号累计 Token", " tok"],
      ["cacheHitRate", "缓存命中率", ""],
      ["contextUsage", "上下文占用", ""]
    ].forEach(([key, label, suffix = ""]) => {
      const box = createElement("div", `metric metric-${key}`);
      const labelElement = createElement("span", "metric-label", label);
      const valueElement = createElement("span", "metric-value", "不可读取");
      const sourceElement = createElement("span", "metric-source", "来源：不可读取");
      box.append(labelElement, valueElement, sourceElement);
      metricGrid.appendChild(box);
      metricRefs[key] = { box, valueElement, sourceElement, suffix };
    });
    metricsLayer.appendChild(metricGrid);
    const metricsDragHandle = makeButton("⠿", "拖动状态栏位置", "appearance-drag-handle metrics-drag-handle");
    metricsDragHandle.setAttribute("aria-label", "拖动状态栏位置");
    metricsBar.append(metricsDragHandle, metricsLayer);

    const promptSummary = createElement("summary", "", "Composer 提示词（插入后由你审核并手动发送）");
    const promptRow = createElement("div", "prompt-row");
    for (const action of Array.isArray(actionsConfig.actions) ? actionsConfig.actions : []) {
      const promptButton = makeButton(action.label || action.id || "提示词", action.title || "插入提示词");
      promptButton.addEventListener("click", () => {
        insertConfiguredPrompt(action, promptButton);
      });
      promptRow.appendChild(promptButton);
    }
    promptActions.append(promptSummary, promptRow);
    // Legacy prompt buttons remain in the DOM for keyboard automation and
    // backwards compatibility. The visible first-level menu is the new entry.
    promptActions.hidden = true;

    launchButton.addEventListener("click", () => {
      ui.panelOpen = !ui.panelOpen;
      ui.notice = "选择功能查看详情。指标、本地控制和提示词模板可按需展开。";
      renderPanel(ui, { force: ui.panelOpen });
    });

    const panelHeading = createElement("div", "panel-heading");
    const title = createElement("h2", "", "运行信息");
    const close = makeButton("关闭", "关闭信息面板");
    close.addEventListener("click", () => {
      ui.panelOpen = false;
      renderPanel(ui);
    });
    const refreshButton = makeButton("刷新", "刷新当前面板数据", "button panel-refresh-button");
    refreshButton.addEventListener("click", () => renderPanel(ui, { force: true }));
    panelHeading.append(title, close, refreshButton);
    const panelBody = createElement("div", "panel-body");
    const moreToolsButton = makeButton("更多工具", "打开扩展工具与诊断导出", "button more-tools-button");
    moreToolsButton.addEventListener("click", () => {
      ui.activePanel = "tools";
      ui.panelOpen = true;
      ui.lastPanelSignature = null;
      setPanelNotice(ui, "常用功能入口已集中到此面板。设置会保存在本机，宿主状态仍以实际回执为准。");
      renderPanel(ui, { force: true });
    });
    launcher.append(brand, launcherDragHandle, topLayer, menuEditor, moreToolsButton, launchButton);
    panel.append(panelHeading, promptActions, panelBody);
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "GPT 客户端助手功能面板");
    shell.append(launcher, panel);
    shell.append(metricsBar);
    shadow.appendChild(shell);

    const ui = {
      host,
      stateRef,
      shadow,
      shell,
      launcher,
      launchButton,
      topLayer,
      operatingLayer,
      metricsLayer,
      metricsBar,
      launcherDragHandle,
      metricsDragHandle,
      promptActions,
      panel,
      panelTitle: title,
      panelBody,
      refreshButton,
      panelAutoPosition: null,
      panelDirty: false,
      liveStatusRows: Object.create(null),
      metricsDetails: metricsBar,
      moreToolsButton,
      menuEditor,
      menuVisibilityToggles,
      featureMenuButtons,
      featuresEnabledCheckbox,
      featureToggles,
      featureToggleRows,
      puaModuleSelect,
      handoffButton,
      memoryButton,
      selectSessionButton,
      monitorButton,
      primaryTeamButton,
      puaButton,
      complexity,
      metricRefs,
      appearance: readAppearance(),
      panelPositions: readPanelPositions(),
      panelSections: readPanelSections(),
      preferencesDetails: preferences,
      puaEnabledCheckbox,
      settingsButton,
      activePanel: null,
      panelOpen: false,
      newTaskDraft: "",
      reviewUnresolvedOperationsAcknowledged: false,
      reviewEvidenceDraft: "",
      reviewOperationsKey: "",
      pendingTaskStart: null,
      notice: "状态按来源区分。不可读取的字段不会用示例值填充。",
      teamDraft: Object.create(null),
      teamDispatchMode: "separate-sessions",
      teamObjectiveDraft: "",
      teamOutputDirectoryDraft: "",
      teamMaterialsDraft: "",
      objectiveDraft: undefined,
      validReportDraft: null,
      retryEvidenceDraft: "",
      progressDraft: null
    };
    const renderFeatureMenu = () => {
      topLayer.replaceChildren();
      for (const definition of featureRegistry) {
        const button = featureMenuButtons[definition.id];
        const visible = ui.appearance.visibleFeatures[definition.id] !== false;
        button.setAttribute("data-menu-visible", String(visible));
        button.setAttribute("data-menu-feature", definition.id);
        if (visible) topLayer.appendChild(button);
        menuVisibilityToggles[definition.id].checked = visible;
      }
      topLayer.appendChild(settingsButton);
    };
    ui.renderFeatureMenu = renderFeatureMenu;
    bindPanelSection(ui, preferences, "tools.preferences", false);
    host.__gcaUi = ui;
    applyAppearance(ui, ui.appearance);
    renderFeatureMenu();
    panelHeading.addEventListener("pointerdown", (event) => {
      const target = event.target;
      const interactiveTarget = target === close || target === refreshButton
        || target?.closest?.("button, input, select, textarea, a, [role='button'], [contenteditable='true']");
      if (interactiveTarget) return;
      if ((event.button !== undefined && event.button !== 0) || (window.innerWidth || 1024) <= 520) return;
      event.preventDefault?.();
      const rect = panel.getBoundingClientRect?.() || {};
      const left = Number.parseFloat(panel.style.left);
      const top = Number.parseFloat(panel.style.top);
      ui.panelDrag = {
        panelName: ui.activePanel,
        pointerId: event.pointerId,
        startX: Number(event.clientX) || 0,
        startY: Number(event.clientY) || 0,
        left: Number.isFinite(left) ? left : (Number(rect.left) || 12),
        top: Number.isFinite(top) ? top : (Number(rect.top) || 12)
      };
    });
    panel.addEventListener("pointerdown", () => { panel.style.zIndex = "2147483001"; });
    const beginDrag = (element, prefix) => {
      element.addEventListener("pointerdown", (event) => {
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault?.();
        ui.appearanceDrag = {
          prefix,
          pointerId: event.pointerId,
          startX: Number(event.clientX) || 0,
          startY: Number(event.clientY) || 0,
          offsetX: ui.appearance[`${prefix}OffsetX`],
          offsetY: ui.appearance[`${prefix}OffsetY`]
        };
      });
    };
    beginDrag(launcherDragHandle, "launcher");
    beginDrag(metricsDragHandle, "metrics");
    window.addEventListener?.("pointermove", (event) => {
      const panelDrag = ui.panelDrag;
      if (panelDrag && (panelDrag.pointerId === undefined || event.pointerId === undefined || panelDrag.pointerId === event.pointerId)) {
        const viewportWidth = window.innerWidth || 1024;
        const viewportHeight = window.innerHeight || 768;
        const panelWidth = Number.parseFloat(ui.panel.style.width) || Math.min(520, viewportWidth - 16);
        const left = Math.max(8, Math.min(panelDrag.left + (Number(event.clientX) || 0) - panelDrag.startX, viewportWidth - panelWidth - 8));
        const top = Math.max(8, Math.min(panelDrag.top + (Number(event.clientY) || 0) - panelDrag.startY, viewportHeight - 120));
        ui.panel.style.left = `${left}px`;
        ui.panel.style.top = `${top}px`;
        ui.panel.style.bottom = "auto";
        return;
      }
      const drag = ui.appearanceDrag;
      if (!drag || (drag.pointerId !== undefined && event.pointerId !== undefined && drag.pointerId !== event.pointerId)) return;
      const next = {
        ...ui.appearance,
        [`${drag.prefix}OffsetX`]: drag.offsetX + (Number(event.clientX) || 0) - drag.startX,
        [`${drag.prefix}OffsetY`]: drag.offsetY + (Number(event.clientY) || 0) - drag.startY
      };
      applyAppearance(ui, next, { persist: false });
    });
    const finishDrag = (event) => {
      const panelDrag = ui.panelDrag;
      if (panelDrag && (panelDrag.pointerId === undefined || event.pointerId === undefined || panelDrag.pointerId === event.pointerId)) {
        const point = {
          x: Number.parseFloat(ui.panel.style.left) || 8,
          y: Number.parseFloat(ui.panel.style.top) || 8
        };
        ui.panelPositions.shared = point;
        if (panelDrag.panelName) ui.panelPositions[panelDrag.panelName] = point;
        ui.panelAutoPosition = { left: point.x, top: point.y, bottom: null, maxHeight: Number.parseFloat(ui.panel.style.maxHeight) || 480 };
        ui.panelDrag = null;
        savePanelPositions(ui.panelPositions);
      }
      const drag = ui.appearanceDrag;
      if (!drag || (drag.pointerId !== undefined && event.pointerId !== undefined && drag.pointerId !== event.pointerId)) return;
      ui.appearanceDrag = null;
      saveAppearance(ui.appearance);
    };
    window.addEventListener?.("pointerup", finishDrag);
    window.addEventListener?.("pointercancel", finishDrag);
    // Focus movement is not a request to replace the active panel.
    // Background updates and explicit view actions own panel rendering.
    const dismissOutside = (event) => {
      if (!host.isConnected || !ui.panelOpen) return;
      const path = event.composedPath?.() || [];
      if (path.includes(host) || host.contains?.(event.target)) return;
      ui.panelOpen = false;
      renderPanel(ui);
    };
    const dismissEscape = (event) => {
      if (event.key !== "Escape" || !ui.panelOpen) return;
      ui.panelOpen = false;
      renderPanel(ui);
      ui.launchButton.focus?.();
    };
    window.addEventListener?.("pointerdown", dismissOutside, true);
    window.addEventListener?.("keydown", dismissEscape, true);
    const reposition = () => {
      positionLauncher(ui);
      positionPanel(ui);
      positionMetricsBar(ui);
    };
    window.addEventListener?.("resize", reposition);
    window.addEventListener?.("scroll", reposition, true);
    window.visualViewport?.addEventListener?.("resize", reposition);
    window.visualViewport?.addEventListener?.("scroll", reposition);
    return ui;
  };

  const renderMetrics = (ui) => {
    for (const [key, reference] of Object.entries(ui.metricRefs)) {
      const item = key === "cacheHitRate" || key === "contextUsage"
        ? formatPercentage(metricData(key))
        : readDatum(metricData(key), reference.suffix);
      setText(reference.valueElement, item.value);
      const details = [
        `来源：${item.source}`,
        `范围：${item.scope || "不可读取"}`,
        `时间：${formatMetricTime(item.observedAt)}`
      ];
      if (item.detail) details.push(`说明：${item.detail}`);
      const metadataText = details.join("；");
      setText(reference.sourceElement, metadataText);
      reference.sourceElement.title = metadataText;
      reference.box.title = metadataText;
      reference.box.setAttribute?.("aria-label", `${key}：${item.value}。${metadataText}`);
      reference.box.setAttribute?.("tabindex", "0");
      reference.box.setAttribute?.("role", "note");
      if (reference.valueElement.title !== metadataText) reference.valueElement.title = metadataText;
    }
  };

  const updateDatumRow = (row, datum, suffix = "") => {
    if (!row?.children?.[1]) return;
    const value = readDatum(datum, suffix);
    setText(row.children[1], value.value);
    if (row.children[2]) {
      setText(row.children[2], value.source);
      row.children[2].title = value.source;
    }
  };

  const refreshLiveStatusRows = (ui) => {
    if (ui.renderedPanel !== "status" || !ui.panelOpen) return;
    updateDatumRow(ui.liveStatusRows?.rounds, metricData("rounds"));
    updateDatumRow(ui.liveStatusRows?.steps, metricData("steps"));
    const remainingMs = Number.isFinite(state.task?.remainingMs)
      ? state.task.remainingMs
      : state.task?.deadlineAt ? Date.parse(state.task.deadlineAt) - Date.now() : null;
    updateDatumRow(ui.liveStatusRows?.remaining, Number.isFinite(remainingMs)
      ? localTracked(formatDuration(remainingMs))
      : null);
  };

  const renderState = (ui) => {
    const pendingStart = ui.pendingTaskStart;
    if (pendingStart && state.task?.objective === pendingStart.objective
        && state.task?.taskId && state.task.taskId !== pendingStart.previousTaskId
        && state.task?.selectedSessionId === pendingStart.selectedSessionId) {
      ui.newTaskDraft = "";
      ui.pendingTaskStart = null;
    }
    const running = state.task?.status === "running" || state.task?.status === "active";
    const startable = ["idle", "completed", "expired"].includes(state.task?.status);
    setText(ui.monitorButton, running ? "暂停巡检" : "巡检");
    ui.monitorButton.title = running
      ? "暂停本地巡检调度"
      : startable ? "启动巡检前请先选择已打开会话并填写任务目标" : "启动本地 5 分钟巡检调度";
    const globalFeaturesEnabled = unwrap(state.controls?.featuresEnabled, true) !== false;
    const featureEnabled = (feature) => {
      if (!featureRegistry.some((definition) => definition.id === feature)) return true;
      const controls = state?.controls || {};
      const globalEnabled = controls.featuresEnabled?.value ?? controls.featuresEnabled;
      const setting = controls.features?.[feature];
      const enabled = setting?.value ?? setting;
      return globalEnabled !== false && enabled !== false;
    };
    ui.featuresEnabledCheckbox.checked = globalFeaturesEnabled;
    for (const [feature, checkbox] of Object.entries(ui.featureToggles)) {
      const configuredEnabled = unwrap(state.controls?.features?.[feature], true) !== false;
      const effectiveEnabled = globalFeaturesEnabled && configuredEnabled;
      checkbox.checked = configuredEnabled;
      // The master switch controls execution, not whether users may configure
      // individual feature preferences while the master switch is off.
      checkbox.disabled = false;
      checkbox.setAttribute("data-feature-enabled", String(effectiveEnabled));
      checkbox.setAttribute("aria-disabled", "false");
      const row = checkbox.parentElement;
      row?.setAttribute?.("data-feature-enabled", String(effectiveEnabled));
    }
    const syncFeatureMenuButton = (button, feature) => {
      if (!button) return;
      const enabled = featureEnabled(feature);
      button.disabled = !enabled;
      button.setAttribute("data-feature-id", feature);
      button.setAttribute("data-feature-enabled", String(enabled));
      button.setAttribute("aria-disabled", String(!enabled));
      const baseTitle = button.getAttribute("data-feature-base-title")
        || String(button.title || button.textContent || "").replace(/（功能已关闭）$/, "");
      button.setAttribute("data-feature-base-title", baseTitle);
      button.title = enabled ? baseTitle : `${baseTitle}（功能已关闭）`;
    };
    syncFeatureMenuButton(ui.selectSessionButton, "monitor");
    syncFeatureMenuButton(ui.monitorButton, "monitor");
    syncFeatureMenuButton(ui.primaryTeamButton, "team");
    syncFeatureMenuButton(ui.handoffButton, "handoff");
    syncFeatureMenuButton(ui.memoryButton, "memory");
    syncFeatureMenuButton(ui.puaButton, "pua");
    ui.complexity.disabled = !featureEnabled("pua");
    ui.puaModuleSelect.disabled = !featureEnabled("pua");
    ui.puaEnabledCheckbox.checked = unwrap(state.controls?.puaEnabled, false) === true;
    ui.puaEnabledCheckbox.disabled = !featureEnabled("pua");
    const puaEnabled = unwrap(state.controls?.puaEnabled, null);
    const puaLocalEnabled = puaEnabled === true;
    ui.puaButton.setAttribute("data-local-preference-enabled", String(puaLocalEnabled));
    ui.puaButton.setAttribute("aria-label", puaLocalEnabled
      ? "PUA（本地执行已开启）"
      : "PUA（本地执行已关闭；点击进入设置可重新启用）");
    setText(ui.puaButton, !featureEnabled("pua") ? "PUA：功能关闭" : typeof puaEnabled === "boolean"
      ? "PUA：本地" + (puaEnabled ? "开启" : "关闭")
      : "PUA：未设置");
    ui.puaButton.title = "打开 PUA 本地执行偏好与模块设置；功能开关关闭时不会注入。";
    ui.puaButton.setAttribute("data-feature-base-title", ui.puaButton.title);
    syncFeatureMenuButton(ui.puaButton, "pua");
    const complexityValue = String(unwrap(state.controls?.complexity, "T3"));
    ui.complexity.value = ["T1", "T2", "T3"].includes(complexityValue) ? complexityValue : "T3";
    const puaModuleValue = String(unwrap(state.controls?.puaModule, "core"));
    if ([...(ui.puaModuleSelect.options || [])].some((option) => option.value === puaModuleValue)) ui.puaModuleSelect.value = puaModuleValue;
    const teamButtonText = `团队 ${activeRoleCount()}/5角色`;
    const hostTeamCount = readDatum(state.team?.agentCount);
    const hasHostTeamCount = hostTeamCount.value !== "不可读取" && hostTeamCount.value !== "未知";
    setText(ui.primaryTeamButton, "团队");
    ui.primaryTeamButton.setAttribute("data-team-count", hasHostTeamCount ? hostTeamCount.value : `${activeRoleCount()}/5角色`);
    ui.primaryTeamButton.title = hasHostTeamCount
      ? `子代理数，来源：${hostTeamCount.source}`
      : `${teamButtonText}（未读取子代理数）`;
    const teamPreferenceEnabled = unwrap(state.team?.enabled, false) === true;
    ui.primaryTeamButton.setAttribute("data-local-preference-enabled", String(teamPreferenceEnabled));
    ui.primaryTeamButton.setAttribute("aria-label", teamPreferenceEnabled
      ? "团队协作（本地已开启）"
      : "团队协作（本地已关闭；点击进入设置可重新启用）");
    // Keep the team view reachable so users can re-enable its local preference;
    // expose the preference state on the menu key and gate execution separately.
    const teamPreferenceHint = teamPreferenceEnabled ? "团队协作本地偏好已开启" : "团队协作本地偏好已关闭";
    ui.primaryTeamButton.setAttribute("data-feature-base-title", `${ui.primaryTeamButton.title}；${teamPreferenceHint}`);
    syncFeatureMenuButton(ui.primaryTeamButton, "team");
    renderMetrics(ui);
    refreshLiveStatusRows(ui);
    renderPanel(ui);
  };

  const ensureToolbar = () => {
    const editor = findComposer();
    // Composer discovery is an anchor enhancement, not a prerequisite for
    // exposing local controls. The launcher falls back to the viewport and
    // automatically re-anchors on the next observer/heartbeat pass.
    const mount = editor ? findMount(editor) : null;
    const overlayRoot = document.body || document.documentElement;
    let host = document.getElementById(ROOT_ID);
    if (host && host.parentElement !== overlayRoot) host.remove();
    if (!host) {
      host = document.createElement("div");
      host.id = ROOT_ID;
      host.setAttribute(MARKER, "1");
      host.setAttribute("aria-label", "GPT 客户端助手功能入口");
      host.style.cssText = "position:fixed;inset:0;width:100%;height:100%;box-sizing:border-box;z-index:2147483000;pointer-events:none;";
    }
    host.__gcaToolbarVersion = TOOLBAR_VERSION;
    const ui = ensureUi(host);
    renderState(ui);

    if (host.parentElement !== overlayRoot) overlayRoot.appendChild(host);
    positionLauncher(ui);
    positionMetricsBar(ui);
    return { installed: true, anchor: editor ? "composer" : "viewport-fallback", mountTag: mount?.tagName || null, editorTag: editor?.tagName || null };
  };

  const initial = ensureToolbar();
  if (!window.__gcaToolbarObserver && document.documentElement) {
    const observer = new MutationObserver(() => {
      if (window.__gcaToolbarQueued) return;
      window.__gcaToolbarQueued = true;
      queueMicrotask(() => {
        window.__gcaToolbarQueued = false;
        ensureToolbar();
      });
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.__gcaToolbarObserver = observer;
  }
  if (!window.__gcaToolbarHeartbeat) {
    window.__gcaToolbarHeartbeat = window.setInterval(ensureToolbar, 1800);
  }
  return initial;
}

