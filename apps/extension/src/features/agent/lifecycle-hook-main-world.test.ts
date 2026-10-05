import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LIFECYCLE_HOOK_EXECUTION_REGISTRY,
  type LifecycleHookExecutionEvent,
  type LifecycleHookMainWorldDescriptor,
  lifecycleHookMainWorldCode,
} from "./lifecycle-hook-main-world";
import { loadLifecycleHookStaticResources } from "./lifecycle-hook-resources";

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

function createFileStreamHarness() {
  const stages = new Map<string, Uint8Array[]>();
  const chunks: Array<{ streamId: string; sequence: number; bytes: Uint8Array }> = [];
  const completed: Array<{ streamId: string; content: Uint8Array }> = [];
  const handle = async (message: Record<string, unknown>) => {
    const input = message.input as Record<string, unknown> | undefined;
    if (message.operation === "files.stage.begin") {
      const streamId = String(input?.streamId || crypto.randomUUID());
      stages.set(streamId, []);
      return { ok: true, value: { streamId, chunkBytes: 256 * 1024 } };
    }
    if (message.operation === "files.stage.chunk" && input) {
      const streamId = String(input.streamId);
      const binary = atob(String(input.contentBase64));
      const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      stages.get(streamId)?.push(bytes);
      chunks.push({ streamId, sequence: Number(input.sequence), bytes });
      return { ok: true, value: { byteLength: bytes.byteLength } };
    }
    if (message.operation === "files.stage.finish" && input) {
      const streamId = String(input.streamId);
      const parts = stages.get(streamId) || [];
      const byteLength = parts.reduce((total, bytes) => total + bytes.byteLength, 0);
      const content = new Uint8Array(byteLength);
      let offset = 0;
      for (const part of parts) {
        content.set(part, offset);
        offset += part.byteLength;
      }
      completed.push({ streamId, content });
      const digest = await crypto.subtle.digest("SHA-256", content);
      const sha256 = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      return { ok: true, value: { streamId, byteLength, sha256 } };
    }
    if (message.operation === "files.stage.abort" && input) {
      stages.delete(String(input.streamId));
      return { ok: true, value: { aborted: true } };
    }
    if (message.operation === "tools.call" && input) {
      const args = input.args as Record<string, unknown> | undefined;
      if (typeof args?.contentStreamId === "string") stages.delete(args.contentStreamId);
    }
    return undefined;
  };
  return { handle, chunks, completed, stages };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("callable script adapter", () => {
  it("passes JSON args separately from the existing runtime and returns the callable runtime kind", async () => {
    const code = lifecycleHookMainWorldCode(
      "async (args, context) => ({jobId:args.jobId,kind:context.runtime.kind,aborted:context.signal.aborted})",
      event,
      "document-callable",
      "execution-callable",
      { ...hook, type: "callable", triggers: [] },
      undefined,
      undefined,
      { jobId: "job-1" },
    );
    const result = await new Function(`return ${code}`)();
    expect(result).toMatchObject({
      ok: true,
      value: { jobId: "job-1", kind: "web-assist-callable-script", aborted: false },
    });
    expect(Reflect.get(window, LIFECYCLE_HOOK_EXECUTION_REGISTRY)).toBeUndefined();
  });
});

describe("lifecycle Hook execution adapter", () => {
  it("exposes the bundled upstream resource synchronously without adding a page global", async () => {
    const packagedAsset = await readFile(
      resolve(process.cwd(), "public/vendor/html2canvas-pro-2.3.9.min.js"),
    );
    const resourceText = await loadLifecycleHookStaticResources({
      getURL: (path) => path,
      fetchResource: async () => new Response(new Uint8Array(packagedAsset)),
    });
    const source = resourceText.html2canvasPro;
    expect(source).toBeDefined();
    await expect(
      loadLifecycleHookStaticResources({
        getURL: (path) => path,
        fetchResource: async () =>
          new Response(`${source?.slice(0, 1) === "x" ? "y" : "x"}${source?.slice(1)}`),
      }),
    ).rejects.toThrow("SHA-256 校验失败");
    const execute = new Function(
      `return ${lifecycleHookMainWorldCode(
        `async ({ gm, runtime }) => {
          const legacy = GM_getResourceText("html2canvasPro");
          return {
            length: legacy.length,
            sameRuntimeResource: runtime.gm.getResourceText("html2canvasPro") === legacy,
            sameDirectResource: gm.getResourceText("html2canvasPro") === legacy,
            unavailableAsPageGlobal: typeof globalThis.GM_getResourceText === "undefined",
            available: runtime.capabilities.includes("resources"),
          };
        }`,
        event,
        "doc-resource",
        "execution-resource",
        hook,
        undefined,
        source,
      )}`,
    ) as () => Promise<{
      ok: boolean;
      value: {
        length: number;
        sameRuntimeResource: boolean;
        sameDirectResource: boolean;
        unavailableAsPageGlobal: boolean;
        available: boolean;
      };
    }>;

    await expect(execute()).resolves.toMatchObject({
      ok: true,
      value: {
        length: source?.length,
        sameRuntimeResource: true,
        sameDirectResource: true,
        unavailableAsPageGlobal: true,
        available: true,
      },
    });
    expect(
      new TextEncoder().encode(
        lifecycleHookMainWorldCode(
          `async () => undefined`,
          event,
          "doc-resource-size",
          "execution-resource-size",
          hook,
          undefined,
          source,
        ),
      ).byteLength,
    ).toBeLessThan(300 * 1024);

    const unknownResource = new Function(
      `return ${lifecycleHookMainWorldCode(
        `async () => GM_getResourceText("unknown")`,
        event,
        "doc-resource-unknown",
        "execution-resource-unknown",
        hook,
        undefined,
        source,
      )}`,
    ) as () => Promise<{ ok: boolean; error: { message: string } }>;
    await expect(unknownResource()).resolves.toMatchObject({
      ok: false,
      error: { message: "Unsupported GM_getResourceText resource: unknown" },
    });
  });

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

  it("watches Hook storage changes and reports whether the write came from another execution", async () => {
    const values: Record<string, unknown> = {};
    const sources: Record<string, string> = {};
    const sendMessage = vi.fn(async (message: Record<string, unknown>) => {
      const input = message.input as Record<string, unknown>;
      const key = String(input.key);
      if (message.operation === "storage.get") {
        return { ok: true, value: key in values ? values[key] : input.fallback };
      }
      if (message.operation === "storage.set") {
        values[key] = input.value;
        sources[key] = String(message.token);
        return { ok: true, value: true };
      }
      if (message.operation === "storage.snapshot") {
        return {
          ok: true,
          value: {
            exists: key in values,
            value: values[key],
            sourceToken: sources[key],
          },
        };
      }
      return { ok: true, value: true };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const code = lifecycleHookMainWorldCode(
      `async ({ gm, runtime }) => {
        await gm.setValue("cursor", { page: 1 });
        const change = await new Promise((resolve) => {
          const listenerId = gm.storage.watch("cursor", (key, oldValue, newValue, remote) => {
            gm.storage.unwatch(listenerId);
            resolve({ key, oldValue, newValue, remote });
          }, { intervalMs: 100 });
          setTimeout(() => gm.setValue("cursor", { page: 2 }), 25);
        });
        return {
          change,
          hasAddListener: typeof gm.addValueChangeListener,
          hasRemoveListener: typeof gm.removeValueChangeListener,
          runtimeStorageWatch: typeof runtime.storage.watch,
        };
      }`,
      event,
      "doc-storage-watch",
      "execution-storage-watch",
      hook,
      { token: "watch-token", fetchToken: "fetch-token" },
    );
    const execute = new Function(`return ${code}`) as () => Promise<{
      ok: boolean;
      value: {
        change: {
          key: string;
          oldValue: { page: number };
          newValue: { page: number };
          remote: boolean;
        };
        hasAddListener: string;
        hasRemoveListener: string;
        runtimeStorageWatch: string;
      };
    }>;

    await expect(execute()).resolves.toMatchObject({
      ok: true,
      value: {
        change: {
          key: "cursor",
          oldValue: { page: 1 },
          newValue: { page: 2 },
          remote: false,
        },
        hasAddListener: "function",
        hasRemoveListener: "function",
        runtimeStorageWatch: "function",
      },
    });
  });

  it("delivers native storage change events without waiting for the snapshot fallback interval", async () => {
    const values: Record<string, unknown> = { cursor: { page: 1 } };
    const sources: Record<string, string> = { cursor: "watch-token" };
    const messageListeners = new Set<(message: unknown) => void>();
    const disconnectListeners = new Set<() => void>();
    let subscribed = false;
    const emit = (message: unknown) => {
      for (const listener of messageListeners) listener(message);
    };
    const port = {
      onMessage: {
        addListener: (listener: (message: unknown) => void) => messageListeners.add(listener),
        removeListener: (listener: (message: unknown) => void) => messageListeners.delete(listener),
      },
      onDisconnect: {
        addListener: (listener: () => void) => disconnectListeners.add(listener),
        removeListener: (listener: () => void) => disconnectListeners.delete(listener),
      },
      postMessage(message: Record<string, unknown>) {
        if (message.type === "watch") {
          subscribed = true;
          queueMicrotask(() =>
            emit({
              type: "snapshot",
              watcherId: message.watcherId,
              exists: true,
              value: values.cursor,
              sourceToken: sources.cursor,
            }),
          );
        }
      },
      disconnect() {
        for (const listener of disconnectListeners) listener();
      },
    };
    const sendMessage = vi.fn(async (message: Record<string, unknown>) => {
      const input = message.input as Record<string, unknown>;
      if (message.operation === "storage.set") {
        const previous = values[String(input.key)];
        values[String(input.key)] = input.value;
        sources[String(input.key)] = String(message.token);
        if (subscribed) {
          queueMicrotask(() =>
            emit({
              type: "change",
              watcherId: "1",
              oldExists: true,
              oldValue: previous,
              newExists: true,
              newValue: input.value,
              sourceToken: sources[String(input.key)],
            }),
          );
        }
        return { ok: true, value: true };
      }
      if (message.operation === "storage.snapshot") {
        return {
          ok: true,
          value: { exists: true, value: values.cursor, sourceToken: sources.cursor },
        };
      }
      return { ok: true, value: true };
    });
    const connect = vi.fn(() => port);
    vi.stubGlobal("chrome", { runtime: { sendMessage, connect } });
    const code = lifecycleHookMainWorldCode(
      `async ({ gm }) => {
        const change = await new Promise((resolve) => {
          const listenerId = gm.storage.watch("cursor", (key, oldValue, newValue, remote) => {
            gm.storage.unwatch(listenerId);
            resolve({ key, oldValue, newValue, remote });
          }, { intervalMs: 1000 });
          setTimeout(() => gm.setValue("cursor", { page: 2 }), 20);
        });
        return change;
      }`,
      event,
      "doc-storage-watch-events",
      "execution-storage-watch-events",
      hook,
      { token: "watch-token", fetchToken: "fetch-token" },
    );
    const execute = new Function(`return ${code}`) as () => Promise<{
      ok: boolean;
      value: {
        key: string;
        oldValue: { page: number };
        newValue: { page: number };
        remote: boolean;
      };
    }>;

    await expect(execute()).resolves.toMatchObject({
      ok: true,
      value: {
        key: "cursor",
        oldValue: { page: 1 },
        newValue: { page: 2 },
        remote: false,
      },
    });
    expect(connect).toHaveBeenCalledWith({
      name: "web-assist.lifecycle-hook-storage-watch",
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
    const fileStreams = createFileStreamHarness();
    const sendMessage = vi.fn(async (message: Record<string, unknown>) => {
      const fileReply = await fileStreams.handle(message);
      if (fileReply !== undefined) return fileReply;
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
      if (message.operation === "state.save") {
        values[`state:${String(input.name)}`] = input.value;
        return { ok: true, value: { ok: true, name: input.name } };
      }
      if (message.operation === "state.get") {
        return { ok: true, value: values[`state:${String(input.name)}`] };
      }
      if (message.operation === "state.load") {
        if (input.name === undefined || input.name === "") {
          const entries = Object.entries(values).filter(([key]) => key.startsWith("state:"));
          const stateValues = Object.fromEntries(
            entries.map(([key, value]) => [key.slice(6), value]),
          );
          return {
            ok: true,
            value: {
              ok: true,
              found: entries.length > 0,
              keys: Object.keys(stateValues),
              values: stateValues,
            },
          };
        }
        const key = `state:${String(input.name)}`;
        return {
          ok: true,
          value:
            key in values
              ? { ok: true, found: true, name: input.name, value: values[key] }
              : { ok: true, found: false, name: input.name },
        };
      }
      if (message.operation === "state.keys") {
        return {
          ok: true,
          value: Object.keys(values)
            .filter((key) => key.startsWith("state:"))
            .map((key) => key.slice(6)),
        };
      }
      if (message.operation === "state.clear") {
        const key = `state:${String(input.name)}`;
        const cleared = key in values ? 1 : 0;
        delete values[key];
        return { ok: true, value: { ok: true, cleared } };
      }
      if (message.operation === "tools.call") {
        const name = String(input.name);
        const args = input.args as Record<string, unknown>;
        calls.push({ name, args });
        const observation =
          name === "manage_cookies"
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
        const stateSave = await runtime.state.save("cursor", { page: 2 });
        const stateLoad = await runtime.state.load("cursor");
        const stateSnapshot = await runtime.state.load();
        const stateKeys = await runtime.state.keys();
        const saved = await runtime.files.save("hello", { path: "notes/result.txt" });
        const wait = await runtime.page.waitFor(() => true);
        const progress = runtime.progress.report({ message: "batch complete" });
        return { cookie: cookies[0], tabId: tab.id, stateSave, stateLoad, stateSnapshot, stateKeys, state: await runtime.state.get("cursor"), file: saved.file, wait, progress };
      }`,
      event,
      "doc-runtime",
      "execution-runtime",
      {
        ...hook,
        allowedToolNames: ["copy_text", "manage_cookies", "browser_tab_open", "file_system"],
      },
      { token: "runtime-token", fetchToken: "fetch-token" },
    );
    const execute = new Function(`return ${code}`) as () => Promise<{
      ok: boolean;
      value: {
        cookie: { name: string };
        tabId: number;
        stateSave: { ok: boolean; name: string };
        stateLoad: { found: boolean; value: { page: number } };
        stateSnapshot: { found: boolean; keys: string[]; values: Record<string, unknown> };
        stateKeys: string[];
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
        stateSave: { ok: true, name: "cursor" },
        stateLoad: { found: true, value: { page: 2 } },
        stateSnapshot: { found: true, keys: ["cursor"], values: { cursor: { page: 2 } } },
        stateKeys: ["cursor"],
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
      operationId: expect.any(String),
      contentType: "text/plain",
      contentStreamByteLength: 5,
      contentStreamSha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    });
    expect(calls[3]?.args).not.toHaveProperty("contentBase64");
    expect(fileStreams.chunks.map(({ sequence, bytes }) => [sequence, ...bytes])).toEqual([
      [0, 104, 101, 108, 108, 111],
    ]);
    expect(values["state:cursor"]).toEqual({ page: 2 });
  });

  it("allows a binary FileSystem write larger than the ordinary tool argument limit", async () => {
    let captured: Record<string, unknown> | undefined;
    const fileStreams = createFileStreamHarness();
    const sendMessage = vi.fn(async (message: Record<string, unknown>) => {
      const fileReply = await fileStreams.handle(message);
      if (fileReply !== undefined) return fileReply;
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
    expect(captured?.contentStreamByteLength).toBe(20 * 1024);
    expect(captured?.contentStreamSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(captured).not.toHaveProperty("contentBase64");
    expect(fileStreams.chunks).toHaveLength(1);
    expect(fileStreams.chunks[0]?.bytes.byteLength).toBe(20 * 1024);
  });

  it("rejects invalid write modes before consuming or staging a stream", async () => {
    const operations: string[] = [];
    let iteratorStarts = 0;
    const stream = {
      async *[Symbol.asyncIterator]() {
        iteratorStarts += 1;
        yield new Uint8Array([1, 2, 3]);
      },
    };
    const sendMessage = vi.fn(async (message: Record<string, unknown>) => {
      operations.push(String(message.operation));
      return { ok: true, value: { ok: true, observation: "saved" } };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const execute = new Function(
      "stream",
      `return ${lifecycleHookMainWorldCode(
        `async ({ runtime }) => {
          const errors = [];
          for (const options of [{ mode: "append" }, { mode: "replace" }]) {
            try {
              await runtime.files.writeStream({ stream, path: "payload.bin", ...options });
              errors.push(false);
            } catch {
              errors.push(true);
            }
          }
          return errors;
        }`,
        event,
        "doc-invalid-file-mode",
        "execution-invalid-file-mode",
        { ...hook, allowedToolNames: ["file_system"] },
        { token: "invalid-mode-token", fetchToken: "fetch-token" },
      )}`,
    ) as (stream: AsyncIterable<Uint8Array>) => Promise<{ ok: boolean; value: boolean[] }>;

    await expect(execute(stream)).resolves.toMatchObject({ ok: true, value: [true, true] });
    expect(iteratorStarts).toBe(0);
    expect(operations).toEqual([]);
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
    const fileStreams = createFileStreamHarness();
    const sendMessage = vi.fn(async (message: Record<string, unknown>) => {
      const fileReply = await fileStreams.handle(message);
      if (fileReply !== undefined) return fileReply;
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
        const jsonlText = '{"word":"中文"}\\r\\n{"ok":true}';
        const jsonlBytes = new TextEncoder().encode(jsonlText);
        const multibyteSplit = jsonlBytes.findIndex((byte, index) => index > 0 && (byte & 0xc0) === 0x80);
        const newlineSplit = jsonlBytes.indexOf(13) + 1;
        const chunks = [
          jsonlBytes.slice(0, multibyteSplit + 1),
          jsonlBytes.slice(multibyteSplit + 1, newlineSplit),
          jsonlBytes.slice(newlineSplit),
        ];
        const jsonl = {
          async *[Symbol.asyncIterator]() {
            for (const chunk of chunks) yield chunk;
          },
        };
        const savedJsonl = await runtime.files.writeStream({
          stream: jsonl,
          path: "api/result.jsonl",
          contentType: "application/x-ndjson",
          validate: { format: "jsonl" },
        });
        const savedVendorJson = await runtime.files.save(
          new Response('{"vendor":true}', {
            headers: { "content-type": "application/vnd.web-assist+json" },
          }),
          { path: "api/vendor.json", validate: { format: "json" } },
        );
        const savedPlainJson = await runtime.files.save('{"plain":true}', {
          path: "api/plain.json",
          validate: { format: "json" },
        });
        let invalidJsonRejected = false;
        try {
          await runtime.files.save(new Response("not-json", { headers: { "content-type": "application/json" } }), {
            path: "api/bad.json",
            validate: { format: "json" },
          });
        } catch { invalidJsonRejected = true; }
        let invalidMimeRejections = 0;
        for (const [path, contentType, body] of [
          ["api/script.js", "application/javascript", "{}"],
          ["api/document.xml", "application/xml", "<root/>"],
          ["api/script.txt", "text/javascript", "{}"],
          ["api/document.txt", "text/xml", "<root/>"],
        ]) {
          try {
            await runtime.files.save(new Response(body, { headers: { "content-type": contentType } }), {
              path,
              validate: { format: "json" },
            });
          } catch { invalidMimeRejections += 1; }
        }
        let httpRejected = false;
        try {
          await runtime.files.save(new Response("missing", { status: 404 }), {
            path: "api/missing.json",
            validate: { httpOk: true },
          });
        } catch { httpRejected = true; }
        return {
          saved: Boolean(saved),
          savedJsonl: Boolean(savedJsonl),
          savedVendorJson: Boolean(savedVendorJson),
          savedPlainJson: Boolean(savedPlainJson),
          invalidJsonRejected,
          invalidMimeRejections,
          httpRejected,
        };
      }`,
      event,
      "doc-file-validation",
      "execution-file-validation",
      { ...hook, allowedToolNames: ["file_system"] },
      { token: "file-validation-token", fetchToken: "fetch-token" },
    );
    const execute = new Function(`return ${code}`) as () => Promise<{
      ok: boolean;
      value: {
        saved: boolean;
        savedJsonl: boolean;
        savedVendorJson: boolean;
        savedPlainJson: boolean;
        invalidJsonRejected: boolean;
        invalidMimeRejections: number;
        httpRejected: boolean;
      };
    }>;

    await expect(execute()).resolves.toMatchObject({
      ok: true,
      value: {
        saved: true,
        savedJsonl: true,
        savedVendorJson: true,
        savedPlainJson: true,
        invalidJsonRejected: true,
        invalidMimeRejections: 4,
        httpRejected: true,
      },
    });
    expect(captured).toHaveLength(4);
    expect(captured[0]).toMatchObject({
      path: "api/result.json",
      operationId: "stable-result-write",
      mode: "create",
      contentType: "application/json",
    });
    expect(captured[1]).toMatchObject({
      path: "api/result.jsonl",
      contentStreamByteLength: new TextEncoder().encode('{"word":"中文"}\r\n{"ok":true}')
        .byteLength,
    });
    expect(captured[2]).toMatchObject({
      path: "api/vendor.json",
      contentType: "application/vnd.web-assist+json",
    });
    expect(captured[3]).toMatchObject({
      path: "api/plain.json",
      contentType: "text/plain",
    });
    expect(Array.from(fileStreams.completed[1]?.content ?? [])).toEqual(
      Array.from(new TextEncoder().encode('{"word":"中文"}\r\n{"ok":true}')),
    );
    const operations = sendMessage.mock.calls.map(([message]) => message.operation);
    expect(operations.filter((operation) => operation === "files.stage.begin")).toHaveLength(5);
    expect(operations.filter((operation) => operation === "files.stage.finish")).toHaveLength(4);
    expect(operations.filter((operation) => operation === "tools.call")).toHaveLength(4);
    expect(operations.at(-1)).toBe("files.stage.abort");
  });

  it("cancels a pending source reader and removes its staged FileSystem body when the Hook aborts", async () => {
    const fileStreams = createFileStreamHarness();
    const sendMessage = vi.fn(async (message: Record<string, unknown>) => {
      const reply = await fileStreams.handle(message);
      return reply ?? { ok: true, value: { ok: true, observation: "saved" } };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    let sourceCancelled = false;
    const source = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise(() => undefined);
      },
      cancel() {
        sourceCancelled = true;
      },
    });
    const code = lifecycleHookMainWorldCode(
      `async ({ runtime }) => {
        try { await runtime.files.writeStream({ stream: source, path: "cancelled.bin" }); }
        catch { return { cancelled: true }; }
        return { cancelled: false };
      }`,
      event,
      "doc-aborted-stream",
      "execution-aborted-stream",
      { ...hook, allowedToolNames: ["file_system"] },
      { token: "file-abort-token", fetchToken: "fetch-token" },
    );
    const execute = new Function("source", `return ${code}`) as (
      stream: ReadableStream<Uint8Array>,
    ) => Promise<{ ok: boolean; value: { cancelled: boolean } }>;
    const running = execute(source);
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ operation: "files.stage.begin" }),
      );
    });
    const registry = (globalThis as Record<string, unknown>)[
      LIFECYCLE_HOOK_EXECUTION_REGISTRY
    ] as Map<string, AbortController>;
    registry.get("execution-aborted-stream")?.abort(new Error("test cancellation"));

    await expect(running).resolves.toMatchObject({ ok: true, value: { cancelled: true } });
    expect(sourceCancelled).toBe(true);
    expect(fileStreams.stages.size).toBe(0);
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "files.stage.abort",
        input: expect.objectContaining({ streamId: expect.any(String) }),
      }),
    );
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
