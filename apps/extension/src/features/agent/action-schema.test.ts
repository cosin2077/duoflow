import "fake-indexeddb/auto";
import { createId, type ToolCall } from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { registerBrowserControlTools } from "../browser-control/tools";
import { CrossTabAgentService } from "../runtime/cross-tab-agent";
import { ToolRegistry } from "../tools/registry";
import { parseDiscriminatedActionInput, stripInactiveActionKeys } from "./action-schema";
import { FileSystemService } from "./file-system";
import { registerFileSystemTool } from "./file-system-tools";
import { registerStateTools, ToolStateService } from "./state-tools";

const databases: DuoFlowDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("action-schema contract", () => {
  it("strips declared sibling-action keys while still rejecting genuinely unknown keys", () => {
    const schema = z.discriminatedUnion("action", [
      z.object({ action: z.literal("read"), maxChars: z.number().optional() }).strict(),
      z.object({ action: z.enum(["list", "info"]), limit: z.number().optional() }).strict(),
    ]);
    const declared = new Set(["action", "maxChars", "limit"]);

    expect(
      parseDiscriminatedActionInput(schema, { action: "list", limit: 10, maxChars: 2000 }, declared),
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

    // Non-object or unknown action passes through unchanged for Zod to produce standard errors.
    expect(stripInactiveActionKeys({ action: "unknown", maxChars: 1 }, schema, declared)).toEqual({
      action: "unknown",
      maxChars: 1,
    });
  });

  it("tolerates cross-action declared keys across all discriminated-union built-in tools", async () => {
    const database = new DuoFlowDatabase(`action-schema-contract-${crypto.randomUUID()}`);
    databases.push(database);

    const fileSystem = new FileSystemService(database);
    const state = new ToolStateService(database);
    const crossTab = new CrossTabAgentService({
      database,
      documents: { list: () => [] },
      workflow: {
        listForTab: async () => [],
        createDraft: async () => {
          throw new Error("unused");
        },
        continueDraft: async () => {
          throw new Error("unused");
        },
        enqueueInstruction: async () => undefined,
        steer: () => undefined,
        waitForIdle: async () => undefined,
        getSnapshot: async () => undefined,
      },
      loadSettings: async () => ({
        executionMode: "guarded",
        autoSteering: false,
        autoSteeringMax: 0,
        autoSteerOnComplete: false,
        fullAccessEnabled: false,
        allowCrossTabRun: false,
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
      move: vi.fn(async () => [{ id: 1 }]),
      group: vi.fn(async () => 7),
      ungroup: vi.fn(async () => undefined),
      discard: vi.fn(async () => ({ id: 1 })),
      close: vi.fn(async () => ({ closed: [1], vanished: [] })),
      captureVisible: vi.fn(async () => ({ dataUrl: "data:image/png;base64,AAAA" })),
    };

    const registry = new ToolRegistry();
    registerFileSystemTool(registry, fileSystem);
    registerBrowserControlTools(registry, browserController);
    registerStateTools(registry, state, crossTab, fileSystem);

    const context = {
      site: "https://contract.example/",
      conversationId: "conv-contract",
    };

    const exec = async (name: string, args: Record<string, unknown>) => {
      const tool = registry.get(name);
      if (!tool) throw new Error(`Missing tool ${name}`);
      return tool.execute(
        {
          id: createId("tool"),
          runId: createId("run"),
          name,
          arguments: args,
        } as unknown as ToolCall,
        context,
      );
    };

    // 1. file_system: non-read actions tolerate read/search/write flat-schema knobs
    await expect(
      exec("file_system", { action: "list", maxChars: 4000, encoding: "utf-8", maxOutputTokens: 500 }),
    ).resolves.toMatchObject({ observation: expect.any(String) });
    await expect(
      exec("file_system", { action: "info", recursive: true, maxBytes: 1024 }),
    ).resolves.toMatchObject({ observation: expect.any(String) });
    await expect(
      exec("file_system", { action: "list", completelyUnknownFlag: 1 }),
    ).rejects.toThrow(/Unrecognized key/iu);

    // 2. browser_tab_update: activate tolerates bypass_cache / index from reload/move
    await expect(
      exec("browser_tab_update", { action: "activate", tab_id: 1, bypass_cache: false }),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"id":1') });
    await expect(
      exec("browser_tab_update", { action: "activate", tab_id: 1, bogusKey: true }),
    ).rejects.toThrow(/Unrecognized key/iu);

    // 3. browser_tab_group: ungroup tolerates title / color from group
    await expect(
      exec("browser_tab_group", { action: "ungroup", tab_ids: [1], title: "Work", color: "blue" }),
    ).resolves.toMatchObject({ observation: expect.stringContaining("ungrouped") });

    // 4. global_store: info tolerates limit / offset / pointer from list/get
    await expect(
      exec("global_store", { action: "info", limit: 20, offset: 0, pointer: "/a" }),
    ).resolves.toMatchObject({ observation: expect.any(String) });
    await expect(
      exec("global_store", { action: "info", bogusField: "x" }),
    ).rejects.toThrow(/Unrecognized key/iu);

    // 5. memo: list tolerates confirmed / content from save
    await expect(
      exec("memo", { action: "list", confirmed: false, description: "ignored" }),
    ).resolves.toMatchObject({ observation: expect.any(String) });

    // 6. cross_page: peers tolerates wait / mode / conversation_mode from send
    await expect(
      exec("cross_page", {
        action: "peers",
        wait: false,
        mode: "notify",
        conversation_mode: "last",
      }),
    ).resolves.toMatchObject({ observation: expect.any(String) });
    await expect(
      exec("cross_page", { action: "peers", bogusField: 123 }),
    ).rejects.toThrow(/Unrecognized key/iu);
  });
});
