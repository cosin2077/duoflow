import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION,
  LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION_RESULT,
  LIFECYCLE_HOOK_TOOL_APPROVAL_DISMISS,
  LIFECYCLE_HOOK_TOOL_APPROVAL_PORT,
  LIFECYCLE_HOOK_TOOL_APPROVAL_PREFIX,
  LIFECYCLE_HOOK_TOOL_APPROVAL_REQUEST,
  LifecycleHookToolApproval,
  summarizeLifecycleHookToolApprovalArguments,
  type LifecycleHookToolApprovalPort,
  type LifecycleHookToolApprovalTarget,
} from "./lifecycle-hook-tool-approval";

interface Sender {
  id: string;
  tab: { id: number };
  frameId: number;
  documentId: string;
}

const target: LifecycleHookToolApprovalTarget = {
  tabId: 17,
  frameId: 0,
  documentId: "document-17",
};

function createPort(sender: Sender) {
  const messages = new Set<(value: unknown) => void>();
  const disconnects = new Set<(value: LifecycleHookToolApprovalPort) => void>();
  const postMessage = vi.fn((value: unknown) => {
    for (const listener of messages) listener(value);
  });
  const port: LifecycleHookToolApprovalPort = {
    name: LIFECYCLE_HOOK_TOOL_APPROVAL_PORT,
    sender,
    postMessage,
    disconnect: vi.fn(() => undefined),
    onMessage: {
      addListener: (listener) => messages.add(listener),
      removeListener: (listener) => messages.delete(listener),
    },
    onDisconnect: {
      addListener: (listener) => disconnects.add(listener),
      removeListener: (listener) => disconnects.delete(listener),
    },
  };
  return {
    port,
    postMessage,
    emit(message: unknown) {
      for (const listener of messages) listener(message);
    },
    disconnect() {
      for (const listener of disconnects) listener(port);
    },
  };
}

const sender: Sender = {
  id: "extension-id",
  tab: { id: target.tabId },
  frameId: target.frameId,
  documentId: target.documentId,
};

function createApproval(portSender = sender) {
  const approval = new LifecycleHookToolApproval("extension-id");
  const port = createPort(portSender);
  approval.connect(port.port);
  return { approval, ...port };
}

function request(signal = new AbortController().signal, args: Record<string, unknown> = {}) {
  return {
    hookId: "hook_fixture",
    hookName: "读取页面",
    toolName: "get_page_text",
    toolDescription: "读取当前页面正文",
    origin: "https://example.test",
    arguments: args,
    target,
    signal,
  };
}

function approvalRequestId(postMessage: ReturnType<typeof vi.fn>): string {
  const message = postMessage.mock.calls[0]?.[0] as { type: string; requestId: string } | undefined;
  return message?.type === LIFECYCLE_HOOK_TOOL_APPROVAL_REQUEST ? message.requestId : "";
}

afterEach(() => vi.useRealTimers());

describe("LifecycleHookToolApproval", () => {
  it("summarizes binary writes by exact byte length and SHA-256 without exposing their body", async () => {
    await expect(
      summarizeLifecycleHookToolApprovalArguments("file_system", {
        action: "write",
        path: "notes/hello.txt",
        contentBase64: "aGVsbG8=",
        contentType: "text/plain",
      }),
    ).resolves.toEqual({
      action: "write",
      path: "notes/hello.txt",
      contentType: "text/plain",
      binaryContent: {
        encoding: "base64",
        byteLength: 5,
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
      },
    });
    await expect(
      summarizeLifecycleHookToolApprovalArguments("file_system", {
        action: "write",
        path: "bad.bin",
        contentBase64: "not base64",
      }),
    ).rejects.toThrow("标准 Base64");
  });

  it("sends a cloned prompt over the target document Port and consumes a decision once", async () => {
    const { approval, emit, postMessage } = createApproval();
    const args = { scope: "main", selector: "article" };
    const pending = approval.request(request(undefined, args));
    const id = approvalRequestId(postMessage);
    const delivered = postMessage.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(id).toMatch(new RegExp(`^${LIFECYCLE_HOOK_TOOL_APPROVAL_PREFIX}`));
    expect(delivered).toMatchObject({
      hookName: "读取页面",
      origin: "https://example.test",
      arguments: args,
    });
    expect(delivered).not.toHaveProperty("hookId");

    emit({ type: LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION, requestId: id, approved: true });
    await expect(pending).resolves.toBe(true);
    expect(postMessage).toHaveBeenCalledWith({
      type: LIFECYCLE_HOOK_TOOL_APPROVAL_DISMISS,
      requestId: id,
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION_RESULT,
      requestId: id,
      accepted: true,
    });
  });

  it("rejects calls when no target Port is connected", async () => {
    const approval = new LifecycleHookToolApproval("extension-id");
    await expect(approval.request(request())).resolves.toBe(false);
  });

  it("accepts a decision only from the requesting frame and document", async () => {
    const { approval, emit, postMessage } = createApproval();
    const otherFrame = createPort({ ...sender, frameId: 4 });
    approval.connect(otherFrame.port);
    const pending = approval.request(request());
    const id = approvalRequestId(postMessage);

    otherFrame.emit({ type: LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION, requestId: id, approved: true });
    expect(otherFrame.postMessage).toHaveBeenCalledWith({
      type: LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION_RESULT,
      requestId: id,
      accepted: false,
    });
    emit({ type: LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION, requestId: id, approved: true });
    await expect(pending).resolves.toBe(true);
  });

  it("cancels on Hook revocation and denies already-aborted or oversized calls", async () => {
    const { approval, port } = createApproval();
    const controller = new AbortController();
    const pending = approval.request(request(controller.signal));
    controller.abort();
    await expect(pending).resolves.toBe(false);

    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    await expect(approval.request(request(alreadyAborted.signal))).resolves.toBe(false);
    await expect(
      approval.request(request(new AbortController().signal, { selector: "x".repeat(17 * 1024) })),
    ).rejects.toThrow("超过用户确认窗口上限");
    expect(port.postMessage).toHaveBeenCalledTimes(2);
  });

  it("denies an unanswered request at the confirmation deadline", async () => {
    vi.useFakeTimers();
    const { approval, postMessage } = createApproval();
    const pending = approval.request(request());
    await vi.runOnlyPendingTimersAsync();
    await expect(pending).resolves.toBe(false);
    expect(postMessage.mock.calls[0]?.[0]).toMatchObject({
      type: LIFECYCLE_HOOK_TOOL_APPROVAL_REQUEST,
    });
  });
});
