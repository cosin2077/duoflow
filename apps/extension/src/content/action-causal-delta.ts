import type {
  NetworkObservation,
  NetworkObserver,
  PageNetworkObservation,
} from "./network-observer";
import { isSensitiveField } from "./redaction";

export interface CausalDeltaNetworkItem {
  method: string;
  urlPath: string;
  status?: number;
  durationMs?: number;
  error?: string;
  errorPreview?: string;
}

export interface ActionCausalDelta {
  elapsedMs: number;
  urlChanged?: { from: string; to: string };
  added: string[];
  toasts?: string[];
  validationErrors?: string[];
  network?: CausalDeltaNetworkItem[];
  targetState?: Record<string, string | boolean>;
  focusMovedTo?: string;
}

export interface CausalDeltaCapture {
  collect(settleMs?: number): Promise<ActionCausalDelta>;
  dispose(): void;
}

const TOAST_SELECTOR =
  '[role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"], .toast, .snackbar, .notification, .ant-message, .el-message, [data-sonner-toast], [data-toast]';
const VALIDATION_ERROR_SELECTOR =
  '[aria-invalid="true"], .error-message, .field-error, .invalid-feedback, .help-block.error, .ant-form-item-explain-error, .el-form-item__error, .mage-error, .admin__field-error, .message-error, .validation-advice, .form-error, .input-error';

function isExtensionNode(node: Node | null): boolean {
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  return Boolean(
    element?.closest?.(
      "[data-duoflow-owned], [data-duoflow-root], #webassist-agent-pointer, #duoflow-page-shell-host",
    ),
  );
}

function cleanSnippet(raw: string | null | undefined, maxLen = 140): string | undefined {
  if (!raw) return undefined;
  const normalized = raw.replace(/\s+/gu, " ").trim();
  if (!normalized) return undefined;
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen)}…` : normalized;
}

function compactUrlPath(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const path = `${parsed.pathname}${parsed.search}`;
    return path.length > 120 ? `${path.slice(0, 120)}…` : path || "/";
  } catch {
    return rawUrl.slice(0, 120);
  }
}

function compactFocusLabel(element: Element | null): string | undefined {
  if (!element || isExtensionNode(element)) return undefined;
  const tag = element.tagName.toLowerCase();
  if (tag === "body" || tag === "html") return undefined;
  const label =
    element.getAttribute("aria-label") ||
    element.getAttribute("name") ||
    element.getAttribute("placeholder") ||
    element.getAttribute("id") ||
    (!isSensitiveField(element) ? cleanSnippet(element.textContent, 40) : undefined);
  return label ? `${tag}(${label.slice(0, 50)})` : tag;
}

function captureTargetState(element: Element): Record<string, string | boolean | undefined> {
  const disabled =
    ("disabled" in element && Boolean((element as HTMLButtonElement).disabled)) ||
    element.matches(":disabled") ||
    element.getAttribute("aria-disabled") === "true";
  const text = isSensitiveField(element)
    ? undefined
    : (element.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 80) || undefined;
  return {
    ariaLabel: element.getAttribute("aria-label") || undefined,
    ariaPressed: element.getAttribute("aria-pressed") || undefined,
    ariaExpanded: element.getAttribute("aria-expanded") || undefined,
    ariaChecked: element.getAttribute("aria-checked") || undefined,
    disabled,
    testId: element.getAttribute("data-testid") || undefined,
    text,
  };
}

function collectValidationErrors(
  doc: Document,
  beforeSet: Set<string>,
  options?: {
    targetElement?: Element | undefined;
    urlChanged?: boolean;
    hasMutationSuccessNetwork?: boolean;
  },
): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (value: string | undefined) => {
    if (!value || beforeSet.has(value) || seen.has(value) || found.length >= 5) return;
    seen.add(value);
    found.push(value);
  };
  const candidates = doc.querySelectorAll(VALIDATION_ERROR_SELECTOR);
  for (const el of candidates) {
    if (isExtensionNode(el)) continue;
    if (el.getAttribute("aria-invalid") === "true") {
      const describedBy = el.getAttribute("aria-describedby");
      if (describedBy) {
        for (const id of describedBy.split(/\s+/u)) {
          const errNode = id ? doc.getElementById(id) : null;
          add(cleanSnippet(errNode?.textContent, 140));
        }
      }
      if (
        (el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          el instanceof HTMLSelectElement) &&
        el.validationMessage
      ) {
        const fieldName =
          el.getAttribute("aria-label") || el.getAttribute("name") || el.getAttribute("id") || "";
        add(
          cleanSnippet(fieldName ? `${fieldName}: ${el.validationMessage}` : el.validationMessage),
        );
      }
    } else if (!isSensitiveField(el)) {
      add(cleanSnippet(el.textContent, 140));
    }
  }
  // Surface native HTML5 constraint validation failures when a submit control inside a form
  // produced neither navigation nor a successful write network response.
  const target = options?.targetElement;
  if (target && !options?.urlChanged && !options?.hasMutationSuccessNetwork) {
    const isSubmitControl =
      (target instanceof HTMLInputElement && target.type.toLowerCase() === "submit") ||
      (target instanceof HTMLButtonElement && target.type.toLowerCase() !== "button");
    const formId = target.getAttribute("form");
    const form = isSubmitControl
      ? (target.closest("form") ?? (formId ? doc.getElementById(formId) : null))
      : null;
    if (form instanceof HTMLFormElement) {
      let invalidNodes: NodeListOf<Element> | [] = [];
      try {
        invalidNodes = form.querySelectorAll(":invalid");
      } catch {
        invalidNodes = [];
      }
      for (const el of invalidNodes) {
        if (isExtensionNode(el)) continue;
        if (
          (el instanceof HTMLInputElement ||
            el instanceof HTMLTextAreaElement ||
            el instanceof HTMLSelectElement) &&
          el.validationMessage
        ) {
          const fieldName =
            el.getAttribute("aria-label") ||
            el.getAttribute("name") ||
            el.getAttribute("placeholder") ||
            el.getAttribute("id") ||
            "";
          add(
            cleanSnippet(
              fieldName ? `${fieldName}: ${el.validationMessage}` : el.validationMessage,
            ),
          );
        }
      }
    }
  }
  return found;
}

function snapshotExistingValidationErrors(doc: Document): Set<string> {
  const existing = new Set<string>();
  for (const el of doc.querySelectorAll(VALIDATION_ERROR_SELECTOR)) {
    if (isExtensionNode(el) || isSensitiveField(el)) continue;
    const text = cleanSnippet(el.textContent, 140);
    if (text) existing.add(text);
  }
  return existing;
}

function projectNetworkEntries(entries: readonly NetworkObservation[]): CausalDeltaNetworkItem[] {
  const out: CausalDeltaNetworkItem[] = [];
  for (const raw of entries) {
    if (raw.type !== "fetch" && raw.type !== "xhr") continue;
    const entry = raw as PageNetworkObservation;
    if (entry.phase !== "response" && entry.phase !== "error") continue;
    const isFailure =
      entry.phase === "error" || (entry.status !== undefined && entry.status >= 400);
    const previewSource = entry.summary ?? entry.note;
    const errorPreview = isFailure ? cleanSnippet(previewSource, 180) : undefined;
    out.push({
      method: entry.method ?? "HTTP",
      urlPath: compactUrlPath(entry.url),
      ...(entry.status !== undefined ? { status: entry.status } : {}),
      ...(entry.durationMs !== undefined ? { durationMs: Math.round(entry.durationMs) } : {}),
      ...(entry.error ? { error: entry.error } : {}),
      ...(errorPreview ? { errorPreview } : {}),
    });
    if (out.length >= 6) break;
  }
  return out;
}

export function startCausalDeltaCapture(
  doc: Document,
  networkObserver: NetworkObserver,
  options?: {
    targetElement?: Element | undefined;
    quietMs?: number | undefined;
    maxLifetimeMs?: number | undefined;
  },
): CausalDeltaCapture {
  const startedAt = Date.now();
  const beforeUrl = doc.location?.href ?? "";
  const beforeFocus = compactFocusLabel(doc.activeElement);
  const networkCursor = networkObserver.cursor();
  const existingValidation = snapshotExistingValidationErrors(doc);
  const targetElement = options?.targetElement;
  const beforeState = targetElement ? captureTargetState(targetElement) : undefined;
  const quietMs = options?.quietMs ?? 60;

  const addedSnippets: string[] = [];
  const seenAdded = new Set<string>();
  const toastSnippets: string[] = [];
  const seenToasts = new Set<string>();

  let sawEvent = false;
  let lastEventAt = 0;
  let onActivityNotify: (() => void) | undefined;
  let disposed = false;

  const recordToastIfMatched = (node: Node) => {
    const el = node instanceof Element ? node : node.parentElement;
    if (!el || isExtensionNode(el)) return;
    const toastHost = el.matches?.(TOAST_SELECTOR)
      ? el
      : (el.closest?.(TOAST_SELECTOR) ?? el.querySelector?.(TOAST_SELECTOR));
    if (!toastHost || isExtensionNode(toastHost) || isSensitiveField(toastHost)) return;
    const snippet = cleanSnippet(toastHost.textContent, 140);
    if (snippet && !seenToasts.has(snippet) && toastSnippets.length < 4) {
      seenToasts.add(snippet);
      toastSnippets.push(snippet);
    }
  };

  const collectText = (node: Node) => {
    if (isExtensionNode(node)) return;
    recordToastIfMatched(node);
    const el = node instanceof Element ? node : node.parentElement;
    if (el && isSensitiveField(el)) return;
    const snippet = cleanSnippet(node.textContent, 140);
    if (snippet && !seenAdded.has(snippet) && addedSnippets.length < 10) {
      seenAdded.add(snippet);
      addedSnippets.push(snippet);
    }
  };

  const markActivity = () => {
    sawEvent = true;
    lastEventAt = Date.now();
    onActivityNotify?.();
  };

  const root = doc.body ?? doc.documentElement;
  const MutationObserverCtor = doc.defaultView?.MutationObserver ?? MutationObserver;
  let domObserver: MutationObserver | undefined;
  let targetAttrObserver: MutationObserver | undefined;

  if (root && doc.visibilityState !== "hidden") {
    domObserver = new MutationObserverCtor((records) => {
      let mutated = false;
      for (const record of records) {
        if (isExtensionNode(record.target)) continue;
        if (record.type === "childList") {
          for (const node of record.addedNodes) {
            collectText(node);
            mutated = true;
          }
        } else if (record.type === "characterData") {
          collectText(record.target);
          mutated = true;
        } else if (record.type === "attributes") {
          mutated = true;
        }
      }
      if (mutated) markActivity();
    });
    domObserver.observe(root, { childList: true, subtree: true, characterData: true });

    if (targetElement && targetElement.isConnected) {
      targetAttrObserver = new MutationObserverCtor((records) => {
        if (records.length > 0) markActivity();
      });
      targetAttrObserver.observe(targetElement, {
        attributes: true,
        attributeFilter: [
          "aria-label",
          "aria-pressed",
          "aria-expanded",
          "aria-checked",
          "aria-disabled",
          "aria-invalid",
          "disabled",
          "data-testid",
        ],
      });
    }
  }

  const unsubscribeNetwork = networkObserver.subscribe((entry) => {
    if (
      (entry.type === "fetch" || entry.type === "xhr") &&
      (entry.phase === "response" || entry.phase === "error")
    ) {
      markActivity();
    }
  });

  const computeTargetState = (): Record<string, string | boolean> | undefined => {
    if (!targetElement || !beforeState) return undefined;
    if (!targetElement.isConnected) return { removed: true };
    const afterState = captureTargetState(targetElement);
    const changes: Record<string, string | boolean> = {};
    for (const key of Object.keys(afterState)) {
      const nextVal = afterState[key];
      if (nextVal !== beforeState[key] && nextVal !== undefined) {
        changes[key] = nextVal;
      }
    }
    return Object.keys(changes).length > 0 ? changes : undefined;
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(safetyTimer);
    domObserver?.disconnect();
    targetAttrObserver?.disconnect();
    unsubscribeNetwork();
    onActivityNotify = undefined;
  };

  const safetyTimer = setTimeout(dispose, options?.maxLifetimeMs ?? 15_000);

  const buildResult = (): ActionCausalDelta => {
    const afterUrl = doc.location?.href ?? "";
    const urlChanged =
      beforeUrl && afterUrl && afterUrl !== beforeUrl
        ? { from: beforeUrl, to: afterUrl }
        : undefined;
    const targetState = computeTargetState();
    const networkEntries = projectNetworkEntries(
      networkObserver.entriesSince(networkCursor, { types: ["fetch", "xhr"], limit: 16 }),
    );
    const hasMutationSuccessNetwork = networkEntries.some((entry) => {
      const method = entry.method.toUpperCase();
      return (
        (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE") &&
        entry.status !== undefined &&
        entry.status >= 200 &&
        entry.status < 400
      );
    });
    const validationErrors = collectValidationErrors(doc, existingValidation, {
      targetElement,
      urlChanged: Boolean(urlChanged),
      hasMutationSuccessNetwork,
    });
    const afterFocus = compactFocusLabel(doc.activeElement);
    const focusMovedTo = afterFocus && afterFocus !== beforeFocus ? afterFocus : undefined;

    return {
      elapsedMs: Math.max(0, Date.now() - startedAt),
      added: addedSnippets,
      ...(urlChanged ? { urlChanged } : {}),
      ...(toastSnippets.length > 0 ? { toasts: toastSnippets } : {}),
      ...(validationErrors.length > 0 ? { validationErrors } : {}),
      ...(networkEntries.length > 0 ? { network: networkEntries } : {}),
      ...(targetState ? { targetState } : {}),
      ...(focusMovedTo ? { focusMovedTo } : {}),
    };
  };

  return {
    dispose,
    collect: async (settleMs) => {
      if (disposed) return buildResult();
      if (domObserver) {
        for (const record of domObserver.takeRecords()) {
          if (isExtensionNode(record.target)) continue;
          if (record.type === "childList") {
            for (const node of record.addedNodes) {
              collectText(node);
              sawEvent = true;
              lastEventAt = Date.now();
            }
          } else if (record.type === "characterData") {
            collectText(record.target);
            sawEvent = true;
            lastEventAt = Date.now();
          }
        }
      }
      if (targetAttrObserver && targetAttrObserver.takeRecords().length > 0) {
        sawEvent = true;
        lastEventAt = Date.now();
      }
      const maxWaitMs = doc.visibilityState === "hidden" ? 0 : (settleMs ?? 360);
      if (maxWaitMs > 0) {
        await new Promise<void>((resolve) => {
          let settled = false;
          let quietTimer: ReturnType<typeof setTimeout> | undefined;
          let maxTimer: ReturnType<typeof setTimeout> | undefined;
          const finish = () => {
            if (settled) return;
            settled = true;
            if (maxTimer !== undefined) clearTimeout(maxTimer);
            if (quietTimer !== undefined) clearTimeout(quietTimer);
            dispose();
            resolve();
          };
          const scheduleQuiet = () => {
            if (quietTimer !== undefined) clearTimeout(quietTimer);
            quietTimer = setTimeout(finish, quietMs);
          };
          onActivityNotify = scheduleQuiet;
          if (sawEvent) {
            const elapsed = Date.now() - lastEventAt;
            if (elapsed >= quietMs) {
              finish();
              return;
            }
            quietTimer = setTimeout(finish, quietMs - elapsed);
          }
          maxTimer = setTimeout(finish, maxWaitMs);
        });
      } else {
        dispose();
      }
      return buildResult();
    },
  };
}
