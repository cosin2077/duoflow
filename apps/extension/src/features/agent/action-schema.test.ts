import "fake-indexeddb/auto";
import {
  createId,
  type PageTarget,
  type RunMode,
  ToolCallSchema,
  toolDefinitionDigest,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { registerBrowserControlTools } from "../browser-control/tools";
import { CrossTabAgentService } from "../runtime/cross-tab-agent";
import { ToolDispatcher } from "../tools/dispatcher";
import { GrantService } from "../tools/grants";
import { ToolRegistry } from "../tools/registry";
import { parseDiscriminatedActionInput, stripInactiveActionKeys } from "./action-schema";
import { createCompanionTools } from "./companion-tools";
import { FileSystemService } from "./file-system";
import { reconcileFileSystemCall, registerFileSystemTool } from "./file-system-tools";
import { registerStateTools, ToolStateService } from "./state-tools";

const databases: DuoFlowDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("action-schema and ToolDispatcher end-to-end tool contracts", () => {
  it("strips declared sibling-action keys while still rejecting genuinely unknown keys", () => {
    const schema = z.discriminatedUnion("action", [
      z.object({ action: z.literal("read"), maxChars: z.number().optional() }).strict(),
      z.object({ action: z.enum(["list", "info"]), limit: z.number().optional() }).strict(),
    ]);
    const declared = new Set(["action", "maxChars", "limit"]);

    expect(
      parseDiscriminatedActionInput(
        schema,
        { action: "list", limit: 10, maxChars: 2000 },
        declared,
      ),
    ).toEqual({ action: "list", limit: 10 });

    expect(
      parseDiscriminatedActionInput(schema, { action: "read", maxChars: 500, limit: 10 }, declared),
    ).toEqual({ action: "read", maxChars: 500 });

    expect(() =>
      parseDiscriminatedActionInput(
        schema,
        { action: "list", limit: 10, hallucinatedKey: true },
        declared,
      ),
    ).toThrow(/Unrecognized key/iu);

    expect(stripInactiveActionKeys({ action: "unknown", maxChars: 1 }, schema, declared)).toEqual({
      action: "unknown",
      maxChars: 1,
    });
  });

  it("normalizes arguments before ToolDispatcher preflight validation and enforces honest capabilities", async () => {
    const database = new DuoFlowDatabase(`dispatcher-contract-${crypto.randomUUID()}`);
    databases.push(database);

    const fileSystem = new FileSystemService(database);
    const state = new ToolStateService(database);
    const targetDoc = {
      tabId: 12,
      windowId: 1,
      frameId: 0,
      documentId: `document_${crypto.randomUUID()}`,
      url: "https://target.example/page",
      navigationEpoch: 1,
      registeredAt: 10,
    };
    const siblingDoc = {
      ...targetDoc,
      tabId: 15,
      documentId: `document_${crypto.randomUUID()}`,
    };
    const crossTab = new CrossTabAgentService({
      database,
      documents: { list: () => [targetDoc, siblingDoc] },
      workflow: {
        listForTab: async () => [],
        createDraft: async () => ({
          run: { id: createId("run"), status: "created" as const },
          conversation: { id: createId("conversation") },
          messages: [],
        }),
        continueDraft: async () => ({ run: { id: createId("run") } }),
        enqueueInstruction: async () => ({ id: createId("queue") }),
        steer: () => undefined,
        waitForIdle: async () => undefined,
        getSnapshot: async () => undefined,
      },
      loadSettings: async () =>
        ({
          executionMode: "autonomous",
          autoSteering: false,
          autoSteeringMax: 0,
          autoSteerOnComplete: false,
          fullAccessEnabled: false,
          crossTabAutoRun: true,
        }) as never,
      notify: async () => undefined,
    });

    const browserController = {
      list: vi.fn(async () => []),
      open: vi.fn(async () => ({ id: 1 })),
      activate: vi.fn(async () => ({ id: 1 })),
      update: vi.fn(async () => ({ id: 1 })),
      reload: vi.fn(async () => undefined),
      duplicate: vi.fn(async () => ({ id: 2 })),
      move: vi.fn(async (ids: number[]) => ids.map((id) => ({ id }))),
      group: vi.fn(async () => 7),
      ungroup: vi.fn(async () => undefined),
      discard: vi.fn(async () => ({ id: 1 })),
      close: vi.fn(async () => ({ closed: [1], vanished: [] })),
      captureVisible: vi.fn(async () => ({ dataUrl: "data:image/png;base64,AAAA" })),
    };

    const companionTools = createCompanionTools({
      health: async () => ({
        protocolVersion: 1,
        hostVersion: "0.3.0",
        capabilities: { filesystem: 1, tts: 1 },
      }),
      call: async (method, params) => {
        if (method === "filesystem.read") {
          const full = "0123456789abcdef";
          const { offset = 0, maxChars } = (params ?? {}) as {
            offset?: number;
            maxChars?: number;
          };
          const sliced =
            maxChars === undefined ? full.slice(offset) : full.slice(offset, offset + maxChars);
          const nextOffset = offset + sliced.length < full.length ? offset + sliced.length : null;
          return {
            data: sliced,
            encoding: "utf8",
            bytes: sliced.length,
            totalBytes: full.length,
            offset,
            nextOffset,
            truncated: offset > 0 || nextOffset !== null,
          };
        }
        if (method === "tts.speak") {
          return { spoken: true };
        }
        throw new Error(`unexpected ${method}`);
      },
    });

    const registry = new ToolRegistry();
    registerFileSystemTool(registry, fileSystem);
    registerBrowserControlTools(registry, browserController);
    registerStateTools(registry, state, crossTab, fileSystem);

    const storageValues = new Map<string, unknown>();
    const memoryStorage = {
      get: async (keys?: string | string[] | object | null) => {
        if (typeof keys === "string") return { [keys]: storageValues.get(keys) };
        if (Array.isArray(keys))
          return Object.fromEntries(keys.map((key) => [key, storageValues.get(key)]));
        return Object.fromEntries(storageValues.entries());
      },
      set: async (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) storageValues.set(key, value);
      },
      remove: async (keys: string | string[]) => {
        const list = typeof keys === "string" ? [keys] : keys;
        for (const key of list) storageValues.delete(key);
      },
    };
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage), async (name) =>
      companionTools.find(({ definition }) => definition.name === name),
    );

    const sourceTarget: PageTarget = {
      tabId: 7,
      windowId: 1,
      frameId: 0,
      documentId: `document_${crypto.randomUUID()}`,
      url: "https://contract.example/",
      navigationEpoch: 1,
    };

    const dispatch = async (
      name: string,
      args: Record<string, unknown>,
      options: { mode?: RunMode; target?: PageTarget | null } = {},
    ) => {
      const registered =
        registry.get(name) ?? companionTools.find(({ definition }) => definition.name === name);
      if (!registered) throw new Error(`Missing tool ${name}`);
      const call = ToolCallSchema.parse({
        id: createId("tool"),
        runId: createId("run"),
        name,
        arguments: args,
        capability: registered.definition.capability,
        definitionDigest: await toolDefinitionDigest(registered.definition),
        status: "dispatched",
        idempotencyKey: `idem-${crypto.randomUUID()}`,
        createdAt: 1,
        updatedAt: 1,
      });
      return dispatcher.dispatch(call, {
        mode: options.mode ?? "autonomous",
        site: "https://contract.example/",
        conversationId: "conv-dispatcher-contract",
        source: "user",
        surface: "agent",
        ...(options.target === null ? {} : { target: options.target ?? sourceTarget }),
      });
    };

    // 1. file_system through full ToolDispatcher preflight:
    const written = await dispatch("file_system", {
      action: "write",
      path: "notes/lines.txt",
      content: "line1-alpha\nline2-beta\nline3-gamma",
      maxChars: 2000,
    });
    expect(written.ok).toBe(true);
    const rev1 = (
      JSON.parse((written as { ok: true; observation: string }).observation) as {
        file: { revision: string };
      }
    ).file.revision;

    const edited = await dispatch("file_system", {
      action: "edit",
      path: "notes/lines.txt",
      expectedRevision: rev1,
      edits: [{ oldText: "line2-beta", newText: "line2-BETA" }],
    });
    expect(edited.ok).toBe(true);

    const copiedSlice = await dispatch("file_system", {
      action: "write",
      path: "notes/slice.txt",
      sourceRef: {
        kind: "local_file",
        path: "notes/lines.txt",
        range: { startLine: 2, endLine: 2 },
      },
    });
    expect(copiedSlice.ok).toBe(true);

    const readTopLevelRange = await dispatch("file_system", {
      action: "read",
      path: "notes/slice.txt",
      limit: 5000,
      maxChars: 120_000,
    });
    expect(readTopLevelRange.ok).toBe(true);
    expect(
      JSON.parse((readTopLevelRange as { ok: true; observation: string }).observation),
    ).toMatchObject({ content: "line2-BETA" });

    const readRangeMaxChars = await dispatch("file_system", {
      action: "read",
      path: "notes/slice.txt",
      range: { maxChars: 5 },
    });
    expect(readRangeMaxChars.ok).toBe(true);
    expect(
      JSON.parse((readRangeMaxChars as { ok: true; observation: string }).observation),
    ).toMatchObject({ content: "line2" });

    // Shared workspace write reconciles after worker restart even on another origin
    const sharedTool = registry.get("file_system");
    if (!sharedTool) throw new Error("file_system missing");
    const sharedCall = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "file_system",
      arguments: {
        action: "write",
        workspaceId: "shared",
        path: "shared-note.txt",
        content: "shared-ok",
      },
      capability: sharedTool.definition.capability,
      definitionDigest: await toolDefinitionDigest(sharedTool.definition),
      status: "dispatched",
      idempotencyKey: "idem-shared",
      createdAt: 1,
      updatedAt: 1,
    });
    await dispatcher.dispatch(sharedCall, {
      mode: "autonomous",
      site: "https://contract.example/",
      conversationId: "conv-dispatcher-contract",
      source: "user",
      surface: "agent",
    });
    const reconciledShared = await reconcileFileSystemCall(fileSystem, sharedCall, {
      site: "https://other-origin.example/",
      conversationId: "conv-dispatcher-contract",
    });
    expect(reconciledShared).toBeDefined();

    // 2. global_store & memo through ToolDispatcher:
    const savedGlobal = await dispatch("global_store", {
      action: "set",
      key: "cfg",
      value: { ok: 1 },
      expectedRevision: null,
    });
    expect(savedGlobal.ok).toBe(true);
    expect(
      JSON.parse((savedGlobal as { ok: true; observation: string }).observation),
    ).toMatchObject({ ok: true, key: "cfg" });

    const listedGlobal = await dispatch("global_store", {
      action: "list",
      limit: 500,
      pointer: "/ignored",
    });
    expect(listedGlobal.ok).toBe(true);
    expect(
      JSON.parse((listedGlobal as { ok: true; observation: string }).observation),
    ).toMatchObject({ ok: true, total: 1 });

    // 3. cross_page through ToolDispatcher:
    const peersReadOnly = await dispatch("cross_page", { action: "peers" }, { mode: "read_only" });
    expect(peersReadOnly.ok).toBe(true);

    const sendReadOnly = await dispatch(
      "cross_page",
      { action: "send", to: "target.example", payload: "hi" },
      { mode: "read_only" },
    );
    expect(sendReadOnly).toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });

    const unboundInbox = await dispatch(
      "cross_page",
      { action: "inbox" },
      { mode: "read_only", target: null },
    );
    expect(unboundInbox).toMatchObject({
      ok: false,
      error: { code: "UNSUPPORTED_PAGE", retryable: false },
    });

    const missingConvId = await dispatch("cross_page", {
      action: "send",
      to: "target.example",
      target_tab_id: 12,
      mode: "run",
      conversation_mode: "id",
      target_conv_id: "conv_nonexistent",
      payload: "run on specific conv",
    });
    expect(missingConvId).toMatchObject({
      ok: false,
      error: { message: "conversation_not_found", retryable: false },
      observation: expect.any(String),
    });
    expect(JSON.parse((missingConvId as { observation: string }).observation)).toMatchObject({
      ok: false,
      error: "conversation_not_found",
    });

    await dispatch("cross_page", {
      action: "send",
      to: "target.example",
      mode: "notify",
      payload: "host-wide notice",
    });
    const inbox12 = await dispatch(
      "cross_page",
      { action: "inbox" },
      { mode: "read_only", target: targetDoc },
    );
    const inbox15 = await dispatch(
      "cross_page",
      { action: "inbox" },
      { mode: "read_only", target: siblingDoc },
    );
    expect(JSON.parse((inbox12 as { ok: true; observation: string }).observation)).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ payload: "host-wide notice" })]),
    });
    expect(JSON.parse((inbox15 as { ok: true; observation: string }).observation)).toMatchObject({
      unread: 1,
      items: [expect.objectContaining({ payload: "host-wide notice" })],
    });

    // 4. browser_tab_update & companion filesystem_read / tts:
    expect(registry.get("browser_tab_update")?.definition.capability.replay).toBe("never");
    const movedSingle = await dispatch("browser_tab_update", {
      action: "move",
      tab_id: 9,
      index: 0,
    });
    expect(movedSingle.ok).toBe(true);
    expect(browserController.move).toHaveBeenCalledWith([9], { index: 0 });

    const companionReadSlice = await dispatch("filesystem_read", {
      rootId: "workspace",
      path: "demo.txt",
      offset: 4,
      maxChars: 6,
    });
    expect(companionReadSlice.ok).toBe(true);
    expect(
      JSON.parse((companionReadSlice as { ok: true; observation: string }).observation),
    ).toMatchObject({
      data: "456789",
      offset: 4,
      nextOffset: 10,
      truncated: true,
    });

    const companionTts = companionTools.find(({ definition }) => definition.name === "tts");
    expect(companionTts?.definition.capability).toMatchObject({
      effect: "reversible-write",
      replay: "never",
    });
  });
});
