import type { SkillRecordingStep, SkillRecordingTarget } from "../features/skill-recording/types";
import { sanitizeSkillRecordingUrl } from "./skill-recording";

export interface CapturedStepPayload {
  step: Omit<SkillRecordingStep, "id" | "at">;
  coalesceKey?: string;
  pageUrl: string;
  element?: Element;
}

export interface SkillRecordingCaptureOptions {
  document: Document;
  window: Window;
  onCapture: (payload: CapturedStepPayload) => void;
  onStepEffect?: (effect: string) => void;
  highlightOnCapture?: boolean;
  framePath?: string;
}

export interface SkillRecordingCaptureHandle {
  start(): void;
  stop(): void;
  isActive(): boolean;
  dispose(): void;
}

const INTERACTIVE_SELECTOR = [
  "a",
  "button",
  "input",
  "textarea",
  "select",
  "summary",
  '[role="button"]',
  '[role="link"]',
  '[role="option"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="treeitem"]',
  '[role="combobox"]',
  '[contenteditable]:not([contenteditable="false"])',
].join(",");

const SENSITIVE_IDENTITY_PATTERN =
  /password|passwd|secret|token|api[_-]?key|otp|one[-_ ]?time|verification|captcha|cvv|card.?number|ssn|id.?card|身份证|验证码|密码|口令|令牌|秘钥|密钥/iu;
const SENSITIVE_AUTOCOMPLETE_PATTERN = /one-time-code|current-password|new-password|cc-|webauthn/u;
const SENSITIVE_VALUE_PATTERN =
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+?86[- ]?)?1[3-9]\d{9}|\b[A-Za-z0-9_-]{32,}\b|\b\d{15,19}\b/iu;

function sanitizedLabel(value: unknown, max = 140): string {
  return String(value ?? "")
    .replace(
      /(password|passwd|passcode|token|secret|api[ _-]?key|otp|验证码|密码)\s*[:=：]\s*[^\s,;，；]+/giu,
      "$1=[已省略]",
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, "[邮箱]")
    .replace(/(?:\+?86[- ]?)?1[3-9]\d{9}/gu, "[手机号]")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/gu, "[已省略]")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, max);
}

function editableHost(element: Element): Element | null {
  const host = element.closest("[contenteditable]");
  if (host) {
    return (host.getAttribute("contenteditable") ?? "").toLowerCase() === "false" ? null : host;
  }
  return (element as HTMLElement).isContentEditable === true ? element : null;
}

export function isSensitiveElement(target: Element): boolean {
  const field = target.matches("input,textarea,select")
    ? target
    : (editableHost(target) ?? target.closest("input,textarea,select") ?? target);
  return [...new Set([target, field])].some((element) => {
    const type = (element.getAttribute("type") ?? "").toLowerCase();
    const autocomplete = (element.getAttribute("autocomplete") ?? "").toLowerCase();
    const identity = ["name", "id", "placeholder", "aria-label", "autocomplete"]
      .map((key) => element.getAttribute(key) ?? "")
      .join(" ");
    return (
      ["password", "hidden"].includes(type) ||
      SENSITIVE_AUTOCOMPLETE_PATTERN.test(autocomplete) ||
      SENSITIVE_IDENTITY_PATTERN.test(identity)
    );
  });
}

export function isSensitiveSampleValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return SENSITIVE_VALUE_PATTERN.test(trimmed) || SENSITIVE_IDENTITY_PATTERN.test(trimmed);
}

export function deepEventTarget(event: Event): Element | null {
  if (typeof event.composedPath === "function") {
    for (const node of event.composedPath()) {
      if (node instanceof Element) return node;
    }
  }
  return event.target instanceof Element ? event.target : null;
}

function isWebAssistOwned(element: Element): boolean {
  if (
    element.closest(
      '[data-web-assist-root], [data-wa-owned="web-assist"], [data-web-assist-owned="web-assist"]',
    )
  ) {
    return true;
  }
  const root = element.getRootNode();
  if (root instanceof ShadowRoot && root.host instanceof Element) {
    return isWebAssistOwned(root.host);
  }
  return false;
}

function findMeaningfulTarget(raw: Element, win: Window): Element | null {
  if (isWebAssistOwned(raw)) return null;
  const direct = raw.closest(INTERACTIVE_SELECTOR) ?? editableHost(raw);
  if (direct && !isWebAssistOwned(direct)) return direct;

  // Fallback for modern custom UI frameworks (AntD / ElementUI / React clickable divs/lis)
  let node: Element | null = raw;
  for (let depth = 0; depth < 4 && node && node !== node.ownerDocument?.body; depth += 1) {
    if (isWebAssistOwned(node)) return null;
    const htmlEl = node as HTMLElement;
    const text = sanitizedLabel(htmlEl.innerText || node.textContent || "", 80);
    const ariaLabel = node.getAttribute("aria-label") ?? "";
    const testId =
      node.getAttribute("data-testid") ??
      node.getAttribute("data-test") ??
      node.getAttribute("data-cy") ??
      "";
    const hasClickHint =
      node.hasAttribute("tabindex") ||
      node.hasAttribute("data-value") ||
      Boolean(testId) ||
      (typeof win.getComputedStyle === "function" &&
        win.getComputedStyle(node).cursor === "pointer");
    if (hasClickHint && (text || ariaLabel || testId)) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function findSemanticRegion(element: Element): string | undefined {
  const landmark = element.closest(
    'dialog,[role="dialog"],[role="alertdialog"],nav,aside,form,section,article,header,footer,table',
  );
  if (!landmark || landmark === element) return undefined;
  const explicit =
    landmark.getAttribute("aria-label") ||
    landmark.querySelector("h1,h2,h3,h4,legend,caption,[role='heading']")?.textContent ||
    "";
  const cleaned = sanitizedLabel(explicit, 80);
  if (cleaned) return cleaned;
  const role = (landmark.getAttribute("role") || landmark.tagName.toLowerCase()).toLowerCase();
  // Bare structural tags like "section" or "article" without a heading/label add noise without semantic value.
  if (role === "section" || role === "article") return undefined;
  return role;
}

function findContextAnchor(element: Element, ownName: string): string | undefined {
  const container = element.closest(
    'li, tr, article, [role="listitem"], [role="row"], [role="dialog"], [class*="card" i], [class*="plan" i], [class*="tier" i], [class*="item" i]',
  );
  if (!container || container === element || isWebAssistOwned(container)) return undefined;
  const heading = container.querySelector(
    'h1, h2, h3, h4, h5, th, legend, [role="heading"], [class*="title" i], [class*="name" i]',
  );
  if (!heading || heading === element || element.contains(heading)) return undefined;
  const label = sanitizedLabel((heading as HTMLElement).innerText || heading.textContent || "", 60);
  if (!label || label === ownName) return undefined;
  return label;
}

function buildStableSelector(element: Element): string | undefined {
  const testId =
    element.getAttribute("data-testid") ||
    element.getAttribute("data-test") ||
    element.getAttribute("data-cy");
  if (testId && /^[A-Za-z0-9_.:-]+$/u.test(testId)) {
    const attr = element.hasAttribute("data-testid")
      ? "data-testid"
      : element.hasAttribute("data-test")
        ? "data-test"
        : "data-cy";
    return `[${attr}="${testId}"]`;
  }
  const id = element.getAttribute("id");
  if (id && /^[A-Za-z][A-Za-z0-9_-]{0,60}$/u.test(id) && !/\d{5,}/u.test(id)) {
    return `#${id}`;
  }
  const tag = element.tagName.toLowerCase();
  const name = element.getAttribute("name");
  if (name && /^[A-Za-z][A-Za-z0-9_.-]{0,60}$/u.test(name) && !/\d{5,}/u.test(name)) {
    return `${tag}[name="${name}"]`;
  }
  const ariaLabel = element.getAttribute("aria-label");
  if (ariaLabel && ariaLabel.length <= 60 && !/[\\"\n]/u.test(ariaLabel)) {
    return `${tag}[aria-label="${ariaLabel}"]`;
  }
  return undefined;
}

export function describeRichTarget(element: Element, framePath?: string): SkillRecordingTarget {
  const host = editableHost(element);
  const editable = host !== null || (element as HTMLElement).isContentEditable === true;
  if (host && element !== host && !element.matches("a,button,input,textarea,select")) {
    element = host;
  }
  const tag = element.tagName.toLowerCase();
  const control = element as HTMLInputElement;
  const role =
    element.getAttribute("role") ||
    (tag === "button" ? "button" : tag === "a" ? "link" : tag === "select" ? "combobox" : "");
  const labels = !editable && control.labels ? [...control.labels] : [];
  const enclosingLabel = !editable ? element.closest("label") : null;
  if (enclosingLabel && !labels.includes(enclosingLabel)) labels.push(enclosingLabel);

  const name = sanitizedLabel(
    [
      element.getAttribute("aria-label"),
      element.getAttribute("title"),
      ...labels.map((label) => label.innerText || label.textContent || ""),
      ...(!editable ? [(element as HTMLElement).innerText || element.textContent] : []),
    ]
      .filter(Boolean)
      .join(" "),
    140,
  );
  const placeholder = sanitizedLabel(element.getAttribute("placeholder"), 100);
  const fieldName = sanitizedLabel(element.getAttribute("name"), 100);
  const type = sanitizedLabel(element.getAttribute("type"), 32).toLowerCase();
  const testId = sanitizedLabel(
    element.getAttribute("data-testid") ||
      element.getAttribute("data-test") ||
      element.getAttribute("data-cy"),
    100,
  );
  const region = findSemanticRegion(element);
  const anchor = findContextAnchor(element, name);
  const selector = buildStableSelector(element);

  const target: SkillRecordingTarget = { tag };
  if (role) target.role = sanitizedLabel(role, 60);
  if (name) target.name = name;
  if (placeholder) target.placeholder = placeholder;
  if (fieldName && !/\d{4,}/u.test(fieldName)) target.label = fieldName;
  if (
    type &&
    ["file", "checkbox", "radio", "submit", "button", "search", "email", "number"].includes(type)
  ) {
    target.type = type;
  }
  if (testId) target.testId = testId;
  if (region) target.region = region;
  if (anchor && anchor !== region) target.anchor = anchor;
  if (selector) target.selector = selector;
  if (framePath) target.framePath = framePath;
  return target;
}

function flashElementHighlight(doc: Document, element: Element): void {
  try {
    const rect = element.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const host = doc.createElement("div");
    host.dataset.waOwned = "web-assist";
    host.dataset.webAssistOwned = "web-assist";
    host.style.cssText =
      [
        "position:fixed",
        `left:${Math.max(0, rect.left - 3)}px`,
        `top:${Math.max(0, rect.top - 3)}px`,
        `width:${Math.max(8, rect.width + 6)}px`,
        `height:${Math.max(8, rect.height + 6)}px`,
        "border:2px solid #6366f1",
        "border-radius:6px",
        "background:rgba(99,102,241,0.12)",
        "box-shadow:0 0 0 4px rgba(99,102,241,0.18)",
        "pointer-events:none",
        "z-index:2147483643",
        "transition:opacity 240ms ease,transform 240ms ease",
        "opacity:1",
      ].join("!important;") + "!important;";
    (doc.documentElement ?? doc.body)?.append(host);
    setTimeout(() => {
      host.style.opacity = "0";
      setTimeout(() => host.remove(), 260);
    }, 320);
  } catch {
    // Best-effort highlight only.
  }
}

export function createSkillRecordingCapture(
  options: SkillRecordingCaptureOptions,
): SkillRecordingCaptureHandle {
  const { document, window, onCapture, onStepEffect, framePath } = options;
  const highlightOnCapture = options.highlightOnCapture ?? true;
  let active = false;
  let composing = false;
  let paramSeq = 0;
  const paramMap = new Map<string, string>();
  let lastClickLabel = "";
  let lastClickAt = 0;
  let effectWindowUntil = 0;
  let effectReported = false;

  // Causal hover buffer: records hover triggers that actually reveal new DOM elements/popovers.
  interface HoverCandidate {
    trigger: Element;
    at: number;
    revealed: Set<Element>;
  }
  const hoverCandidates: HoverCandidate[] = [];
  let mutationObserver: MutationObserver | null = null;

  // Debounced text input buffer so typing doesn't spam one RPC per keystroke.
  let pendingInput: {
    step: Omit<SkillRecordingStep, "id" | "at">;
    element: Element;
    coalesceKey: string;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  const nextParam = (key: string, prefix: "input" | "choice") => {
    const full = `${prefix}:${key}`;
    const existing = paramMap.get(full);
    if (existing) return existing;
    paramSeq += 1;
    const name = `${prefix}${paramSeq}`;
    paramMap.set(full, name);
    return name;
  };

  const emitCapture = (
    step: Omit<SkillRecordingStep, "id" | "at">,
    element?: Element,
    coalesceKey?: string,
  ) => {
    const pageUrl = sanitizeSkillRecordingUrl(window.location?.href ?? "");
    if (highlightOnCapture && element) flashElementHighlight(document, element);
    onCapture({
      step,
      ...(coalesceKey ? { coalesceKey } : {}),
      pageUrl,
      ...(element ? { element } : {}),
    });
  };

  const flushPendingInput = () => {
    if (!pendingInput) return;
    const current = pendingInput;
    pendingInput = null;
    clearTimeout(current.timer);
    emitCapture(current.step, current.element, current.coalesceKey);
  };

  const pruneHoverCandidates = (now: number) => {
    while (hoverCandidates.length > 0) {
      const oldest = hoverCandidates[0];
      if (!oldest || now - oldest.at <= 3500) break;
      hoverCandidates.shift();
    }
    while (hoverCandidates.length > 8) {
      hoverCandidates.shift();
    }
  };

  const onPointerOver = (event: Event) => {
    if (!active) return;
    const raw = deepEventTarget(event);
    if (!raw || isWebAssistOwned(raw) || isSensitiveElement(raw)) return;
    const trigger = findMeaningfulTarget(raw, window);
    if (!trigger || isWebAssistOwned(trigger) || isSensitiveElement(trigger)) return;
    const now = Date.now();
    pruneHoverCandidates(now);
    const last = hoverCandidates.at(-1);
    if (last && last.trigger === trigger) {
      last.at = now;
      return;
    }
    hoverCandidates.push({ trigger, at: now, revealed: new Set() });
  };

  const extractEffectSummary = (element: Element): string | undefined => {
    if (isWebAssistOwned(element) || isSensitiveElement(element)) return undefined;
    const feedbackEl = element.matches(
      'dialog, [role="dialog"], [role="alertdialog"], [role="alert"], [role="status"], [class*="toast" i], [class*="snackbar" i], [class*="notice" i], [class*="modal" i]',
    )
      ? element
      : element.querySelector(
          'dialog, [role="dialog"], [role="alertdialog"], [role="alert"], [role="status"], [class*="toast" i], [class*="snackbar" i]',
        );
    if (!feedbackEl || isWebAssistOwned(feedbackEl)) return undefined;
    const isDialog = feedbackEl.matches(
      'dialog, [role="dialog"], [role="alertdialog"], [class*="modal" i]',
    );
    const titleNode = isDialog ? feedbackEl.querySelector("h1, h2, h3, [role='heading']") : null;
    const rawText = String(
      (titleNode as HTMLElement | null)?.innerText ??
        titleNode?.textContent ??
        (feedbackEl as HTMLElement).innerText ??
        feedbackEl.textContent ??
        "",
    );
    if (!rawText.trim() || isSensitiveSampleValue(rawText)) return undefined;
    const cleaned = sanitizedLabel(rawText, 72);
    if (cleaned.length < 2) return undefined;
    return isDialog ? `打开弹窗「${cleaned}」` : `出现提示「${cleaned}」`;
  };

  const handleMutations = (records: MutationRecord[]) => {
    if (!active) return;
    const now = Date.now();
    // 1. Post-click causal effect observation (Toast / Status / Dialog)
    if (onStepEffect && !effectReported && now <= effectWindowUntil) {
      for (const record of records) {
        if (record.type === "childList") {
          for (const node of record.addedNodes) {
            if (node instanceof Element) {
              const summary = extractEffectSummary(node);
              if (summary) {
                effectReported = true;
                onStepEffect(summary);
                break;
              }
            } else if (node.parentElement) {
              const summary = extractEffectSummary(node.parentElement);
              if (summary) {
                effectReported = true;
                onStepEffect(summary);
                break;
              }
            }
          }
        } else if (record.type === "attributes" && record.target instanceof Element) {
          const summary = extractEffectSummary(record.target);
          if (summary) {
            effectReported = true;
            onStepEffect(summary);
            break;
          }
        }
        if (effectReported) break;
      }
    }

    // 2. Causal hover DOM reveal tracking
    if (hoverCandidates.length === 0) return;
    pruneHoverCandidates(now);
    const latestHover = hoverCandidates.at(-1);
    if (!latestHover || now - latestHover.at > 1500) return;
    for (const record of records) {
      if (record.type === "childList") {
        for (const node of record.addedNodes) {
          if (node instanceof Element && !isWebAssistOwned(node)) {
            latestHover.revealed.add(node);
          }
        }
      } else if (record.type === "attributes" && record.target instanceof Element) {
        if (!isWebAssistOwned(record.target)) {
          latestHover.revealed.add(record.target);
        }
      }
    }
  };

  const findCausalHoverTrigger = (clicked: Element): Element | null => {
    const now = Date.now();
    pruneHoverCandidates(now);
    // Pass 1: exact causal proof via MutationObserver revealed nodes (JS-driven hover menus)
    for (let i = hoverCandidates.length - 1; i >= 0; i -= 1) {
      const candidate = hoverCandidates[i];
      if (!candidate || candidate.trigger === clicked || !candidate.trigger.isConnected) continue;
      if (candidate.revealed.size === 0) continue;
      for (const revealed of candidate.revealed) {
        if (revealed === clicked || revealed.contains(clicked)) {
          return candidate.trigger;
        }
      }
    }
    // Pass 2: pure CSS `:hover` dropdown fallback (no DOM mutation occurred, but clicked item is
    // inside a submenu/dropdown container sharing a wrapper with a recently hovered trigger).
    const menuContainer = clicked.closest(
      '[role="menu"], [role="listbox"], [class*="submenu" i], [class*="dropdown" i], [class*="popover" i], [class*="menu" i]',
    );
    if (menuContainer) {
      for (let i = hoverCandidates.length - 1; i >= 0; i -= 1) {
        const candidate = hoverCandidates[i];
        if (
          !candidate ||
          now - candidate.at > 2500 ||
          candidate.trigger === clicked ||
          !candidate.trigger.isConnected
        ) {
          continue;
        }
        if (menuContainer.contains(candidate.trigger)) continue;
        const sharedWrapper = candidate.trigger.closest(
          '[class*="dropdown" i], [class*="menu" i], li, nav',
        );
        if (
          sharedWrapper &&
          sharedWrapper.contains(menuContainer) &&
          sharedWrapper.contains(clicked)
        ) {
          return candidate.trigger;
        }
      }
    }
    return null;
  };

  const onCompositionStart = () => {
    composing = true;
  };

  const onCompositionEnd = (event: Event) => {
    composing = false;
    onInput(event);
  };

  const onClick = (event: Event) => {
    if (!active || !event.isTrusted) return;
    flushPendingInput();
    const raw = deepEventTarget(event);
    if (!raw || isSensitiveElement(raw)) return;
    const target = findMeaningfulTarget(raw, window);
    if (!target || isSensitiveElement(target)) return;

    // Causal hover: if clicking an element that was revealed by hovering a trigger, emit hover first.
    const hoverTrigger = findCausalHoverTrigger(target);
    if (hoverTrigger) {
      const hoverDescribed = describeRichTarget(hoverTrigger, framePath);
      const hoverLabel =
        hoverDescribed.name ||
        hoverDescribed.placeholder ||
        hoverDescribed.label ||
        hoverDescribed.testId ||
        hoverDescribed.role ||
        hoverDescribed.tag ||
        "菜单项";
      emitCapture(
        {
          action: "hover",
          target: hoverDescribed,
          instruction: `悬停在“${hoverLabel}”`,
        },
        hoverTrigger,
      );
      hoverCandidates.length = 0;
    }

    const described = describeRichTarget(target, framePath);
    const label =
      described.name ||
      described.placeholder ||
      described.label ||
      described.testId ||
      described.role ||
      described.tag ||
      "页面元素";
    lastClickLabel = label;
    lastClickAt = Date.now();
    effectWindowUntil = lastClickAt + 500;
    effectReported = false;
    emitCapture(
      {
        action: "click",
        target: described,
        instruction: `点击“${label}”`,
      },
      target,
    );
  };

  const onInput = (event: Event) => {
    if (!active || !event.isTrusted || composing) return;
    const raw = deepEventTarget(event);
    if (!raw) return;
    const target = findMeaningfulTarget(raw, window);
    if (!target) return;

    const control = target as HTMLInputElement;
    const type = (control.type ?? "").toLowerCase();
    const isTextControl =
      /^(INPUT|TEXTAREA)$/u.test(target.tagName) &&
      !["checkbox", "radio", "file", "button", "submit"].includes(type);
    const isEditable =
      editableHost(target) !== null || (target as HTMLElement).isContentEditable === true;
    if (!isTextControl && !isEditable) return;

    const sensitive = isSensitiveElement(raw) || isSensitiveElement(target);
    const described = describeRichTarget(target, framePath);
    const key = described.selector || JSON.stringify(described);
    const parameter = nextParam(key, "input");
    const fieldLabel = described.name || described.placeholder || described.label || "输入框";

    const rawValue = isTextControl
      ? String(control.value ?? "")
      : String((target as HTMLElement).innerText ?? target.textContent ?? "");
    const valueSensitive = sensitive || isSensitiveSampleValue(rawValue);
    const safeSample = valueSensitive ? undefined : sanitizedLabel(rawValue, 80) || undefined;

    const step: Omit<SkillRecordingStep, "id" | "at"> = {
      action: "input",
      target: described,
      parameter,
      isParameter: true,
      ...(valueSensitive ? { sensitive: true } : {}),
      ...(safeSample ? { sampleValue: safeSample } : {}),
      instruction: valueSensitive ? `在“${fieldLabel}”输入敏感参数` : `在“${fieldLabel}”输入内容`,
    };
    const coalesceKey = `input:${key}`;

    // If switching to a different input field, flush the previous field immediately.
    if (pendingInput && pendingInput.coalesceKey !== coalesceKey) {
      flushPendingInput();
    } else if (pendingInput) {
      clearTimeout(pendingInput.timer);
    }

    // For `change` events (blur/commit), emit immediately; for `input`, debounce 260ms.
    if (event.type === "change" || event.type === "compositionend") {
      pendingInput = null;
      emitCapture(step, target, coalesceKey);
      return;
    }

    const timer = setTimeout(() => {
      if (pendingInput?.coalesceKey === coalesceKey) {
        flushPendingInput();
      }
    }, 260);
    pendingInput = { step, element: target, coalesceKey, timer };
  };

  const onChange = (event: Event) => {
    if (!active || !event.isTrusted) return;
    const raw = deepEventTarget(event);
    if (!raw || isWebAssistOwned(raw)) return;

    // Hidden `<input type="file">` triggered by clicking a custom styled upload button
    // may not match visible interactive heuristics; always capture it directly.
    if (
      raw.tagName === "INPUT" &&
      ((raw as HTMLInputElement).type ?? "").toLowerCase() === "file"
    ) {
      const described = describeRichTarget(raw, framePath);
      const inheritedLabel =
        lastClickLabel && Date.now() - lastClickAt < 10_000 ? lastClickLabel : "";
      const fieldLabel =
        described.name || described.label || described.placeholder || inheritedLabel || "上传文件";
      emitCapture(
        {
          action: "upload",
          target: described,
          parameter: "attachment",
          isParameter: true,
          instruction: `在“${fieldLabel}”上传文件`,
        },
        raw,
      );
      return;
    }

    const target = findMeaningfulTarget(raw, window);
    if (!target) return;

    const control = target as HTMLInputElement;
    const type = (control.type ?? "").toLowerCase();
    const described = describeRichTarget(target, framePath);
    const fieldLabel = described.name || described.label || described.placeholder || "控件";

    if (type === "file") {
      emitCapture(
        {
          action: "upload",
          target: described,
          parameter: "attachment",
          isParameter: true,
          instruction: `在“${fieldLabel}”上传文件`,
        },
        target,
      );
      return;
    }

    if (type === "checkbox" || type === "radio") {
      emitCapture(
        {
          action: "check",
          target: described,
          state: control.checked,
          instruction: `${control.checked ? "选中" : "取消选中"}“${fieldLabel}”`,
        },
        target,
      );
      return;
    }

    if (target.tagName === "SELECT") {
      const select = target as HTMLSelectElement;
      const selectedText = sanitizedLabel(
        select.selectedOptions?.[0]?.textContent || select.value || "",
        80,
      );
      const sensitive = isSensitiveElement(target) || isSensitiveSampleValue(selectedText);
      const key = described.selector || JSON.stringify(described);
      const parameter = nextParam(key, "choice");
      emitCapture(
        {
          action: "select",
          target: described,
          parameter,
          isParameter: sensitive,
          ...(sensitive ? { sensitive: true } : {}),
          ...(!sensitive && selectedText ? { sampleValue: selectedText } : {}),
          instruction:
            !sensitive && selectedText
              ? `在“${fieldLabel}”选择“${selectedText}”`
              : `在“${fieldLabel}”选择选项`,
        },
        target,
        `select:${key}`,
      );
      return;
    }

    onInput(event);
  };

  const onKeyDown = (event: Event) => {
    if (!active || !event.isTrusted || composing) return;
    const keyboard = event as KeyboardEvent;
    const isCommandK = (keyboard.ctrlKey || keyboard.metaKey) && keyboard.key.toLowerCase() === "k";
    const isSubmitShortcut = (keyboard.ctrlKey || keyboard.metaKey) && keyboard.key === "Enter";
    if (keyboard.key !== "Enter" && keyboard.key !== "Escape" && !isCommandK) return;
    flushPendingInput();
    const raw = deepEventTarget(event);
    if (!raw || isWebAssistOwned(raw)) return;
    // Do not record Enter inside multi-line textarea (normal newline) unless Ctrl/Meta pressed.
    if (keyboard.key === "Enter" && raw.tagName === "TEXTAREA" && !isSubmitShortcut) {
      return;
    }
    const target = findMeaningfulTarget(raw, window) ?? raw;
    const described = describeRichTarget(target, framePath);
    const label =
      described.name || described.placeholder || described.label || described.tag || "页面";
    const keyLabel = isCommandK ? "Cmd/Ctrl+K" : isSubmitShortcut ? "Cmd/Ctrl+Enter" : keyboard.key;
    emitCapture(
      {
        action: "keypress",
        key: keyLabel,
        target: described,
        instruction: isCommandK
          ? "按 Cmd/Ctrl+K 打开命令/搜索面板"
          : isSubmitShortcut
            ? `在“${label}”按 Cmd/Ctrl+Enter 提交`
            : keyboard.key === "Enter"
              ? `在“${label}”按回车确认`
              : `按 Escape 关闭/取消`,
      },
      target,
    );
  };

  const onPaste = (event: Event) => {
    if (!active || !event.isTrusted) return;
    const raw = deepEventTarget(event);
    if (!raw || isWebAssistOwned(raw)) return;
    // Wait a tick for the pasted text to land in the input / contenteditable editor.
    setTimeout(() => {
      if (!active || !raw.isConnected) return;
      onInput({
        type: "input",
        target: raw,
        isTrusted: true,
        composedPath: () => [raw],
      } as unknown as Event);
    }, 80);
  };

  const start = () => {
    if (active) return;
    active = true;
    composing = false;
    hoverCandidates.length = 0;
    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("input", onInput, true);
    document.addEventListener("change", onChange, true);
    document.addEventListener("paste", onPaste, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("compositionstart", onCompositionStart, true);
    document.addEventListener("compositionend", onCompositionEnd, true);
    if (typeof MutationObserver !== "undefined" && document.body) {
      mutationObserver = new MutationObserver(handleMutations);
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-expanded", "data-state", "hidden", "class", "style"],
      });
    }
  };

  const stop = () => {
    if (!active) return;
    flushPendingInput();
    active = false;
    composing = false;
    hoverCandidates.length = 0;
    mutationObserver?.disconnect();
    mutationObserver = null;
    document.removeEventListener("pointerover", onPointerOver, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("input", onInput, true);
    document.removeEventListener("change", onChange, true);
    document.removeEventListener("paste", onPaste, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("compositionstart", onCompositionStart, true);
    document.removeEventListener("compositionend", onCompositionEnd, true);
  };

  return {
    start,
    stop,
    isActive: () => active,
    dispose: stop,
  };
}
