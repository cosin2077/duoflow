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

  it("exposes only granted Hook tools and routes callTool through the isolated broker", async () => {
    const sendMessage = vi.fn(async (message: Record<string, unknown>) => {
      if (
        message.operation === "tools.call" &&
        (message.input as { name?: string } | undefined)?.name === "get_page_text"
      ) {
        return { ok: true, value: { observation: "page text" } };
      }
      return { ok: false, error: { code: "PERMISSION_DENIED", message: "not granted" } };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const code = lifecycleHookMainWorldCode(
      `async ({ callTool, runtime }) => ({
        available: typeof runtime.tools.get_page_text,
        absent: typeof runtime.tools.get_page_snapshot,
        result: await callTool("get_page_text", { scope: "main" }),
      })`,
      event,
      "doc-tools",
      "execution-tools",
      { ...hook, allowedToolNames: ["get_page_text"] },
      { token: "runtime-tool-token", fetchToken: "fetch-token" },
    );
    const execute = new Function(`return ${code}`) as () => Promise<{
      ok: boolean;
      value: { available: string; absent: string; result: { observation: string } };
    }>;

    await expect(execute()).resolves.toMatchObject({
      ok: true,
      value: {
        available: "function",
        absent: "undefined",
        result: { observation: "page text" },
      },
    });
    expect(sendMessage).toHaveBeenCalledWith({
      type: "web-assist.lifecycle-hook.call",
      token: "runtime-tool-token",
      operation: "tools.call",
      input: { name: "get_page_text", args: { scope: "main" } },
    });
  });

  it("bridges native GM helpers, Hook state, bounded files, progress, and page waits", async () => {
    const values: Record<string, unknown> = {};
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const sendMessage = vi.fn(async (message: Record<string, unknown>) => {
      const input = message.input as Record<string, unknown>;
      if (message.operation === "storage.get") {
        const key = String(input.key);
        return { ok: true, value: key in values ? values[key] : input.fallback };
      }
      if (message.operation === "storage.set") {
        values[String(input.key)] = input.value;
        return { ok: true, value: true };
      }
      if (message.operation === "storage.delete") {
        delete values[String(input.key)];
        return { ok: true, value: true };
      }
      if (message.operation === "storage.list") return { ok: true, value: Object.keys(values) };
      if (message.operation === "tools.call") {
        const name = String(input.name);
        const args = input.args as Record<string, unknown>;
        calls.push({ name, args });
        const observation = name === "manage_cookies"
          ? { cookies: [{ name: "session", value: "secret" }], truncated: false }
          : name === "browser_tab_open"
            ? { tab: { id: 42, url: args.url } }
            : name === "file_system"
              ? { file: { path: args.path, contentType: args.contentType } }
              : { copied: true };
        return { ok: true, value: { ok: true, observation: JSON.stringify(observation) } };
      }
      return { ok: false, error: { code: "NOT_FOUND", message: "unsupported" } };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    vi.stubGlobal("document", { body: { innerText: "ready" }, querySelector: vi.fn(() => null) });
    const code = lifecycleHookMainWorldCode(
      `async ({ gm, runtime }) => {
        await gm.setClipboard("copy me");
        const cookies = await gm.cookie.list({ url: "https://page.example/path" });
        const tab = await gm.openInTab("https://other.example/");
        await runtime.state.save("cursor", { page: 2 });
        const saved = await runtime.files.save("hello", { path: "notes/result.txt" });
        const wait = await runtime.page.waitFor(() => true);
        const progress = runtime.progress.report({ message: "batch complete" });
        return { cookie: cookies[0], tabId: tab.id, state: await runtime.state.get("cursor"), file: saved.file, wait, progress };
      }`,
      event,
      "doc-runtime",
      "execution-runtime",
      { ...hook, allowedToolNames: ["copy_text", "manage_cookies", "browser_tab_open", "file_system"] },
      { token: "runtime-token", fetchToken: "fetch-token" },
    );
    const execute = new Function(`return ${code}`) as () => Promise<{
      ok: boolean;
      value: {
        cookie: { name: string };
        tabId: number;
        state: { page: number };
        file: { path: string };
        wait: { matched: boolean };
        progress: { ok: boolean };
      };
    }>;

    await expect(execute()).resolves.toMatchObject({
      ok: true,
      value: {
        cookie: { name: "session" },
        tabId: 42,
        state: { page: 2 },
        file: { path: "notes/result.txt" },
        wait: { matched: true },
        progress: { ok: true },
      },
    });
    expect(calls.map(({ name }) => name)).toEqual([
      "copy_text",
      "manage_cookies",
      "browser_tab_open",
      "file_system",
    ]);
    expect(calls[1]?.args).toMatchObject({ action: "list", domain: "page.example", reveal: true });
    expect(calls[3]?.args).toMatchObject({
      action: "write",
      path: "notes/result.txt",
      contentType: "text/plain",
      contentBase64: "aGVsbG8=",
    });
    expect(values["__runtime_state__:cursor"]).toEqual({ page: 2 });
  });

  it("allows a binary FileSystem write larger than the ordinary tool argument limit", async () => {
    let captured: Record<string, unknown> | undefined;
    const sendMessage = vi.fn(async (message: Record<string, unknown>) => {
      if (message.operation === "tools.call") {
        const input = message.input as { args: Record<string, unknown> };
        captured = input.args;
        return { ok: true, value: { ok: true, observation: "saved" } };
      }
      return { ok: false, error: { code: "NOT_FOUND", message: "unsupported" } };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const execute = new Function(
      `return ${lifecycleHookMainWorldCode(
        `async ({ runtime }) => runtime.files.save(new Uint8Array(20 * 1024), { path: "payload.bin" })`,
        event,
        "doc-binary-file",
        "execution-binary-file",
        { ...hook, allowedToolNames: ["file_system"] },
        { token: "binary-runtime-token", fetchToken: "fetch-token" },
      )}`,
    ) as () => Promise<{ ok: boolean; value: string }>;

    await expect(execute()).resolves.toMatchObject({ ok: true, value: "saved" });
    expect(captured?.action).toBe("write");
    expect(captured?.contentBase64).toHaveProperty("length", 4 * Math.ceil((20 * 1024) / 3));
  });

  it("forwards GM XMLHttpRequest abort to the per-request extension fetch broker", async () => {
    let requestId = "";
    let resolveFetch: ((value: unknown) => void) | undefined;
    const sendMessage = vi.fn((message: Record<string, unknown>) => {
      if (message.type === "web-assist.custom-tool.fetch") {
        requestId = String(message.requestId);
        return new Promise((resolve) => {
          resolveFetch = resolve;
        });
      }
      if (message.type === "web-assist.custom-tool.fetch.cancel") {
        resolveFetch?.({
          ok: false,
          error: { code: "ABORTED", message: "request aborted" },
        });
        return Promise.resolve({ ok: true });
      }
      return Promise.resolve({ ok: false, error: { code: "NOT_FOUND", message: "unsupported" } });
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const execute = new Function(
      `return ${lifecycleHookMainWorldCode(
        `async ({ gm }) => {
          const request = gm.xmlHttpRequest({ url: "https://api.example/data" });
          request.abort();
          try { await request; } catch {}
          return { aborted: true };
        }`,
        event,
        "doc-xhr-abort",
        "execution-xhr-abort",
        hook,
        { token: "xhr-runtime-token", fetchToken: "xhr-fetch-token" },
      )}`,
    ) as () => Promise<{ ok: boolean; value: { aborted: boolean } }>;

    await expect(execute()).resolves.toMatchObject({ ok: true, value: { aborted: true } });
    expect(requestId).not.toBe("");
    expect(sendMessage).toHaveBeenCalledWith({
      type: "web-assist.custom-tool.fetch.cancel",
      token: "xhr-fetch-token",
      requestId,
    });
  });

  it("validates streamed response metadata and content before writing to FileSystem", async () => {
    const captured: Array<Record<string, unknown>> = [];
    const sendMessage = vi.fn(async (message: Record<string, unknown>) => {
      if (message.operation === "tools.call") {
        captured.push((message.input as { args: Record<string, unknown> }).args);
        return { ok: true, value: { ok: true, observation: "saved" } };
      }
      return { ok: false, error: { code: "NOT_FOUND", message: "unsupported" } };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const code = lifecycleHookMainWorldCode(
      `async ({ runtime }) => {
        const body = new TextEncoder().encode('{"ok":true}');
        const digest = await crypto.subtle.digest("SHA-256", body);
        const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
        const response = new Response(body, { headers: { "content-length": String(body.byteLength), "content-type": "application/json" } });
        const saved = await runtime.files.save(response, {
          path: "api/result.json",
          operationId: "stable-result-write",
          validate: { httpOk: true, contentLength: true, format: "json", sha256 },
        });
        let invalidJsonRejected = false;
        try {
          await runtime.files.save(new Response("not-json", { headers: { "content-type": "application/json" } }), {
            path: "api/bad.json",
            validate: { format: "json" },
          });
        } catch { invalidJsonRejected = true; }
        let httpRejected = false;
        try {
          await runtime.files.save(new Response("missing", { status: 404 }), {
            path: "api/missing.json",
            validate: { httpOk: true },
          });
        } catch { httpRejected = true; }
        return { saved: Boolean(saved), invalidJsonRejected, httpRejected };
      }`,
      event,
      "doc-file-validation",
      "execution-file-validation",
      { ...hook, allowedToolNames: ["file_system"] },
      { token: "file-validation-token", fetchToken: "fetch-token" },
    );
    const execute = new Function(`return ${code}`) as () => Promise<{
      ok: boolean;
      value: { saved: boolean; invalidJsonRejected: boolean; httpRejected: boolean };
    }>;

    await expect(execute()).resolves.toMatchObject({
      ok: true,
      value: { saved: true, invalidJsonRejected: true, httpRejected: true },
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      path: "api/result.json",
      operationId: "stable-result-write",
      mode: "create",
      contentType: "application/json",
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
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
