import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type LifecycleHookExecutionEvent,
  type LifecycleHookMainWorldDescriptor,
  lifecycleHookMainWorldCode,
} from "./lifecycle-hook-main-world";

const event: LifecycleHookExecutionEvent = {
  type: "document_start",
  url: "https://page.example/",
  navigationId: 0,
};
const hook: LifecycleHookMainWorldDescriptor = {
  id: "hook_fixture",
  name: "Fixture",
  revision: 1,
  scope: { type: "global" },
  triggers: ["document_start"],
  timeoutMs: 1_000,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("lifecycle Hook execution adapter", () => {
  it("keeps MAIN world storage unavailable", async () => {
    const execute = new Function(
      `return ${lifecycleHookMainWorldCode(
        `async ({ gm, runtime }) => ({ storage: gm.storage, runtimeStorage: runtime.storage })`,
        event,
        "doc-main",
        "execution-main",
        hook,
      )}`,
    ) as () => Promise<{
      ok: boolean;
      value: { storage: unknown; runtimeStorage: unknown };
    }>;

    await expect(execute()).resolves.toMatchObject({
      ok: true,
      value: { storage: undefined, runtimeStorage: undefined },
    });
  });

  it("routes isolated storage calls through the short lived runtime token", async () => {
    const sendMessage = vi.fn(async (message: Record<string, unknown>) =>
      message.operation === "storage.get"
        ? { ok: true, value: "isolated-value" }
        : { ok: true, value: { id: "notification-1" } },
    );
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const code = lifecycleHookMainWorldCode(
      `async ({ gm, runtime }) => ({
        value: await gm.getValue("key"),
        storageAvailable: runtime.storage !== undefined,
      })`,
      event,
      "doc-isolated",
      "execution-isolated",
      hook,
      { token: "runtime-token", fetchToken: "fetch-token" },
    );
    const execute = new Function(`return ${code}`) as () => Promise<{
      ok: boolean;
      value: { value: string; storageAvailable: boolean };
    }>;

    await expect(execute()).resolves.toMatchObject({
      ok: true,
      value: { value: "isolated-value", storageAvailable: true },
    });
    expect(sendMessage).toHaveBeenCalledWith({
      type: "web-assist.lifecycle-hook.call",
      token: "runtime-token",
      operation: "storage.get",
      input: { key: "key" },
    });
  });

  it("settles a hook that ignores its abort signal when the execution deadline expires", async () => {
    const code = lifecycleHookMainWorldCode(
      `async () => new Promise((resolve) => setTimeout(resolve, 100))`,
      event,
      "doc-timeout",
      "execution-timeout",
      { ...hook, timeoutMs: 20 },
    );
    const execute = new Function(`return ${code}`) as () => Promise<{
      ok: boolean;
      error: { message: string };
    }>;

    await expect(execute()).resolves.toMatchObject({
      ok: false,
      error: { message: "生命周期 Hook 执行超时" },
    });
  });
});
