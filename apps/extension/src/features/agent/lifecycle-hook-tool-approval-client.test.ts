import { describe, expect, it, vi } from "vitest";
import {
  LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION,
  LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION_RESULT,
  LIFECYCLE_HOOK_TOOL_APPROVAL_REQUEST,
  type LifecycleHookToolApprovalRequestMessage,
} from "./lifecycle-hook-tool-approval";
import {
  ChromeLifecycleHookToolApprovalSource,
  type LifecycleHookToolApprovalClientPort,
} from "./lifecycle-hook-tool-approval-client";

const request: LifecycleHookToolApprovalRequestMessage = {
  type: LIFECYCLE_HOOK_TOOL_APPROVAL_REQUEST,
  requestId: "lifecycle-hook-tool-approval:request-1",
  hookName: "读取页面",
  toolName: "get_page_text",
  toolDescription: "读取当前页面正文",
  origin: "https://example.test",
  arguments: { scope: "main" },
};

function createPort() {
  const listeners = new Set<(message: unknown) => void>();
  const postMessage = vi.fn((_message: unknown) => undefined);
  const port: LifecycleHookToolApprovalClientPort = {
    postMessage,
    disconnect: vi.fn(),
    onMessage: {
      addListener: (listener) => listeners.add(listener),
      removeListener: (listener) => listeners.delete(listener),
    },
  };
  return {
    port,
    postMessage,
    emit(message: unknown) {
      for (const listener of listeners) listener(message);
    },
  };
}

describe("ChromeLifecycleHookToolApprovalSource", () => {
  it("keeps prompts received before overlay subscription and dismisses them", () => {
    const channel = createPort();
    const source = new ChromeLifecycleHookToolApprovalSource(channel.port);
    channel.emit(request);

    const observed: LifecycleHookToolApprovalRequestMessage[][] = [];
    source.subscribe((requests) => observed.push(requests));
    expect(observed).toEqual([[request]]);

    channel.emit({
      type: "web-assist.lifecycle-hook-tool-approval.dismiss",
      requestId: request.requestId,
    });
    expect(observed.at(-1)).toEqual([]);
    source.dispose();
    expect(channel.port.disconnect).toHaveBeenCalledOnce();
  });

  it("sends a one-call decision over the established Port and waits for its result", async () => {
    const channel = createPort();
    const source = new ChromeLifecycleHookToolApprovalSource(channel.port);
    channel.emit(request);
    const observed: LifecycleHookToolApprovalRequestMessage[][] = [];
    source.subscribe((requests) => observed.push(requests));

    const decision = source.decide(request.requestId, true);
    expect(channel.postMessage).toHaveBeenCalledWith({
      type: LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION,
      requestId: request.requestId,
      approved: true,
    });
    channel.emit({
      type: LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION_RESULT,
      requestId: request.requestId,
      accepted: true,
    });
    await expect(decision).resolves.toBe(true);
    expect(observed.at(-1)).toEqual([]);
    source.dispose();
  });
});
