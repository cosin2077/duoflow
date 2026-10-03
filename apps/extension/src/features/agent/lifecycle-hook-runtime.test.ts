import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { ConversationStateStore } from "./conversation-state";
import {
  LIFECYCLE_HOOK_RUNTIME_MESSAGE,
  LifecycleHookRuntimeBroker,
} from "./lifecycle-hook-runtime";
import { DexieLifecycleHookRuntimePersistence } from "./lifecycle-hook-runtime-persistence";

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

class TestEvent<Args extends unknown[]> {
  private readonly listeners = new Set<(...args: Args) => void>();

  addListener(listener: (...args: Args) => void): void {
    this.listeners.add(listener);
  }

  removeListener(listener: (...args: Args) => void): void {
    this.listeners.delete(listener);
  }

  emit(...args: Args): void {
    for (const listener of this.listeners) listener(...args);
  }

  clear(): void {
    this.listeners.clear();
  }
}

function createStorageWatchPort(portSender: chrome.runtime.MessageSender = sender) {
  const onMessage = new TestEvent<[unknown]>();
  const onDisconnect = new TestEvent<[]>();
  const posted: unknown[] = [];
  return {
    name: "web-assist.lifecycle-hook-storage-watch",
    sender: portSender,
    onMessage,
    onDisconnect,
    posted,
    postMessage: vi.fn((message: unknown) => posted.push(message)),
    disconnect: vi.fn(() => onDisconnect.emit()),
  };
}

function call(token: string, operation: string, input: Record<string, unknown> = {}) {
  return { type: LIFECYCLE_HOOK_RUNTIME_MESSAGE, token, operation, input };
}

describe("LifecycleHookRuntimeBroker", () => {
  let values: Record<string, unknown>;
  let broker: LifecycleHookRuntimeBroker;
  const storageChanges = new TestEvent<[Record<string, chrome.storage.StorageChange>, string]>();
  const notifications = { create: vi.fn(async (id: string) => id) };
  const isHookCurrent = vi.fn(async () => true);
  const callTool = vi.fn(async (input: Record<string, unknown>) => ({ accepted: input.toolName }));

  beforeEach(() => {
    values = {};
    storageChanges.clear();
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
          if (Array.isArray(keys)) {
            return Object.fromEntries(
              keys.filter((key) => key in values).map((key) => [key, values[key]]),
            );
          }
          return { ...values };
        },
        async set(items) {
          const changes: Record<string, chrome.storage.StorageChange> = {};
          for (const [key, newValue] of Object.entries(items)) {
            if (key in values && JSON.stringify(values[key]) === JSON.stringify(newValue)) continue;
            changes[key] = {
              ...(key in values ? { oldValue: values[key] } : {}),
              newValue,
            };
          }
          values = { ...values, ...items };
          if (Object.keys(changes).length > 0) storageChanges.emit(changes, "local");
        },
        async remove(keys) {
          const changes: Record<string, chrome.storage.StorageChange> = {};
          for (const key of typeof keys === "string" ? [keys] : keys) {
            if (!(key in values)) continue;
            changes[key] = { oldValue: values[key] };
            delete values[key];
          }
          if (Object.keys(changes).length > 0) storageChanges.emit(changes, "local");
        },
      },
      storageChanges: {
        addListener: (listener) => storageChanges.addListener(listener),
        removeListener: (listener) => storageChanges.removeListener(listener),
      },
      isHookCurrent,
      callTool,
    });
  });

  it("reserves original read slots before await and rejects wrong documents", async () => {
    const pending: Array<(value: { bytes: Uint8Array; file: Record<string, unknown> }) => void> =
      [];
    const readFile = vi.fn(
      () =>
        new Promise<{ bytes: Uint8Array; file: Record<string, unknown> }>((resolve) =>
          pending.push(resolve),
        ),
    );
    const reader = new LifecycleHookRuntimeBroker({
      extensionId: "extension-id",
      iconUrl: "icon",
      notifications,
      storage: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      isHookCurrent: async () => true,
      readFile,
    });
    const grant = reader.issue({
      hookId: "hook-reader",
      revision: 1,
      stateConversationId: "conv-reader",
      allowedToolNames: ["file_system"],
      target,
    });
    const read = (fileRef: string) =>
      reader.handleMessage(
        call(grant.token, "files.readBytes", { fileRef, offset: 0, limit: 2 }),
        sender,
      );
    const first = read("ref-a");
    const second = read("ref-b");
    await vi.waitFor(() => expect(readFile).toHaveBeenCalledTimes(2));
    await expect(read("ref-c")).resolves.toMatchObject({ ok: false });
    for (const resolve of pending)
      resolve({ bytes: new Uint8Array([1, 2, 3]), file: { revision: "v1" } });
    await expect(first).resolves.toMatchObject({ ok: true, value: { bytes: 3, nextOffset: 2 } });
    await second;
    await expect(
      reader.handleMessage(
        call(grant.token, "files.readBytes", { fileRef: "ref-a", offset: 0, limit: 1 }),
        { ...sender, documentId: "wrong" },
      ),
    ).resolves.toMatchObject({ ok: false });
    reader.revoke(grant.token);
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

  it("reports per-execution origin when Hook storage changes or is deleted", async () => {
    const writer = broker.issue({ hookId: "hook_shared", revision: 1, target });
    const observer = broker.issue({ hookId: "hook_shared", revision: 1, target });
    await broker.handleMessage(
      call(writer.token, "storage.set", { key: "cursor", value: { page: 1 } }),
      sender,
    );
    await expect(
      broker.handleMessage(call(observer.token, "storage.snapshot", { key: "cursor" }), sender),
    ).resolves.toMatchObject({
      ok: true,
      value: { exists: true, value: { page: 1 }, sourceToken: writer.token },
    });
    await broker.handleMessage(call(observer.token, "storage.delete", { key: "cursor" }), sender);
    await expect(
      broker.handleMessage(call(writer.token, "storage.snapshot", { key: "cursor" }), sender),
    ).resolves.toMatchObject({
      ok: true,
      value: { exists: false, sourceToken: observer.token },
    });
  });

  it("pushes every scoped storage change over the document-bound watch Port", async () => {
    const watcher = broker.issue({ hookId: "hook_shared", revision: 1, target });
    const writer = broker.issue({ hookId: "hook_shared", revision: 1, target });
    const port = createStorageWatchPort();
    broker.connectStorageWatch(port);
    port.onMessage.emit({
      type: "watch",
      token: watcher.token,
      watcherId: "watch-1",
      key: "cursor",
    });

    await vi.waitFor(() => expect(port.posted).toHaveLength(1));
    expect(port.posted[0]).toMatchObject({
      type: "snapshot",
      watcherId: "watch-1",
      exists: false,
    });

    for (const page of [1, 2, 3]) {
      await broker.handleMessage(
        call(writer.token, "storage.set", { key: "cursor", value: { page } }),
        sender,
      );
    }

    expect(port.posted.slice(1)).toEqual([
      expect.objectContaining({
        type: "change",
        watcherId: "watch-1",
        oldExists: false,
        newExists: true,
        newValue: { page: 1 },
        sourceToken: writer.token,
      }),
      expect.objectContaining({
        type: "change",
        watcherId: "watch-1",
        oldValue: { page: 1 },
        newValue: { page: 2 },
        sourceToken: writer.token,
      }),
      expect.objectContaining({
        type: "change",
        watcherId: "watch-1",
        oldValue: { page: 2 },
        newValue: { page: 3 },
        sourceToken: writer.token,
      }),
    ]);

    watcher.revoke();
    await broker.handleMessage(
      call(writer.token, "storage.set", { key: "cursor", value: { page: 4 } }),
      sender,
    );
    expect(port.posted).toHaveLength(4);
    expect(port.disconnect).toHaveBeenCalledOnce();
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

  it("stages FileSystem bodies in bounded chunks and consumes them once through the Hook grant", async () => {
    const grant = broker.issue({
      hookId: "hook_first",
      revision: 1,
      target,
      allowedToolNames: ["file_system"],
    });
    const started = await broker.handleMessage(call(grant.token, "files.stage.begin"), sender);
    expect(started).toMatchObject({ ok: true, value: { streamId: expect.any(String) } });
    if (started?.ok !== true || !started.value || typeof started.value !== "object")
      throw new Error("FileSystem stream stage was not opened");
    const streamId = (started.value as { streamId: string }).streamId;

    await expect(
      broker.handleMessage(
        call(grant.token, "files.stage.chunk", {
          streamId,
          sequence: 0,
          contentBase64: "aGVsbG8=",
        }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: true, value: { byteLength: 5 } });
    await expect(
      broker.handleMessage(call(grant.token, "files.stage.finish", { streamId }), sender),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        streamId,
        byteLength: 5,
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
      },
    });
    await expect(
      broker.handleMessage(
        call(grant.token, "tools.call", {
          name: "file_system",
          args: {
            action: "write",
            path: "hello.txt",
            contentStreamId: streamId,
            contentStreamByteLength: 5,
            contentStreamSha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
          },
        }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: true });

    const callInput = callTool.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(callInput.arguments).toEqual({ action: "write", path: "hello.txt" });
    expect(callInput.fileContent).toMatchObject({
      sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    });
    expect(Array.from((callInput.fileContent as { content: Uint8Array }).content)).toEqual([
      104, 101, 108, 108, 111,
    ]);
    await expect(
      broker.handleMessage(
        call(grant.token, "tools.call", {
          name: "file_system",
          args: {
            action: "write",
            path: "hello.txt",
            contentStreamId: streamId,
            contentStreamByteLength: 5,
            contentStreamSha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
          },
        }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
  });

  it("restores a document-bound grant and staged chunks in a new broker instance", async () => {
    const database = new WebAssistDatabase(`lifecycle-hook-recovery-${crypto.randomUUID()}`);
    const persistence = new DexieLifecycleHookRuntimePersistence(database);
    const makeBroker = () =>
      new LifecycleHookRuntimeBroker({
        extensionId: "extension-id",
        iconUrl: "chrome-extension://extension-id/icons/icon-128.png",
        notifications,
        storage: {
          async get(keys) {
            if (typeof keys === "string") return keys in values ? { [keys]: values[keys] } : {};
            return { ...values };
          },
          async set(items) {
            values = { ...values, ...items };
          },
          async remove(keys) {
            for (const key of typeof keys === "string" ? [keys] : keys) delete values[key];
          },
        },
        persistence,
        isHookCurrent,
        callTool,
      });
    try {
      const firstBroker = makeBroker();
      const grant = firstBroker.issue({
        hookId: "hook_recovered",
        hookName: "Recovered Hook",
        revision: 7,
        target,
        allowedToolNames: ["file_system"],
        stateConversationId: "conversation_recovered",
      });
      await grant.ready;
      await expect(
        firstBroker.handleMessage(
          call(grant.token, "state.save", { name: "progress", value: { cursor: 3 } }),
          sender,
        ),
      ).resolves.toMatchObject({
        ok: true,
        value: { ok: true, name: "progress", evicted: [] },
      });
      const started = await firstBroker.handleMessage(
        call(grant.token, "files.stage.begin"),
        sender,
      );
      if (started?.ok !== true || !started.value || typeof started.value !== "object") {
        throw new Error("FileSystem stream stage was not opened");
      }
      const streamId = (started.value as { streamId: string }).streamId;
      await expect(
        firstBroker.handleMessage(call(grant.token, "files.stage.begin", { streamId }), sender),
      ).resolves.toMatchObject({ ok: true, value: { streamId } });
      await firstBroker.handleMessage(
        call(grant.token, "files.stage.chunk", {
          streamId,
          sequence: 0,
          contentBase64: "cGVyc2lzdGVkLXN0YWdl",
        }),
        sender,
      );
      await expect(
        firstBroker.handleMessage(
          call(grant.token, "files.stage.chunk", {
            streamId,
            sequence: 0,
            contentBase64: "cGVyc2lzdGVkLXN0YWdl",
          }),
          sender,
        ),
      ).resolves.toMatchObject({ ok: true, value: { totalBytes: 15 } });

      const restartedBroker = makeBroker();
      await expect(
        restartedBroker.handleMessage(
          call(grant.token, "state.load", { name: "progress" }),
          sender,
        ),
      ).resolves.toEqual({
        ok: true,
        value: { ok: true, found: true, name: "progress", value: { cursor: 3 } },
      });
      await expect(
        restartedBroker.handleMessage(call(grant.token, "state.keys"), sender),
      ).resolves.toEqual({ ok: true, value: ["progress"] });
      await expect(
        restartedBroker.handleMessage(call(grant.token, "files.stage.finish", { streamId }), {
          ...sender,
          frameId: 2,
        } as chrome.runtime.MessageSender),
      ).resolves.toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });
      await expect(
        restartedBroker.handleMessage(
          call(grant.token, "files.stage.chunk", {
            streamId,
            sequence: 0,
            contentBase64: "cGVyc2lzdGVkLXN0YWdl",
          }),
          sender,
        ),
      ).resolves.toMatchObject({ ok: true, value: { totalBytes: 15 } });
      await expect(
        restartedBroker.handleMessage(
          call(grant.token, "files.stage.finish", { streamId }),
          sender,
        ),
      ).resolves.toMatchObject({
        ok: true,
        value: {
          streamId,
          byteLength: 15,
          sha256: "19242cf986cb6ef81382179a6909e25d7e5bb6a5ab025662e55ef33f5fb5b17c",
        },
      });
      await expect(
        restartedBroker.handleMessage(
          call(grant.token, "tools.call", {
            name: "file_system",
            args: {
              action: "write",
              path: "recovered.txt",
              contentStreamId: streamId,
              contentStreamByteLength: 15,
              contentStreamSha256:
                "19242cf986cb6ef81382179a6909e25d7e5bb6a5ab025662e55ef33f5fb5b17c",
            },
          }),
          sender,
        ),
      ).resolves.toMatchObject({ ok: true });
      const recoveredCall = callTool.mock.calls.at(-1)?.[0];
      expect(recoveredCall).toMatchObject({
        hookId: "hook_recovered",
        revision: 7,
        fileContent: {
          sha256: "19242cf986cb6ef81382179a6909e25d7e5bb6a5ab025662e55ef33f5fb5b17c",
        },
      });
      if (!recoveredCall) throw new Error("Recovered FileSystem call was not recorded");
      const recoveredFileContent = recoveredCall.fileContent as { content: Uint8Array };
      expect(Array.from(recoveredFileContent.content)).toEqual(
        Array.from(new TextEncoder().encode("persisted-stage")),
      );
      await expect(persistence.getGrant(grant.token)).resolves.toBeDefined();
      await expect(persistence.getStage(streamId)).resolves.toBeUndefined();
      restartedBroker.revoke(grant.token);
    } finally {
      await database.delete();
    }
  });

  it("clears a staged FileSystem body when its document-bound Hook grant is revoked", async () => {
    const grant = broker.issue({
      hookId: "hook_first",
      revision: 1,
      target,
      allowedToolNames: ["file_system"],
    });
    const started = await broker.handleMessage(call(grant.token, "files.stage.begin"), sender);
    if (started?.ok !== true || !started.value || typeof started.value !== "object")
      throw new Error("FileSystem stream stage was not opened");
    const streamId = (started.value as { streamId: string }).streamId;
    await broker.handleMessage(
      call(grant.token, "files.stage.chunk", {
        streamId,
        sequence: 0,
        contentBase64: "aGVsbG8=",
      }),
      sender,
    );

    grant.revoke();

    await expect(
      broker.handleMessage(call(grant.token, "files.stage.finish", { streamId }), sender),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
  });

  it("keeps runtime state scoped to the tab's conversation with upstream TTL and eviction rules", async () => {
    const database = new WebAssistDatabase(`lifecycle-hook-state-${crypto.randomUUID()}`);
    const persistence = new DexieLifecycleHookRuntimePersistence(database);
    let now = 1_800_000_000_000;
    const stateBroker = new LifecycleHookRuntimeBroker({
      extensionId: "extension-id",
      iconUrl: "chrome-extension://extension-id/icons/icon-128.png",
      notifications,
      storage: {
        async get(keys) {
          if (typeof keys === "string") return keys in values ? { [keys]: values[keys] } : {};
          return { ...values };
        },
        async set(items) {
          values = { ...values, ...items };
        },
        async remove(keys) {
          for (const key of typeof keys === "string" ? [keys] : keys) delete values[key];
        },
      },
      persistence,
      isHookCurrent,
      now: () => now,
    });
    const agentState = new ConversationStateStore(database, () => now);
    await agentState.save("conversation_state_a", "from-var", { page: 1 });
    try {
      const grant = stateBroker.issue({
        hookId: "hook_state",
        revision: 1,
        target,
        stateConversationId: "conversation_state_a",
      });
      await grant.ready;
      await expect(
        stateBroker.handleMessage(
          call(grant.token, "state.save", { name: "cursor", value: { page: 2 } }),
          sender,
        ),
      ).resolves.toMatchObject({ ok: true, value: { ok: true, name: "cursor" } });
      await expect(
        stateBroker.handleMessage(call(grant.token, "state.get", { name: "cursor" }), sender),
      ).resolves.toEqual({ ok: true, value: { page: 2 } });
      await expect(
        stateBroker.handleMessage(call(grant.token, "state.load"), sender),
      ).resolves.toEqual({
        ok: true,
        value: {
          ok: true,
          found: true,
          keys: ["cursor", "from-var"],
          values: { "from-var": { page: 1 }, cursor: { page: 2 } },
        },
      });
      await expect(agentState.load("conversation_state_a", "cursor")).resolves.toEqual({
        ok: true,
        found: true,
        name: "cursor",
        value: { page: 2 },
      });
      const longName = `state_${"x".repeat(300)}`;
      await expect(
        stateBroker.handleMessage(
          call(grant.token, "state.save", { name: longName, value: "long-key" }),
          sender,
        ),
      ).resolves.toMatchObject({ ok: true, value: { ok: true, name: longName } });
      await expect(agentState.load("conversation_state_a", longName)).resolves.toEqual({
        ok: true,
        found: true,
        name: longName,
        value: "long-key",
      });
      await expect(
        stateBroker.handleMessage(call(grant.token, "state.load", { name: "missing" }), sender),
      ).resolves.toEqual({ ok: true, value: { ok: true, found: false, name: "missing" } });
      await expect(
        stateBroker.handleMessage(
          call(grant.token, "state.save", { name: "__proto__", value: true }),
          sender,
        ),
      ).resolves.toMatchObject({ ok: true, value: { ok: false } });

      const otherConversation = stateBroker.issue({
        hookId: "hook_state",
        revision: 1,
        target,
        stateConversationId: "conversation_state_b",
      });
      await otherConversation.ready;
      await expect(
        stateBroker.handleMessage(
          call(otherConversation.token, "state.get", { name: "cursor" }),
          sender,
        ),
      ).resolves.toEqual({ ok: true, value: undefined });

      await stateBroker.handleMessage(call(grant.token, "state.clear"), sender);
      const evictionResults = [];
      for (let index = 0; index < 5; index += 1) {
        evictionResults.push(
          await stateBroker.handleMessage(
            call(grant.token, "state.save", {
              name: `value-${index}`,
              value: "x".repeat(220_000),
            }),
            sender,
          ),
        );
      }
      expect(evictionResults.at(-1)).toMatchObject({
        ok: true,
        value: { evicted: ["value-0"] },
      });
      await expect(
        stateBroker.handleMessage(call(grant.token, "state.keys"), sender),
      ).resolves.toEqual({
        ok: true,
        value: ["value-1", "value-2", "value-3", "value-4"],
      });
      now += 8 * 24 * 60 * 60 * 1000;
      const afterExpiry = stateBroker.issue({
        hookId: "hook_state",
        revision: 1,
        target,
        stateConversationId: "conversation_state_a",
      });
      await afterExpiry.ready;
      await expect(
        stateBroker.handleMessage(call(afterExpiry.token, "state.keys"), sender),
      ).resolves.toEqual({ ok: true, value: [] });
      afterExpiry.revoke();
      grant.revoke();
      otherConversation.revoke();
    } finally {
      await database.delete();
    }
  });

  it("rejects malformed, empty, oversized, duplicated, and out-of-order stream chunks", async () => {
    const grant = broker.issue({
      hookId: "hook_first",
      revision: 1,
      target,
      allowedToolNames: ["file_system"],
    });
    const started = await broker.handleMessage(call(grant.token, "files.stage.begin"), sender);
    if (started?.ok !== true || !started.value || typeof started.value !== "object")
      throw new Error("FileSystem stream stage was not opened");
    const streamId = (started.value as { streamId: string }).streamId;

    await expect(
      broker.handleMessage(call(grant.token, "files.stage.begin"), sender),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    await expect(
      broker.handleMessage(
        call(grant.token, "files.stage.chunk", {
          streamId,
          sequence: 1,
          contentBase64: "YQ==",
        }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    for (const contentBase64 of ["a===", ""]) {
      await expect(
        broker.handleMessage(
          call(grant.token, "files.stage.chunk", {
            streamId,
            sequence: 0,
            contentBase64,
          }),
          sender,
        ),
      ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    }
    const tooLarge = btoa("x".repeat(256 * 1024 + 1));
    await expect(
      broker.handleMessage(
        call(grant.token, "files.stage.chunk", {
          streamId,
          sequence: 0,
          contentBase64: tooLarge,
        }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    await expect(
      broker.handleMessage(
        call(grant.token, "files.stage.chunk", {
          streamId,
          sequence: 0,
          contentBase64: "YQ==",
        }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: true, value: { byteLength: 1 } });
    await expect(
      broker.handleMessage(
        call(grant.token, "files.stage.chunk", {
          streamId,
          sequence: 0,
          contentBase64: "YQ==",
        }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: true, value: { byteLength: 1, totalBytes: 1 } });
  });

  it("enforces the exact 30 MiB staged FileSystem limit", async () => {
    const grant = broker.issue({
      hookId: "hook_first",
      revision: 1,
      target,
      allowedToolNames: ["file_system"],
    });
    const started = await broker.handleMessage(call(grant.token, "files.stage.begin"), sender);
    if (started?.ok !== true || !started.value || typeof started.value !== "object")
      throw new Error("FileSystem stream stage was not opened");
    const streamId = (started.value as { streamId: string }).streamId;
    const fullChunk = btoa("x".repeat(256 * 1024));
    for (let sequence = 0; sequence < 120; sequence += 1) {
      await expect(
        broker.handleMessage(
          call(grant.token, "files.stage.chunk", { streamId, sequence, contentBase64: fullChunk }),
          sender,
        ),
      ).resolves.toMatchObject({ ok: true, value: { totalBytes: (sequence + 1) * 256 * 1024 } });
    }

    await expect(
      broker.handleMessage(
        call(grant.token, "files.stage.chunk", {
          streamId,
          sequence: 120,
          contentBase64: "YQ==",
        }),
        sender,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    await expect(
      broker.handleMessage(call(grant.token, "files.stage.finish", { streamId }), sender),
    ).resolves.toMatchObject({ ok: true, value: { byteLength: 30 * 1024 * 1024 } });
    grant.revoke();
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
