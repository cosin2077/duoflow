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

  beforeEach(() => {
    values = {};
    notifications.create.mockClear();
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
});
