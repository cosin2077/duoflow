import { type DomainError, domainError } from "@duoflow/contracts";

import { DUOFLOW_CONSOLE_PREFIX } from "../../../content/page-console-channel";

import type {
  CdpDebuggerAdapter,
  CdpDebuggerEventListener,
  CdpDetachListener,
  CdpTarget,
} from "./client";
import type { PageConsoleCaptureEntry, PageConsoleCaptureSnapshot } from "./console-capture";
import { type AttachedTarget, parseAttachedTarget } from "./targets";

export type ApprovedCdpMethod =
  | "Accessibility.getFullAXTree"
  | "Console.enable"
  | "CSS.enable"
  | "CSS.forcePseudoState"
  | "CSS.getStyleSheetText"
  | "Debugger.enable"
  | "Debugger.getScriptSource"
  | "DOM.enable"
  | "DOM.getDocument"
  | "DOM.getNodeForLocation"
  | "DOM.pushNodesByBackendIdsToFrontend"
  | "DOMSnapshot.captureSnapshot"
  | "Emulation.setFocusEmulationEnabled"
  | "Input.dispatchKeyEvent"
  | "Input.dispatchMouseEvent"
  | "Input.insertText"
  | "Network.enable"
  | "Network.getResponseBody"
  | "Page.captureScreenshot"
  | "Page.enable"
  | "Page.getFrameTree"
  | "Page.getResourceContent"
  | "Page.getResourceTree"
  | "Page.getLayoutMetrics"
  | "Page.handleJavaScriptDialog"
  | "Page.printToPDF"
  | "Page.screencastFrameAck"
  | "Page.setDocumentContent"
  | "Page.startScreencast"
  | "Page.stopScreencast"
  | "Performance.getMetrics"
  | "Target.setAutoAttach";

const approvedMethods = new Set<ApprovedCdpMethod>([
  "Accessibility.getFullAXTree",
  "Console.enable",
  "CSS.enable",
  "CSS.forcePseudoState",
  "CSS.getStyleSheetText",
  "Debugger.enable",
  "Debugger.getScriptSource",
  "DOM.enable",
  "DOM.getDocument",
  "DOM.getNodeForLocation",
  "DOM.pushNodesByBackendIdsToFrontend",
  "DOMSnapshot.captureSnapshot",
  "Emulation.setFocusEmulationEnabled",
  "Input.dispatchKeyEvent",
  "Input.dispatchMouseEvent",
  "Input.insertText",
  "Network.enable",
  "Network.getResponseBody",
  "Page.captureScreenshot",
  "Page.enable",
  "Page.getFrameTree",
  "Page.getResourceContent",
  "Page.getResourceTree",
  "Page.getLayoutMetrics",
  "Page.handleJavaScriptDialog",
  "Page.printToPDF",
  "Page.screencastFrameAck",
  "Page.setDocumentContent",
  "Page.startScreencast",
  "Page.stopScreencast",
  "Performance.getMetrics",
  "Target.setAutoAttach",
]);

interface AttachmentState {
  tabId: number;
  attached: boolean;
  references: number;
  reason?: string;
  idleTimer?: ReturnType<typeof setTimeout>;
  detaching?: Promise<void>;
  sessions: Map<string, string>;
  targets: Map<string, AttachedTarget>;
  subscribers: Set<CdpLeaseEventListener>;
}

export interface PageConsoleEntry {
  source: string;
  level: string;
  text: string;
  timestamp: number;
  url?: string;
  line?: number;
  column?: number;
}

function parseConsoleMessage(params: unknown): PageConsoleEntry | undefined {
  if (!params || typeof params !== "object") return undefined;
  const message = (params as Record<string, unknown>).message;
  if (!message || typeof message !== "object") return undefined;
  const value = message as Record<string, unknown>;
  if (
    typeof value.source !== "string" ||
    typeof value.level !== "string" ||
    typeof value.text !== "string"
  ) {
    return undefined;
  }
  if (DUOFLOW_CONSOLE_PREFIX.test(value.text.trim())) return undefined;
  return {
    source: value.source.slice(0, 100),
    level:
      value.level === "warning"
        ? "warn"
        : value.level === "verbose" || value.level === "debug"
          ? "debug"
          : value.level.slice(0, 100),
    text: value.text.slice(0, 20_000),
    timestamp: typeof value.timestamp === "number" ? value.timestamp : Date.now(),
    ...(typeof value.url === "string" ? { url: value.url.slice(0, 4_000) } : {}),
    ...(typeof value.line === "number" ? { line: value.line } : {}),
    ...(typeof value.column === "number" ? { column: value.column } : {}),
  };
}

export interface CdpStatus {
  attached: boolean;
  reason?: string;
}

export interface CdpLease {
  send(method: ApprovedCdpMethod, params?: Record<string, unknown>): Promise<unknown>;
  sendToTarget(
    targetId: string,
    method: ApprovedCdpMethod,
    params?: Record<string, unknown>,
  ): Promise<unknown>;
  subscribe(listener: CdpLeaseEventListener): () => void;
  attachedTargets?(): AttachedTarget[];
  release(): void;
}

export type CdpLeaseEventListener = (
  method: string,
  params: unknown,
  source?: Readonly<CdpTarget>,
) => void;

interface StoredConsoleEntry {
  entry: PageConsoleEntry;
  pageSequence?: number;
}

export class CdpPageController {
  private readonly states = new Map<number, AttachmentState>();
  private readonly attaching = new Map<number, Promise<AttachmentState>>();
  private readonly consoleEntries = new Map<number, StoredConsoleEntry[]>();
  private readonly pageSnapshotSequences = new Map<number, number>();
  private readonly pageCaptureTabs = new Set<number>();
  private readonly pendingDialogs = new Map<number, { type: string; message: string }>();
  private readonly onDetach: CdpDetachListener = (source, reason) => {
    const state = source.tabId === undefined ? undefined : this.states.get(source.tabId);
    if (source.tabId !== undefined) this.pendingDialogs.delete(source.tabId);
    if (!state) return;
    if (state.idleTimer) clearTimeout(state.idleTimer);
    state.attached = false;
    state.references = 0;
    state.reason = reason;
    state.sessions.clear();
    state.targets.clear();
  };
  private readonly onEvent: CdpDebuggerEventListener = (source, method, params) => {
    if (source.tabId === undefined) return;
    if (method === "Console.messageAdded") {
      const entry = parseConsoleMessage(params);
      if (!entry) return;
      if (
        entry.source === "console-api" &&
        source.sessionId === undefined &&
        this.pageCaptureTabs.has(source.tabId)
      ) {
        return;
      }
      const entries = this.consoleEntries.get(source.tabId) ?? [];
      entries.push({ entry });
      this.storeConsoleEntries(source.tabId, entries);
      for (const listener of this.states.get(source.tabId)?.subscribers ?? []) {
        listener(method, params, source);
      }
      return;
    }
    if (method === "Target.attachedToTarget") {
      const attached = parseAttachedTarget(params);
      const state = this.states.get(source.tabId);
      if (attached && state) {
        state.sessions.set(attached.targetId, attached.sessionId);
        state.targets.set(attached.targetId, attached);
      }
    }
    if (method === "Target.detachedFromTarget" && params && typeof params === "object") {
      const sessionId = (params as Record<string, unknown>).sessionId;
      const state = this.states.get(source.tabId);
      if (typeof sessionId === "string" && state) {
        for (const [targetId, target] of state.targets) {
          if (target.sessionId !== sessionId) continue;
          state.sessions.delete(targetId);
          state.targets.delete(targetId);
          break;
        }
      }
    }
    if (method === "Page.javascriptDialogOpening" && params && typeof params === "object") {
      const record = params as Record<string, unknown>;
      this.pendingDialogs.set(source.tabId, {
        type: typeof record.type === "string" ? record.type : "alert",
        message: typeof record.message === "string" ? record.message : "",
      });
    }
    if (method === "Page.javascriptDialogClosed") {
      this.pendingDialogs.delete(source.tabId);
    }
    for (const listener of this.states.get(source.tabId)?.subscribers ?? []) {
      listener(method, params, source);
    }
  };

  constructor(
    private readonly debuggerAdapter: CdpDebuggerAdapter,
    // Start the idle window only after the last tool lease releases the debugger.
    private readonly idleTimeoutMs = 30_000,
  ) {
    debuggerAdapter.addDetachListener(this.onDetach);
    debuggerAdapter.addEventListener(this.onEvent);
  }

  async acquire(tabId: number): Promise<CdpLease> {
    const state = await this.ensureAttached(tabId);
    if (state.idleTimer) clearTimeout(state.idleTimer);
    delete state.idleTimer;
    state.references += 1;
    let released = false;

    return {
      send: (method, params) => this.send(state, { tabId }, method, params),
      sendToTarget: (targetId, method, params) => {
        const sessionId = state.sessions.get(targetId);
        if (!sessionId)
          return Promise.reject(domainError("NOT_FOUND", "CDP target is not attached"));
        return this.send(state, { tabId, sessionId }, method, params);
      },
      subscribe: (listener) => {
        state.subscribers.add(listener);
        return () => state.subscribers.delete(listener);
      },
      attachedTargets: () => [...state.targets.values()],
      release: () => {
        if (released) return;
        released = true;
        state.references = Math.max(0, state.references - 1);
        if (state.references === 0 && state.attached) this.scheduleIdleDetach(state);
      },
    };
  }

  status(tabId: number): CdpStatus {
    const state = this.states.get(tabId);
    return state?.attached
      ? { attached: true }
      : { attached: false, ...(state?.reason ? { reason: state.reason } : {}) };
  }

  async dismissPendingDialog(
    tabId: number,
    options: { accept?: boolean } = {},
  ): Promise<{ dismissed: boolean; type?: string; message?: string }> {
    const recorded = this.pendingDialogs.get(tabId);
    let lease: CdpLease | undefined;
    try {
      lease = await this.acquire(tabId);
      await lease.send("Page.handleJavaScriptDialog", { accept: options.accept ?? true });
      this.pendingDialogs.delete(tabId);
      return {
        dismissed: true,
        ...(recorded ? { type: recorded.type, message: recorded.message } : {}),
      };
    } catch {
      return { dismissed: false };
    } finally {
      lease?.release();
    }
  }

  consoleLogs(
    tabId: number,
    options: { level?: string; limit: number; clear?: boolean },
  ): PageConsoleEntry[] {
    if (options.clear) {
      this.clearConsoleLogs(tabId);
      return [];
    }
    const entries = (this.consoleEntries.get(tabId) ?? []).map(({ entry }) => entry);
    const filtered = options.level
      ? entries.filter(({ level }) => level === options.level)
      : entries;
    return filtered.slice(-Math.min(Math.max(options.limit, 1), 500));
  }

  clearConsoleLogs(tabId: number, sequence?: number): void {
    if (sequence === undefined) {
      this.consoleEntries.delete(tabId);
      return;
    }
    if (sequence < (this.pageSnapshotSequences.get(tabId) ?? 0)) return;
    const barrier = sequence;
    this.pageSnapshotSequences.set(tabId, barrier);
    const newer = (this.consoleEntries.get(tabId) ?? []).filter(
      ({ pageSequence }) => pageSequence === undefined || pageSequence > barrier,
    );
    this.storeConsoleEntries(tabId, newer);
  }

  forgetConsoleLogs(tabId: number): void {
    this.clearConsoleLogs(tabId);
    this.pageCaptureTabs.delete(tabId);
    this.pageSnapshotSequences.delete(tabId);
  }

  recordConsoleLogs(tabId: number, entries: PageConsoleCaptureEntry[]): void {
    this.markPageConsoleCaptureReady(tabId);
    const stored = this.consoleEntries.get(tabId) ?? [];
    const existing = new Set(stored.map(({ pageSequence }) => pageSequence));
    const barrier = this.pageSnapshotSequences.get(tabId) ?? 0;
    const fresh = entries.filter(({ sequence }) => {
      if (sequence <= barrier || existing.has(sequence)) return false;
      existing.add(sequence);
      return true;
    });
    this.storeConsoleEntries(tabId, [...stored, ...this.pageConsoleRows(fresh)]);
  }

  replacePageConsoleLogs(tabId: number, snapshot: PageConsoleCaptureSnapshot): void {
    if (snapshot.sequence < (this.pageSnapshotSequences.get(tabId) ?? 0)) return;
    if (snapshot.entries.length > 0) this.markPageConsoleCaptureReady(tabId);
    this.pageSnapshotSequences.set(tabId, snapshot.sequence);
    const newer = (this.consoleEntries.get(tabId) ?? []).filter(
      ({ pageSequence }) => pageSequence === undefined || pageSequence > snapshot.sequence,
    );
    this.storeConsoleEntries(tabId, [...this.pageConsoleRows(snapshot.entries), ...newer]);
  }

  private pageConsoleRows(entries: PageConsoleCaptureEntry[]): StoredConsoleEntry[] {
    return entries.map(({ sequence, level, text, timestamp }) => ({
      pageSequence: sequence,
      entry: { source: "console-api", level, text, timestamp },
    }));
  }

  markPageConsoleCaptureReady(tabId: number): void {
    this.pageCaptureTabs.add(tabId);
  }

  dispose(): void {
    this.debuggerAdapter.removeDetachListener(this.onDetach);
    this.debuggerAdapter.removeEventListener(this.onEvent);
    for (const state of this.states.values()) {
      if (state.idleTimer) clearTimeout(state.idleTimer);
      if (state.attached) void this.debuggerAdapter.detach({ tabId: state.tabId });
    }
    this.states.clear();
    this.consoleEntries.clear();
    this.pageSnapshotSequences.clear();
    this.pageCaptureTabs.clear();
    this.pendingDialogs.clear();
  }

  private async ensureAttached(tabId: number): Promise<AttachmentState> {
    const current = this.states.get(tabId);
    if (current?.detaching) {
      await current.detaching;
      return this.ensureAttached(tabId);
    }
    if (current?.attached) return current;
    const pending = this.attaching.get(tabId);
    if (pending) return pending;

    const attachment = (async () => {
      const target: CdpTarget = { tabId };
      await this.debuggerAdapter.attach(target);
      const state: AttachmentState = {
        tabId,
        attached: true,
        references: 0,
        sessions: new Map(),
        targets: new Map(),
        subscribers: new Set(),
      };
      this.states.set(tabId, state);
      try {
        await this.debuggerAdapter.sendCommand(target, "Target.setAutoAttach", {
          autoAttach: true,
          waitForDebuggerOnStart: false,
          flatten: true,
        });
        // Keep document.hasFocus() true while operating a background tab (e.g. SPA
        // editors and focus-gated submit buttons) without stealing window focus.
        await this.debuggerAdapter
          .sendCommand(target, "Emulation.setFocusEmulationEnabled", { enabled: true })
          .catch(() => undefined);
        return state;
      } catch (error) {
        state.attached = false;
        if (this.states.get(tabId) === state) this.states.delete(tabId);
        await this.debuggerAdapter.detach(target).catch(() => undefined);
        throw error;
      }
    })();
    this.attaching.set(tabId, attachment);
    try {
      return await attachment;
    } finally {
      this.attaching.delete(tabId);
    }
  }

  private storeConsoleEntries(tabId: number, entries: StoredConsoleEntry[]): void {
    this.consoleEntries.delete(tabId);
    this.consoleEntries.set(tabId, entries.slice(-500));
  }

  private send(
    state: AttachmentState,
    target: CdpTarget,
    method: ApprovedCdpMethod,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    if (!approvedMethods.has(method)) {
      return Promise.reject(new Error(`CDP method is not approved: ${method}`));
    }
    if (!state.attached) {
      const error: DomainError = domainError(
        "DEBUGGER_DETACHED",
        `CDP debugger is detached${state.reason ? `: ${state.reason}` : ""}`,
      );
      return Promise.reject(error);
    }
    return this.debuggerAdapter.sendCommand(target, method, params);
  }

  private scheduleIdleDetach(state: AttachmentState): void {
    state.idleTimer = setTimeout(() => {
      delete state.idleTimer;
      if (!state.attached || state.references > 0 || state.detaching) return;
      const detaching = this.debuggerAdapter
        .sendCommand({ tabId: state.tabId }, "Emulation.setFocusEmulationEnabled", {
          enabled: false,
        })
        .catch(() => undefined)
        .then(() => this.debuggerAdapter.detach({ tabId: state.tabId }))
        .then(() => {
          state.attached = false;
          state.reason = "idle";
          state.sessions.clear();
          state.targets.clear();
        })
        .catch(() => {
          state.reason = "idle detach failed";
        })
        .finally(() => {
          if (state.detaching === detaching) delete state.detaching;
          if (this.states.get(state.tabId) === state && state.attached && state.references === 0) {
            this.scheduleIdleDetach(state);
          }
        });
      state.detaching = detaching;
    }, this.idleTimeoutMs);
  }
}
