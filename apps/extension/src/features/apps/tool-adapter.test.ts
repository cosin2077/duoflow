import {
  type AppsConnectionSummary,
  createId,
  ToolCallSchema,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { ToolDispatcher } from "../tools/dispatcher";
import { GrantService } from "../tools/grants";
import { ToolRegistry } from "../tools/registry";
import type { AppsConnectionStore } from "./connections";
import { type AppsOperationDescriptor, AppsOperationRegistry } from "./registry";
import { createAppsToolResolver, listAppsToolDefinitions, listAppsTools } from "./tool-adapter";

const connection: AppsConnectionSummary = {
  id: "drive-a",
  appId: "google-drive",
  label: "Drive",
  accountId: "account-a",
  accountLabel: null,
  workspaceId: null,
  grantedScopes: [],
  enabledCapabilities: ["drive.app_files"],
  status: "ready",
  createdAt: 1,
  updatedAt: 1,
};

const operation: AppsOperationDescriptor = {
  appId: "google-drive",
  id: "drive.files.read",
  toolName: "drive_files_read",
  title: "Read file",
  description: "Read file",
  inputSchema: {
    type: "object",
    properties: {
      connectionId: { type: "string" },
      fileId: { type: "string" },
    },
    required: ["connectionId", "fileId"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  },
  requiredCapabilities: ["drive.app_files"],
  effect: "read",
  replay: "safe_read",
  timeoutMs: 30_000,
  resourceScope: "file",
  prepare: async (args) => ({ args, targets: [], expected: null, summary: "Read file" }),
  execute: async () => ({ data: {}, resources: [], verification: "provider_response" as const }),
  reconcile: async () => ({ state: "inconclusive" as const }),
};

function setup() {
  const store = { list: async () => [connection] } as unknown as AppsConnectionStore;
  const registry = new AppsOperationRegistry(store, [
    { appId: "google-drive", operations: [operation] },
  ]);
  return { registry, store };
}

describe("Apps tool adapter", () => {
  it("shows a frozen change before approval and dispatches that exact change", async () => {
    const store = { list: async () => [connection] } as unknown as AppsConnectionStore;
    const prepare = vi.fn(async (args) => ({
      args,
      targets: [],
      expected: { version: 1 },
      summary: "修改原始文件",
    }));
    const execute = vi.fn(operation.execute);
    const descriptor = { ...operation, effect: "write" as const, prepare, execute };
    const registry = new AppsOperationRegistry(store, [
      { appId: "google-drive", operations: [descriptor] },
    ]);
    const resolve = createAppsToolResolver(registry, store);
    const context = {
      site: "https://fixture.test",
      source: "user" as const,
      surface: "agent" as const,
      mode: "guarded" as const,
      verifyWriteLease: async () => true,
    };
    const registered = await resolve(descriptor.toolName, context);
    if (!registered) throw new Error("Apps tool missing");
    const values: Record<string, unknown> = {};
    const grants = new GrantService({
      get: async (key) => ({ [key]: values[key] }),
      set: async (items) => {
        Object.assign(values, items);
      },
      remove: async (key) => {
        delete values[key];
      },
    });
    const dispatcher = new ToolDispatcher(new ToolRegistry(), grants, resolve);
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: descriptor.toolName,
      arguments: { connectionId: connection.id, fileId: "file-1" },
      capability: registered.definition.capability,
      definitionDigest: await toolDefinitionDigest(registered.definition),
      status: "planned",
      idempotencyKey: "frozen",
      createdAt: 1,
      updatedAt: 1,
    });
    expect(await dispatcher.preflight(call, context)).toBeUndefined();
    const requirement = await dispatcher.approvalRequirement(call, context);
    if (typeof requirement !== "object") throw new Error("prepared approval missing");
    expect(requirement.context).toMatchObject({ kind: "apps_operation", summary: "修改原始文件" });
    expect(execute).not.toHaveBeenCalled();
    const grant = await grants.issue({
      runId: call.runId,
      sitePattern: "https://fixture.test/*",
      capabilities: [call.name],
      definitionDigest: call.definitionDigest,
      toolCallId: call.id,
      ttlMs: 10000,
      replayAllowed: false,
    });
    expect(
      await dispatcher.dispatch({ ...call, approvalGrantId: grant.id }, context),
    ).toMatchObject({ ok: false, error: { code: "APPROVAL_REQUIRED" } });
    const dispatched = await dispatcher.dispatch(
      { ...call, approvalGrantId: grant.id, approvalContext: requirement.context },
      context,
    );
    expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true);
    expect(prepare).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ expected: { version: 1 } }),
      expect.anything(),
    );
  });
  it.each(["connection", "resource"] as const)(
    "rejects out-of-scope %s arguments before any approval or execution",
    async (invalid) => {
      const store = { list: async () => [connection] } as unknown as AppsConnectionStore;
      const execute = vi.fn(operation.execute);
      const descriptor: AppsOperationDescriptor = {
        ...operation,
        effect: invalid === "resource" ? "read" : "trash",
        execute,
      };
      const registry = new AppsOperationRegistry(store, [
        { appId: "google-drive", operations: [descriptor] },
      ]);
      const resolve = createAppsToolResolver(registry, store);
      const context = {
        site: "https://fixture.test",
        source: invalid === "resource" ? ("subagent" as const) : ("user" as const),
        surface: invalid === "resource" ? ("subagent" as const) : ("agent" as const),
        mode: "guarded" as const,
        allowedConnectionIds: [connection.id],
        allowedResources: [
          {
            appId: "google-drive",
            connectionId: connection.id,
            kind: "file" as const,
            id: "allowed-file",
          },
        ],
      };
      const registered = await resolve(descriptor.toolName, context);
      if (!registered) throw new Error("fixture Apps tool missing");
      const storage = {
        get: async () => ({}),
        set: async (_items: Record<string, unknown>) => {},
        remove: async (_key: string) => {},
      };
      const dispatcher = new ToolDispatcher(new ToolRegistry(), new GrantService(storage), resolve);
      const call = ToolCallSchema.parse({
        id: createId("tool"),
        runId: createId("run"),
        name: descriptor.toolName,
        arguments: {
          connectionId: invalid === "connection" ? "drive-b" : connection.id,
          fileId: invalid === "resource" ? "other-file" : "allowed-file",
        },
        capability: registered.definition.capability,
        definitionDigest: await toolDefinitionDigest(registered.definition),
        status: "planned",
        idempotencyKey: "fixture",
        createdAt: 1,
        updatedAt: 1,
      });
      expect(await dispatcher.preflight(call, context)).toMatchObject({
        ok: false,
        error: { code: "PERMISSION_DENIED" },
      });
      expect(await dispatcher.requiresApproval(call, context)).toBe(false);
      expect(await dispatcher.dispatch(call, context)).toMatchObject({
        ok: false,
        error: { code: "PERMISSION_DENIED" },
      });
      expect(execute).not.toHaveBeenCalled();
    },
  );
  it.each(["trash", "restore"] as const)(
    "allows user-autonomous %s but requires approval in guarded mode",
    async (effect) => {
      const store = { list: async () => [connection] } as unknown as AppsConnectionStore;
      const descriptor: AppsOperationDescriptor = {
        ...operation,
        toolName: `drive_files_${effect}`,
        id: `drive.files.${effect}`,
        effect,
        replay: "reconcile_only",
      };
      const registry = new AppsOperationRegistry(store, [
        { appId: "google-drive", operations: [descriptor] },
      ]);
      const resolve = createAppsToolResolver(registry, store);
      const context = {
        site: "https://fixture.test",
        source: "user" as const,
        surface: "agent" as const,
        mode: "autonomous" as const,
        fullAccessEnabled: true,
      };
      const registered = await resolve(descriptor.toolName, context);
      if (!registered) throw new Error("fixture Apps tool missing");
      const storage = {
        get: async () => ({}),
        set: async (_items: Record<string, unknown>) => {},
        remove: async (_key: string) => {},
      };
      const dispatcher = new ToolDispatcher(new ToolRegistry(), new GrantService(storage), resolve);
      const call = ToolCallSchema.parse({
        id: createId("tool"),
        runId: createId("run"),
        name: descriptor.toolName,
        arguments: { connectionId: connection.id, fileId: "fixture-file" },
        capability: registered.definition.capability,
        definitionDigest: await toolDefinitionDigest(registered.definition),
        status: "planned",
        idempotencyKey: "fixture",
        createdAt: 1,
        updatedAt: 1,
      });
      expect(await dispatcher.requiresApproval(call, context)).toBe(false);
      const guarded = { ...context, mode: "guarded" as const, fullAccessEnabled: false };
      expect(await dispatcher.requiresApproval(call, guarded)).toBe(true);
      expect(await dispatcher.dispatch(call, guarded)).toMatchObject({
        ok: false,
        error: { code: "APPROVAL_REQUIRED" },
      });
    },
  );
  it("only exposes catalog tools when the caller has an Apps connection and scope", async () => {
    const { registry, store } = setup();
    const withScope = await listAppsTools(registry, store, {
      site: "https://example.test",
      source: "subagent",
      surface: "subagent",
      allowedConnectionIds: ["drive-a"],
      allowedResources: [
        { appId: "google-drive", connectionId: "drive-a", kind: "file", id: "file-1" },
      ],
    });
    expect(withScope.map(({ definition }) => definition.name)).toEqual(
      expect.arrayContaining([
        "drive_files_read",
        "apps_list_connections",
        "apps_list_operations",
        "apps_reconcile_operation",
      ]),
    );
    const noScope = await listAppsTools(registry, store, {
      site: "https://example.test",
      source: "subagent",
      surface: "subagent",
      allowedConnectionIds: ["drive-a"],
      allowedResources: [],
    });
    expect(noScope).toEqual([]);
    const emptyStore = { list: async () => [] } as unknown as AppsConnectionStore;
    expect(
      await listAppsTools(registry, emptyStore, {
        site: "https://example.test",
        source: "user",
        surface: "agent",
      }),
    ).toEqual([]);
  });

  it("only lists a delegated operation for a matching resource kind", async () => {
    const { registry, store } = setup();
    await expect(
      listAppsToolDefinitions(registry, store, {
        source: "subagent",
        allowedConnectionIds: ["drive-a"],
        allowedResources: [
          { appId: "google-drive", connectionId: "drive-a", kind: "folder", id: "folder-1" },
        ],
      }),
    ).resolves.toHaveLength(3);
    await expect(
      listAppsToolDefinitions(registry, store, {
        source: "subagent",
        allowedConnectionIds: ["drive-a"],
        allowedResources: [
          { appId: "google-drive", connectionId: "drive-a", kind: "file", id: "file-1" },
        ],
      }),
    ).resolves.toHaveLength(4);
  });

  it("rejects a delegated execution whose file is outside the resource scope", async () => {
    const { registry, store } = setup();
    const resolved = await createAppsToolResolver(registry, store)("drive_files_read", {
      site: "https://example.test",
      source: "subagent",
      surface: "subagent",
      allowedConnectionIds: ["drive-a"],
      allowedResources: [
        { appId: "google-drive", connectionId: "drive-a", kind: "file", id: "file-1" },
      ],
    });
    expect(resolved).toBeDefined();
    if (!resolved) throw new Error("expected resolver to return a tool");
    await expect(
      resolved.execute(
        {
          id: "call-1",
          runId: "run-1",
          name: "drive_files_read",
          arguments: { connectionId: "drive-a", fileId: "file-2" },
          definitionDigest: "0".repeat(64),
          capability: resolved.definition.capability,
        } as unknown as Parameters<typeof resolved.execute>[0],
        {
          site: "https://example.test",
          source: "subagent",
          surface: "subagent",
          allowedConnectionIds: ["drive-a"],
          allowedResources: [
            { appId: "google-drive", connectionId: "drive-a", kind: "file", id: "file-1" },
          ],
        },
      ),
    ).rejects.toThrow(/outside.*scope/iu);
  });

  it("maps local downloads to the dispatcher approval gate", async () => {
    const store = { list: async () => [connection] } as unknown as AppsConnectionStore;
    const registry = new AppsOperationRegistry(store, [
      { appId: "google-drive", operations: [{ ...operation, effect: "local_download" }] },
    ]);
    const resolved = await createAppsToolResolver(registry, store)("drive_files_read", {
      site: "https://example.test",
      source: "user",
      surface: "agent",
    });
    expect(
      resolved?.requiresApproval?.(undefined as never, {
        mode: "guarded",
        site: "https://example.test",
      }),
    ).toBe(true);
    expect(
      resolved?.requiresApproval?.(undefined as never, {
        mode: "autonomous",
        site: "https://example.test",
      }),
    ).toBe(false);
  });
});
