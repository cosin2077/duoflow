import { onPortDisconnect } from "../../platform/messaging/port-disconnect";
import {
  LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION,
  LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION_RESULT,
  LIFECYCLE_HOOK_TOOL_APPROVAL_DISMISS,
  LIFECYCLE_HOOK_TOOL_APPROVAL_PORT,
  LifecycleHookToolApprovalChannelMessageSchema,
  type LifecycleHookToolApprovalRequestMessage,
} from "./lifecycle-hook-tool-approval";

export interface LifecycleHookToolApprovalSource {
  subscribe(listener: (requests: LifecycleHookToolApprovalRequestMessage[]) => void): () => void;
  decide(requestId: string, approved: boolean): Promise<boolean>;
}

interface ApprovalPortEvent<T> {
  addListener(listener: (value: T) => void): void;
  removeListener(listener: (value: T) => void): void;
}

export interface LifecycleHookToolApprovalClientPort {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: ApprovalPortEvent<unknown>;
}

interface PendingDecision {
  resolve(accepted: boolean): void;
  timer: ReturnType<typeof setTimeout>;
}

/** Isolated-world confirmation client backed by a pre-established extension Port. */
export class ChromeLifecycleHookToolApprovalSource implements LifecycleHookToolApprovalSource {
  private readonly requests = new Map<string, LifecycleHookToolApprovalRequestMessage>();
  private readonly listeners = new Set<
    (requests: LifecycleHookToolApprovalRequestMessage[]) => void
  >();
  private readonly decisions = new Map<string, PendingDecision>();
  private readonly handleMessage: (message: unknown) => void;

  constructor(private readonly port: LifecycleHookToolApprovalClientPort) {
    this.handleMessage = (message) => this.receive(message);
    port.onMessage.addListener(this.handleMessage);
  }

  subscribe(listener: (requests: LifecycleHookToolApprovalRequestMessage[]) => void): () => void {
    this.listeners.add(listener);
    listener(this.currentRequests());
    return () => this.listeners.delete(listener);
  }

  decide(requestId: string, approved: boolean): Promise<boolean> {
    if (this.decisions.has(requestId)) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.decisions.delete(requestId);
        resolve(false);
      }, 5_000);
      this.decisions.set(requestId, { resolve, timer });
      try {
        this.port.postMessage({ type: LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION, requestId, approved });
      } catch {
        clearTimeout(timer);
        this.decisions.delete(requestId);
        resolve(false);
      }
    });
  }

  dispose(): void {
    this.port.onMessage.removeListener(this.handleMessage);
    this.port.disconnect();
    this.listeners.clear();
    this.requests.clear();
    for (const [requestId, pending] of this.decisions) {
      clearTimeout(pending.timer);
      pending.resolve(false);
      this.decisions.delete(requestId);
    }
  }

  private receive(message: unknown): void {
    const parsed = LifecycleHookToolApprovalChannelMessageSchema.safeParse(message);
    if (!parsed.success) return;
    const value = parsed.data;
    if (value.type === LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION_RESULT) {
      const pending = this.decisions.get(value.requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.decisions.delete(value.requestId);
      this.requests.delete(value.requestId);
      this.publish();
      pending.resolve(value.accepted);
      return;
    }
    if (value.type === LIFECYCLE_HOOK_TOOL_APPROVAL_DISMISS) {
      this.requests.delete(value.requestId);
    } else {
      this.requests.set(value.requestId, value);
    }
    this.publish();
  }

  private currentRequests(): LifecycleHookToolApprovalRequestMessage[] {
    return [...this.requests.values()];
  }

  private publish(): void {
    const current = this.currentRequests();
    for (const listener of this.listeners) listener(current);
  }
}

let installedSource: ChromeLifecycleHookToolApprovalSource | undefined;

export function createChromeLifecycleHookToolApprovalSource(): ChromeLifecycleHookToolApprovalSource {
  const port = chrome.runtime.connect({ name: LIFECYCLE_HOOK_TOOL_APPROVAL_PORT });
  const source = new ChromeLifecycleHookToolApprovalSource(port);
  // Reading lastError marks bfcache / service-worker-restart closures as handled.
  onPortDisconnect(port, () => undefined);
  return source;
}

export function installChromeLifecycleHookToolApprovalSource(): ChromeLifecycleHookToolApprovalSource {
  installedSource ??= createChromeLifecycleHookToolApprovalSource();
  return installedSource;
}

export function getChromeLifecycleHookToolApprovalSource():
  | ChromeLifecycleHookToolApprovalSource
  | undefined {
  return installedSource;
}

export function disposeChromeLifecycleHookToolApprovalSource(): void {
  installedSource?.dispose();
  installedSource = undefined;
}
