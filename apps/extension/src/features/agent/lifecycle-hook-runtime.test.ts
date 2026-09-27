import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIFECYCLE_HOOK_RUNTIME_MESSAGE,
  LifecycleHookRuntimeBroker,
} from "./lifecycle-hook-runtime";

const target = {
  tabId: 9,
  frameId: 0,
  documentId: "chrome-document-9",
  origin: "https://page.example",
};
const sender = {
  id: "extension-id",
  tab: { id: target.tabId },
  frameId: target.frameId,
  documentId: target.documentId,
  origin: target.origin,
} as chrome.runtime.MessageSender;

function call(token: string, operation: string, input: Record<string, unknown> = {}) {
  return { type: LIFECYCLE_HOOK_RUNTIME_MESSAGE, token, operation, input };
}

describe("LifecycleHookRuntimeBroker", () => {
  let values: Record<string, unknown>;
  let broker: LifecycleHookRuntimeBroker;
  const notifications = { create: vi.fn(async (id: string) => id) };
  const isHookCurrent = vi.fn(async () => true);
  const callTool = vi.fn(async (input: Record<string, unknown>) => ({ accepted: input.toolName }));

  beforeEach(() => {
    values = {};
    notifications.create.mockClear();
    callTool.mockClear();
    isHookCurrent.mockReset().mockResolvedValue(true);
    broker = new LifecycleHookRuntimeBroker({
      extensionId: "extension-id",
      iconUrl: "chrome-extension://extension-id/icons/icon-128.png",
      notifications,
      storage: {
        async get(keys) {
          if (typeof keys === "string") {
            return keys in values ? { [keys]: values[keys] } : {};
          }
          return { ...values };
        },
        async set(items) {
          values = { ...values, ...items };
        },
        async remove(keys) {
          for (const key of typeof keys === "string" ? [keys] : keys) delete values[key];
        },
      },
      isHookCurrent,
      callTool,
    });
  });

  it("isolates GM storage by hook and returns only that hook's keys", async () => {
    const first = broker.issue({ hookId: "hook_first", revision: 1, target });
    const second = broker.issue({ hookId: "hook_second", revision: 1, target });

    await expect(
      broker.handleMessage(
        call(first.token, "storage.set", { key: "value", value: "first" }),
        sender,
      ),
    ).resolves.toEqual({ ok: true, value: true });
    await expect(
      broker.handleMessage(
        call(second.token, "storage.get", { key: "value", fallback: "empty" }),
        sender,
      ),
    ).resolves.toEqual({ ok: true, value: "empty" });
    await broker.handleMessage(
      call(second.token, "storage.set", { key: "own", value: { enabled: true } }),
      sender,
    );
    await expect(broker.handleMessage(call(first.token, "storage.list"), sender)).resolves.toEqual({
      ok: true,
      value: ["value"],
    });
    await expect(
      broker.handleMessage(call(second.token, "storage.get", { key: "own" }), sender),
    ).resolves.toEqual({ ok: true, value: { enabled: true } });
  });

  it("requires the exact extension document and current Hook revision", async () => {
    const grant = broker.issue({ hookId: "hook_first", revision: 3, target });

    await expect(
      broker.handleMessage(call(grant.token, "storage.list"), {
        ...sender,
        documentId: "replaced-document",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });

    isHookCurrent.mockResolvedValueOnce(false);
    await expect(
      broker.handleMessage(call(grant.token, "storage.list"), sender),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    await expect(
      broker.handleMessage(call(grant.token, "storage.list"), sender),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
  });

  it("limits values to JSON and creates extension notifications", async () => {
    const grant = broker.issue({ hookId: "hook_first", revision: 1, target });
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    await expect(
      broker.handleMessage(
        call(grant.token, "storage.set", { key: "bad", value: circular }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    await expect(
      broker.handleMessage(
        call(grant.token, "storage.set", {
          key: `bad${String.fromCharCode(0x1f)}key`,
          value: true,
        }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    await expect(
      broker.handleMessage(
        call(grant.token, "notify", { title: "Hook", text: "Completed" }),
        sender,
      ),
    ).resolves.toMatchObject({
      ok: true,
      value: { id: expect.stringMatching(/^lifecycle-hook:/u) },
    });
    expect(notifications.create).toHaveBeenCalledWith(
      expect.stringMatching(/^lifecycle-hook:/u),
      expect.objectContaining({ title: "Hook", message: "Completed", type: "basic" }),
    );
  });

  it("revokes a capability immediately", async () => {
    const grant = broker.issue({ hookId: "hook_first", revision: 1, target });
    grant.revoke();

    await expect(
      broker.handleMessage(call(grant.token, "storage.list"), sender),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
  });

  it("exposes only explicitly granted tools and forwards the bound Hook context", async () => {
    const grant = broker.issue({
      hookId: "hook_first",
      hookName: "页面读取",
      revision: 4,
      target,
      allowedToolNames: ["get_page_text"],
    });

    await expect(
      broker.handleMessage(
        call(grant.token, "tools.call", { name: "get_page_snapshot", args: {} }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(callTool).not.toHaveBeenCalled();

    await expect(
      broker.handleMessage(
        call(grant.token, "tools.call", {
          name: "get_page_text",
          args: { scope: "main", maxChars: 1000 },
        }),
        sender,
      ),
    ).resolves.toEqual({ ok: true, value: { accepted: "get_page_text" } });
    expect(callTool).toHaveBeenCalledWith({
      hookId: "hook_first",
      hookName: "页面读取",
      revision: 4,
      toolName: "get_page_text",
      arguments: { scope: "main", maxChars: 1000 },
      target,
      signal: grant.signal,
    });
  });

  it("rejects oversized tool arguments before opening an approval request", async () => {
    const grant = broker.issue({
      hookId: "hook_first",
      revision: 1,
      target,
      allowedToolNames: ["get_page_text"],
    });

    await expect(
      broker.handleMessage(
        call(grant.token, "tools.call", {
          name: "get_page_text",
          args: { selector: "x".repeat(17 * 1024) },
        }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    expect(callTool).not.toHaveBeenCalled();
  });

  it("allows bounded FileSystem binary arguments while keeping other calls capped at 16 KiB", async () => {
    const grant = broker.issue({
      hookId: "hook_first",
      revision: 1,
      target,
      allowedToolNames: ["file_system"],
    });

    const contentBase64 = "A".repeat(20 * 1024);
    await expect(
      broker.handleMessage(
        call(grant.token, "tools.call", {
          name: "file_system",
          args: { action: "write", path: "payload.bin", contentBase64 },
        }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(callTool).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: "file_system",
        arguments: { action: "write", path: "payload.bin", contentBase64 },
      }),
    );
  });

  it("passes cancellation through to an in-flight tool call", async () => {
    const grant = broker.issue({
      hookId: "hook_first",
      revision: 1,
      target,
      allowedToolNames: ["get_page_text"],
    });
    callTool.mockImplementationOnce(
      (input) =>
        new Promise((_resolve, reject) => {
          (input.signal as AbortSignal).addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        }),
    );
    const operation = broker.handleMessage(
      call(grant.token, "tools.call", { name: "get_page_text" }),
      sender,
    );
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledOnce());

    grant.revoke();

    await expect(operation).resolves.toMatchObject({ ok: false, error: { code: "INTERNAL" } });
  });
});
