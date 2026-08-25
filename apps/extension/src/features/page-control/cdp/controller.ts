import { type DomainError, domainError } from "@web-assist/contracts";

import type {
  CdpDebuggerAdapter,
  CdpDebuggerEventListener,
  CdpDetachListener,
  CdpTarget,
} from "./client";
import { parseAttachedTarget } from "./targets";

export type ApprovedCdpMethod =
  | "Accessibility.getFullAXTree"
  | "Console.enable"
  | "DOMSnapshot.captureSnapshot"
  | "Input.dispatchKeyEvent"
  | "Input.dispatchMouseEvent"
  | "Network.enable"
  | "Page.captureScreenshot"
  | "Page.getLayoutMetrics"
  | "Performance.getMetrics"
  | "Target.setAutoAttach";

const approvedMethods = new Set<ApprovedCdpMethod>([
  "Accessibility.getFullAXTree",
  "Console.enable",
  "DOMSnapshot.captureSnapshot",
  "Input.dispatchKeyEvent",
  "Input.dispatchMouseEvent",
  "Network.enable",
  "Page.captureScreenshot",
  "Page.getLayoutMetrics",
  "Performance.getMetrics",
  "Target.setAutoAttach",
]);

interface AttachmentState {
  tabId: number;
  attached: boolean;
  references: number;
  reason?: string;
  idleTimer?: ReturnType<typeof setTimeout>;
  sessions: Map<string, string>;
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
  return {
    source: value.source.slice(0, 100),
    level: value.level.slice(0, 100),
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
  release(): void;
}

export class CdpPageController {
  private readonly states = new Map<number, AttachmentState>();
  private readonly attaching = new Map<number, Promise<AttachmentState>>();
  private readonly consoleEntries = new Map<number, PageConsoleEntry[]>();
  private readonly onDetach: CdpDetachListener = (source, reason) => {
    const state = source.tabId === undefined ? undefined : this.states.get(source.tabId);
    if (!state) return;
    if (state.idleTimer) clearTimeout(state.idleTimer);
    state.attached = false;
    state.references = 0;
    state.reason = reason;
    state.sessions.clear();
  };
  private readonly onEvent: CdpDebuggerEventListener = (source, method, params) => {
    if (source.tabId === undefined) return;
    if (method === "Console.messageAdded") {
      const entry = parseConsoleMessage(params);
      if (!entry) return;
      const entries = this.consoleEntries.get(source.tabId) ?? [];
      entries.push(entry);
      this.consoleEntries.set(source.tabId, entries.slice(-500));
      return;
    }
    if (method === "Target.attachedToTarget") {
      const attached = parseAttachedTarget(params);
      const state = this.states.get(source.tabId);
      if (attached && state) state.sessions.set(attached.targetId, attached.sessionId);
    }
  };

  constructor(
    private readonly debuggerAdapter: CdpDebuggerAdapter,
    private readonly idleTimeoutMs = 15_000,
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

  consoleLogs(
    tabId: number,
    options: { level?: string; limit: number; clear?: boolean },
  ): PageConsoleEntry[] {
    if (options.clear) {
      this.consoleEntries.delete(tabId);
      return [];
    }
    const entries = this.consoleEntries.get(tabId) ?? [];
    const filtered = options.level
      ? entries.filter(({ level }) => level === options.level)
      : entries;
    return filtered.slice(-Math.min(Math.max(options.limit, 1), 500));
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
  }

  private async ensureAttached(tabId: number): Promise<AttachmentState> {
    const current = this.states.get(tabId);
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
      };
      this.states.set(tabId, state);
      await this.debuggerAdapter.sendCommand(target, "Target.setAutoAttach", {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
      });
      return state;
    })();
    this.attaching.set(tabId, attachment);
    try {
      return await attachment;
    } finally {
      this.attaching.delete(tabId);
    }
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
      if (!state.attached || state.references > 0) return;
      void this.debuggerAdapter.detach({ tabId: state.tabId }).then(() => {
        state.attached = false;
        state.reason = "idle";
        state.sessions.clear();
      });
    }, this.idleTimeoutMs);
  }
}
