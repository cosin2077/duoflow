export interface RecordedSkillStep {
  action: "click" | "input" | "select" | "check" | "upload" | "navigate";
  target?: Record<string, string>;
  instruction: string;
  parameter?: string;
  state?: boolean;
  edits?: number;
  at: number;
}

export interface SkillRecordingState {
  schemaVersion: 1;
  id: string;
  goal: string;
  conversationId: string;
  origin: string;
  pageUrl: string;
  status: "recording" | "paused" | "stopped";
  startedAt: number;
  updatedAt: number;
  stoppedAt?: number;
  interrupted?: boolean;
  incomplete: boolean;
  droppedSteps: number;
  warnings: string[];
  steps: RecordedSkillStep[];
  artifact?: SkillRecordingArtifact;
}

export interface SkillRecordingArtifact {
  fileRef: string;
  path: string;
  revision: string;
}

interface RecorderDocument {
  addEventListener(type: string, listener: (event: Event) => void, options?: unknown): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

interface RecorderWindow {
  location?: { href?: string };
}

interface RecorderStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SkillRecordingController {
  start(input: { goal: string; conversationId: string }): RecordingResult;
  pause(): RecordingResult;
  resume(): RecordingResult;
  stop(): RecordingResult;
  setArtifact(artifact: SkillRecordingArtifact): RecordingResult;
  conversationChanged(conversationId: string): boolean;
  cancel(): RecordingResult;
  state(): SkillRecordingState | null;
  dispose(): void;
}

interface RecordingResult {
  ok: boolean;
  code?: string | undefined;
  state?: SkillRecordingState | undefined;
  error?: string | undefined;
}

export const SKILL_RECORDING_STORAGE_KEY = "web-assist.skill-recording.v1";
const MAX_STEPS = 80;
const MAX_STORAGE_BYTES = 64 * 1024;

function sanitizedText(value: unknown, max = 160): string {
  return String(value ?? "")
    .replace(
      /(password|passwd|passcode|token|secret|api[ _-]?key|otp|one[- ]time(?:\s+(?:password|code))?|verification(?:\s+code)?|验证码|密码)\s*[:=：]\s*[^\s,;，；]+/giu,
      "$1=[已省略]",
    )
    .replace(
      /\b((?:password|passwd|passcode|token|secret|api[ _-]?key))\s+(?:is|was|were|are|equals?)\s+["'`]?[^\s,;，；。.!?]+/giu,
      "$1=[已省略]",
    )
    .replace(
      /\b((?:otp|one[- ]time\s+(?:password|code)|verification\s+code)\s*(?:(?:is|was|were|are|equals?|[:=])\s*)?)\d{4,10}\b/giu,
      "$1[已省略]",
    )
    .replace(
      /((?:验证码|动态码|校验码|短信码|一次性密码)\s*(?:(?:是|为|[:=：])\s*)?)\d{4,8}\b/giu,
      "$1[敏感值已省略]",
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, "[输入参数]")
    .replace(/(?:\+?86[- ]?)?1[3-9]\d{9}/gu, "[输入参数]")
    .replace(/([?&](?:token|key|password|code|secret)=)[^&#\s]+/giu, "$1[已省略]")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/gu, "[高熵值已省略]")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, max);
}

export function sanitizeSkillRecordingUrl(value: unknown): string {
  try {
    const url = new URL(String(value ?? ""));
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    url.pathname = url.pathname
      .split("/")
      .map((segment) => {
        let decoded = segment;
        try {
          decoded = decodeURIComponent(segment);
        } catch {
          // Keep malformed path segments for the redaction checks below.
        }
        return /@|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+?86[- ]?)?1[3-9]\d{9}|^[0-9]{6,}$|^[a-f0-9]{8}-[a-f0-9-]{27,}$/iu.test(
          decoded,
        ) || /^[A-Za-z0-9_-]{32,}$/u.test(decoded)
          ? ":id"
          : segment;
      })
      .join("/");
    return url.href.slice(0, 500);
  } catch {
    return "";
  }
}

function skillRecordingEditableHost(element: Element): Element | null {
  const host = element.closest("[contenteditable]");
  if (host) {
    return (host.getAttribute("contenteditable") ?? "").toLowerCase() === "false" ? null : host;
  }
  return (element as HTMLElement).isContentEditable === true ? element : null;
}

function isSensitiveTarget(target: Element): boolean {
  const field = target.matches("input,textarea,select")
    ? target
    : (skillRecordingEditableHost(target) ?? target.closest("input,textarea,select") ?? target);
  return [...new Set([target, field])].some((element) => {
    const type = (element.getAttribute("type") ?? "").toLowerCase();
    const autocomplete = (element.getAttribute("autocomplete") ?? "").toLowerCase();
    const identity = ["name", "id", "placeholder", "aria-label", "autocomplete"]
      .map((key) => element.getAttribute(key) ?? "")
      .join(" ");
    return (
      ["password", "hidden"].includes(type) ||
      /one-time-code|current-password|new-password|cc-|webauthn/u.test(autocomplete) ||
      /password|passwd|secret|token|api[_-]?key|otp|one[-_ ]?time|verification|captcha|cvv|card.?number|ssn|验证码|密码|口令|令牌/iu.test(
        identity,
      )
    );
  });
}

function describeTarget(element: Element): Record<string, string> {
  const editableHost = skillRecordingEditableHost(element);
  const editable = editableHost !== null || (element as HTMLElement).isContentEditable === true;
  const interactive = element.matches(
    'a,button,input,textarea,select,[role="button"],[role="link"]',
  );
  if (editableHost && element !== editableHost && !interactive) element = editableHost;
  const tag = element.tagName.toLowerCase();
  const control = element as HTMLInputElement;
  const role =
    element.getAttribute("role") ||
    (tag === "button" ? "button" : tag === "a" ? "link" : tag === "select" ? "combobox" : "");
  const labels = !editable && control.labels ? [...control.labels] : [];
  const enclosingLabel = !editable ? element.closest("label") : null;
  if (enclosingLabel && !labels.includes(enclosingLabel)) labels.push(enclosingLabel);
  const name = sanitizedText(
    [
      element.getAttribute("aria-label"),
      element.getAttribute("title"),
      ...labels.map((label) => label.innerText || label.textContent || ""),
      ...(!editable ? [(element as HTMLElement).innerText || element.textContent] : []),
    ]
      .filter(Boolean)
      .join(" "),
  );
  const target: Record<string, string> = { tag };
  if (role) target.role = sanitizedText(role);
  if (name) target.name = name;
  const placeholder = sanitizedText(element.getAttribute("placeholder"), 100);
  if (placeholder) target.placeholder = placeholder;
  const fieldName = sanitizedText(element.getAttribute("name"), 100);
  if (fieldName && !/\d{4,}/u.test(fieldName)) target.label = fieldName;
  const type = sanitizedText(element.getAttribute("type"), 32);
  if (type && ["file", "checkbox", "radio", "submit", "button"].includes(type.toLowerCase())) {
    target.type = type.toLowerCase();
  }
  return target;
}

function normalizedOrigin(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return "";
  }
}

export function createSkillRecordingController(options: {
  document: RecorderDocument;
  window: RecorderWindow;
  storage: RecorderStorage;
  storageKey?: string;
  getActiveConversationId?: () => string | null | undefined;
  now?: () => number;
  makeId?: () => string;
  onChange?: (state: SkillRecordingState | null) => void;
}): SkillRecordingController {
  const { document, window, storage } = options;
  const storageKey = options.storageKey ?? SKILL_RECORDING_STORAGE_KEY;
  const getActiveConversationId = options.getActiveConversationId;
  const now = options.now ?? Date.now;
  const makeId = options.makeId ?? (() => `skill_demo_${crypto.randomUUID()}`);
  const onChange = options.onChange ?? (() => undefined);
  let current: SkillRecordingState | null = null;
  let attached = false;
  let lastInputKey = "";
  let inputParameterCount = 0;
  const inputParameters = new Map<string, string>();
  const clone = () => (current === null ? null : structuredClone(current));
  const emit = () => onChange(clone());

  const persist = (): boolean => {
    if (!current) return true;
    let serialized = JSON.stringify(current);
    while (
      new TextEncoder().encode(serialized).byteLength > MAX_STORAGE_BYTES &&
      current.steps.length
    ) {
      current.steps.pop();
      current.incomplete = true;
      current.droppedSteps += 1;
      current.warnings = [
        ...new Set([...current.warnings, "录制记录达到 64 KiB 上限，部分步骤未保留"]),
      ];
      serialized = JSON.stringify(current);
    }
    if (new TextEncoder().encode(serialized).byteLength > MAX_STORAGE_BYTES) return false;
    try {
      storage.setItem(storageKey, serialized);
      emit();
      return true;
    } catch {
      return false;
    }
  };

  const load = (): SkillRecordingState | null => {
    if (current) return current;
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as SkillRecordingState;
      if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.steps)) return null;
      current = parsed;
      inputParameterCount = parsed.steps.filter((step) =>
        ["input", "select"].includes(step.action),
      ).length;
      if (current.status === "recording") {
        current.status = "paused";
        current.interrupted = true;
        current.incomplete = true;
        current.warnings = [
          ...new Set([...current.warnings, "页面重新加载后录制已暂停，请检查跨页步骤是否完整"]),
        ];
        persist();
      }
      return current;
    } catch {
      return null;
    }
  };

  const detach = () => {
    if (!attached) return;
    document.removeEventListener("click", onClick);
    document.removeEventListener("input", onInput);
    document.removeEventListener("change", onChangeEvent);
    attached = false;
  };
  const attach = () => {
    if (attached) return;
    document.addEventListener("click", onClick, true);
    document.addEventListener("input", onInput, true);
    document.addEventListener("change", onChangeEvent, true);
    attached = true;
  };

  const belongsToActiveConversation = (state = current) => {
    const activeConversationId = getActiveConversationId?.();
    return (
      !getActiveConversationId ||
      !activeConversationId ||
      String(activeConversationId) === String(state?.conversationId ?? "")
    );
  };
  const sessionMismatch = (): RecordingResult => ({
    ok: false,
    code: "recording_session_mismatch",
    error: "演示录制属于另一个会话；请切回原会话后继续管理",
  });
  const pauseForConversationChange = () => {
    if (!current || current.status !== "recording") return false;
    current.status = "paused";
    current.incomplete = true;
    current.updatedAt = now();
    current.warnings = [
      ...new Set([...current.warnings, "切换会话后录制已暂停；请检查是否遗漏步骤"]),
    ];
    detach();
    persist();
    return true;
  };
  const ensureActiveConversation = () => {
    if (belongsToActiveConversation()) return true;
    pauseForConversationChange();
    return false;
  };

  const addStep = (step: Omit<RecordedSkillStep, "at">, coalesceKey = "") => {
    if (!current || current.status !== "recording") return false;
    const previous = current.steps.at(-1);
    if (
      coalesceKey &&
      coalesceKey === lastInputKey &&
      previous?.action === step.action &&
      previous.parameter === step.parameter &&
      JSON.stringify(previous.target ?? {}) === JSON.stringify(step.target ?? {})
    ) {
      previous.edits = (previous.edits ?? 1) + 1;
      previous.at = now();
      return persist();
    }
    if (current.steps.length >= MAX_STEPS) {
      current.incomplete = true;
      current.droppedSteps += 1;
      current.warnings = [...new Set([...current.warnings, `录制达到 ${MAX_STEPS} 步上限`])];
      return persist();
    }
    current.steps.push({ ...step, at: now() });
    lastInputKey = coalesceKey;
    return persist();
  };

  const meaningfulTarget = (value: EventTarget | null): Element | null => {
    if (!(value instanceof Element)) return null;
    if (value.closest('[data-web-assist-root], [data-wa-owned="web-assist"]')) return null;
    return (
      value.closest(
        'a,button,input,textarea,select,[role="button"],[role="link"],[contenteditable]:not([contenteditable="false"])',
      ) ?? skillRecordingEditableHost(value)
    );
  };

  const parameterFor = (key: string, prefix: "input" | "choice"): string => {
    const fullKey = `${prefix}:${key}`;
    const existing = inputParameters.get(fullKey);
    if (existing) return existing;
    inputParameterCount += 1;
    const parameter = `${prefix}${inputParameterCount}`;
    inputParameters.set(fullKey, parameter);
    return parameter;
  };

  const onClick = (event: Event) => {
    if (!event.isTrusted || !current || current.status !== "recording") return;
    if (!ensureActiveConversation()) return;
    const rawTarget = event.target instanceof Element ? event.target : null;
    if (!rawTarget || isSensitiveTarget(rawTarget)) return;
    const target = meaningfulTarget(rawTarget);
    if (!target || isSensitiveTarget(target)) return;
    const described = describeTarget(target);
    const label =
      described.name || described.label || described.role || described.tag || "页面元素";
    addStep({ action: "click", target: described, instruction: `点击“${label}”` });
    const pageUrl = sanitizeSkillRecordingUrl(window.location?.href);
    if (pageUrl && pageUrl !== current.pageUrl) {
      current.pageUrl = pageUrl;
      addStep({ action: "navigate", instruction: "页面地址发生变化，请在草稿中复核导航目标" });
    }
  };

  const onInput = (event: Event) => {
    if (!event.isTrusted || !current || current.status !== "recording") return;
    if (!ensureActiveConversation()) return;
    const rawTarget = event.target instanceof Element ? event.target : null;
    if (!rawTarget || isSensitiveTarget(rawTarget)) return;
    const target = meaningfulTarget(rawTarget);
    if (!target || isSensitiveTarget(target)) return;
    const control = target as HTMLInputElement;
    const type = (control.type ?? "").toLowerCase();
    const textControl =
      /^(INPUT|TEXTAREA)$/u.test(target.tagName) &&
      !["checkbox", "radio", "file", "button", "submit"].includes(type);
    const editable =
      skillRecordingEditableHost(target) !== null ||
      (target as HTMLElement).isContentEditable === true;
    if (!textControl && !editable) return;
    const described = describeTarget(target);
    const key = JSON.stringify(described);
    const parameter = parameterFor(key, "input");
    addStep(
      {
        action: "input",
        target: described,
        parameter,
        instruction: `在“${described.name || described.label || "文本输入框"}”输入运行时参数`,
      },
      `input:${key}`,
    );
  };

  const onChangeEvent = (event: Event) => {
    if (!event.isTrusted || !current || current.status !== "recording") return;
    if (!ensureActiveConversation()) return;
    const rawTarget = event.target instanceof Element ? event.target : null;
    if (!rawTarget || isSensitiveTarget(rawTarget)) return;
    const target = meaningfulTarget(rawTarget);
    if (!target || isSensitiveTarget(target)) return;
    const control = target as HTMLInputElement;
    const type = (control.type ?? "").toLowerCase();
    const described = describeTarget(target);
    if (type === "file") {
      addStep({
        action: "upload",
        target: described,
        parameter: "attachment",
        instruction: "选择本次运行要上传的会话附件",
      });
    } else if (["checkbox", "radio"].includes(type)) {
      addStep({
        action: "check",
        target: described,
        state: control.checked,
        instruction: `${control.checked ? "选中" : "取消选中"}“${described.name || described.label || "选项"}”`,
      });
    } else if (target.tagName === "SELECT") {
      const key = JSON.stringify(described);
      const parameter = parameterFor(key, "choice");
      addStep(
        {
          action: "select",
          target: described,
          parameter,
          instruction: `在“${described.name || described.label || "下拉框"}”选择运行时参数`,
        },
        `select:${key}`,
      );
    } else {
      onInput(event);
    }
  };

  return {
    start(input) {
      const existing = load();
      const goal = sanitizedText(input.goal, 500);
      const conversationId = input.conversationId.trim();
      if (!goal || !conversationId) return { ok: false, error: "录制目标和当前会话不能为空" };
      const activeConversationId = getActiveConversationId?.();
      if (activeConversationId && String(activeConversationId) !== conversationId) {
        return sessionMismatch();
      }
      if (existing?.status === "stopped" && !existing.artifact?.fileRef) {
        return {
          ok: false,
          code: "recording_save_pending",
          error: "上一条演示尚未保存；请重试保存或取消后再开始新录制",
          state: clone(),
        };
      }
      if (existing && ["recording", "paused"].includes(existing.status)) {
        return existing.conversationId === conversationId
          ? { ok: false, code: "recording_exists", error: "当前已有进行中的录制" }
          : sessionMismatch();
      }
      const pageUrl = sanitizeSkillRecordingUrl(window.location?.href);
      const startedAt = now();
      current = {
        schemaVersion: 1,
        id: makeId(),
        goal,
        conversationId,
        origin: normalizedOrigin(pageUrl),
        pageUrl,
        status: "recording",
        startedAt,
        updatedAt: startedAt,
        incomplete: false,
        droppedSteps: 0,
        warnings: [],
        steps: [],
      };
      lastInputKey = "";
      inputParameterCount = 0;
      inputParameters.clear();
      if (!persist()) {
        current = null;
        return { ok: false, error: "无法保存录制状态" };
      }
      attach();
      const state = clone();
      return { ok: true, ...(state === null ? {} : { state }) };
    },
    pause() {
      const state = load();
      if (state && !belongsToActiveConversation(state)) return sessionMismatch();
      if (!state || state.status !== "recording")
        return { ok: false, error: "当前没有进行中的录制" };
      state.status = "paused";
      state.updatedAt = now();
      detach();
      persist();
      const next = clone();
      return { ok: true, ...(next === null ? {} : { state: next }) };
    },
    resume() {
      const state = load();
      if (state && !belongsToActiveConversation(state)) return sessionMismatch();
      if (!state || state.status !== "paused") return { ok: false, error: "当前没有可恢复的录制" };
      state.status = "recording";
      state.pageUrl = sanitizeSkillRecordingUrl(window.location?.href);
      state.updatedAt = now();
      persist();
      attach();
      const next = clone();
      return { ok: true, ...(next === null ? {} : { state: next }) };
    },
    stop() {
      const state = load();
      if (state && !belongsToActiveConversation(state)) return sessionMismatch();
      if (state?.status === "stopped") return { ok: true, state: clone() ?? undefined };
      if (!state || !["recording", "paused"].includes(state.status)) {
        return { ok: false, error: "当前没有进行中的录制" };
      }
      state.status = "stopped";
      state.stoppedAt = now();
      state.updatedAt = state.stoppedAt;
      detach();
      persist();
      const next = clone();
      return { ok: true, ...(next === null ? {} : { state: next }) };
    },
    setArtifact(artifact) {
      const state = load();
      if (state && !belongsToActiveConversation(state)) return sessionMismatch();
      if (!state || state.status !== "stopped") {
        return { ok: false, error: "只有已停止的录制可以绑定 FileSystem 文件" };
      }
      const previousArtifact = state.artifact;
      const previousUpdatedAt = state.updatedAt;
      state.artifact = {
        fileRef: artifact.fileRef,
        path: artifact.path,
        revision: artifact.revision,
      };
      state.updatedAt = now();
      if (!persist()) {
        if (previousArtifact === undefined) delete state.artifact;
        else state.artifact = previousArtifact;
        state.updatedAt = previousUpdatedAt;
        emit();
        return { ok: false, error: "保存录制文件引用失败" };
      }
      return { ok: true, state: clone() ?? undefined };
    },
    conversationChanged(conversationId) {
      if (current?.status === "recording" && current.conversationId !== conversationId) {
        return pauseForConversationChange();
      }
      return false;
    },
    cancel() {
      const state = load();
      if (state && !belongsToActiveConversation(state)) return sessionMismatch();
      try {
        storage.removeItem(storageKey);
      } catch {
        return { ok: false, error: "清理录制草稿失败" };
      }
      detach();
      current = null;
      lastInputKey = "";
      inputParameterCount = 0;
      inputParameters.clear();
      onChange(null);
      return { ok: true };
    },
    state() {
      const state = clone() ?? cloneFromLoad();
      if (state && !belongsToActiveConversation(state)) pauseForConversationChange();
      return clone();
    },
    dispose() {
      detach();
    },
  };

  function cloneFromLoad(): SkillRecordingState | null {
    load();
    return clone();
  }
}
