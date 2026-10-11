import type { AppsConnectionSummary, AppsStorageArea } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { AppsOperationJournal } from "./journal";
import {
  type AppsOperationDescriptor,
  AppsOperationRegistry,
  isAppsOperationVisible,
} from "./registry";

const connection = (overrides: Partial<AppsConnectionSummary> = {}): AppsConnectionSummary => ({
  id: "notes-a",
  appId: "notes",
  label: "Notes",
  accountId: "account-a",
  accountLabel: null,
  workspaceId: null,
  grantedScopes: [],
  enabledCapabilities: ["notes.read"],
  status: "ready",
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const operation = (overrides: Partial<AppsOperationDescriptor> = {}): AppsOperationDescriptor => ({
  id: "notes.pages.list",
  toolName: "notes_pages_list",
  title: "List pages",
  description: "List pages",
  inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  outputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  requiredCapabilities: ["notes.read"],
  effect: "read",
  replay: "safe_read",
  timeoutMs: 60_000,
  prepare: async (args) => ({ args, targets: [], expected: null, summary: "List pages" }),
  execute: async () => ({ data: {}, resources: [], verification: "provider_response" }),
  reconcile: async () => ({ state: "inconclusive", reason: "read" }),
  ...overrides,
});

describe("AppsOperationRegistry", () => {
  it("keeps the approved change across Worker recreation and rejects replay", async () => {
    const values = new Map<string, unknown>();
    const storage: AppsStorageArea = {
      get: async <T>(key: string) => values.get(key) as T | undefined,
      set: async (key, value) => {
        values.set(key, structuredClone(value));
      },
      remove: async (key) => {
        values.delete(key);
      },
      keys: async (prefix) => [...values.keys()].filter((key) => key.startsWith(prefix)),
    };
    const prepare = vi.fn(async (args) => ({
      args,
      targets: [],
      expected: { version: 1 },
      summary: "修改版本1",
    }));
    const execute = vi.fn(async () => ({
      data: {},
      resources: [],
      verification: "provider_response" as const,
    }));
    const descriptor = operation({ effect: "write", prepare, execute });
    const create = () =>
      new AppsOperationRegistry(
        { list: () => [connection()] },
        [{ appId: "notes", operations: [descriptor] }],
        new AppsOperationJournal(storage, "stable-owner"),
        "stable-owner",
      );
    const first = create();
    const binding = { callId: "call-1", runId: "run-1" };
    const approval = await first.prepareApproval(descriptor.toolName, "notes-a", {}, binding);
    expect(execute).not.toHaveBeenCalled();
    expect(approval.summary).toBe("修改版本1");
    prepare.mockImplementation(async (args) => ({
      args,
      targets: [],
      expected: { version: 2 },
      summary: "修改版本2",
    }));
    const restarted = create();
    await restarted.execute(descriptor.toolName, "notes-a", {}, undefined, {
      approvalGranted: true,
      preparedApproval: approval,
      approvalBinding: binding,
    });
    expect(prepare).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ expected: { version: 1 } }),
      expect.anything(),
    );
    await expect(
      restarted.execute(descriptor.toolName, "notes-a", {}, undefined, {
        approvalGranted: true,
        preparedApproval: approval,
        approvalBinding: binding,
      }),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    expect(execute).toHaveBeenCalledOnce();
  });

  it.each(["epoch", "lease", "binding", "arguments"])(
    "does not dispatch after approval %s changes",
    async (reason) => {
      let epoch = "one";
      const execute = vi.fn(async () => ({
        data: {},
        resources: [],
        verification: "provider_response" as const,
      }));
      const descriptor = operation({
        effect: "write",
        execute,
        inputSchema: {
          type: "object",
          properties: { name: { type: "string" } },
          required: ["name"],
          additionalProperties: false,
        },
      });
      const catalog = {
        list: () => [connection()],
        getRuntimeConnection: () => ({ public: { epoch } }),
      } as unknown as ConstructorParameters<typeof AppsOperationRegistry>[0];
      const registry = new AppsOperationRegistry(catalog, [
        { appId: "notes", operations: [descriptor] },
      ]);
      const binding = { callId: "call-1", runId: "run-1" };
      const approval = await registry.prepareApproval(
        descriptor.toolName,
        "notes-a",
        { name: "before" },
        binding,
      );
      if (reason === "epoch") epoch = "two";
      await expect(
        registry.execute(
          descriptor.toolName,
          "notes-a",
          { name: reason === "arguments" ? "after" : "before" },
          undefined,
          {
            approvalGranted: true,
            preparedApproval: approval,
            approvalBinding: reason === "binding" ? { ...binding, callId: "other" } : binding,
            beforeDispatch: async () => {
              if (reason === "lease") throw new Error("lease expired");
            },
          },
        ),
      ).rejects.toThrow();
      expect(execute).not.toHaveBeenCalled();
    },
  );
  it("requires approval for writes and scopes reconciliation to prepared targets", async () => {
    const values = new Map<string, unknown>();
    const storage: AppsStorageArea = {
      async get<T>(key: string) {
        return values.get(key) as T | undefined;
      },
      async set(key: string, value: unknown) {
        values.set(key, structuredClone(value));
      },
      async remove(key: string) {
        values.delete(key);
      },
      async keys(prefix: string) {
        return [...values.keys()].filter((key) => key.startsWith(prefix));
      },
    };
    const journal = new AppsOperationJournal(storage, "owner-1");
    const target = { appId: "notes", connectionId: "notes-a", kind: "file" as const, id: "file-1" };
    const registry = new AppsOperationRegistry(
      { list: () => [connection()] },
      [
        {
          appId: "notes",
          operations: [
            operation({
              id: "notes.files.write",
              toolName: "notes_files_write",
              effect: "write",
              resourceScope: "file",
              inputSchema: {
                type: "object",
                properties: { connectionId: { type: "string" } },
                required: ["connectionId"],
                additionalProperties: false,
              },
              prepare: async (args) => ({
                args,
                targets: [target],
                expected: { file: { id: target.id } },
                summary: "Write file",
              }),
              execute: async () => {
                throw Object.assign(new Error("provider timeout"), { code: "network_error" });
              },
              reconcile: async () => ({ state: "observed_applied" as const, resources: [target] }),
            }),
          ],
        },
      ],
      journal,
      "owner-1",
    );
    await expect(
      registry.execute("notes_files_write", "notes-a", { connectionId: "notes-a" }),
    ).rejects.toMatchObject({ code: "approval_required" });
    await expect(
      registry.execute("notes_files_write", "notes-a", { connectionId: "notes-a" }, undefined, {
        approvalGranted: true,
        source: "user",
      }),
    ).rejects.toMatchObject({ code: "network_error" });
    const [record] = await journal.list();
    if (!record) throw new Error("expected operation journal record");
    await expect(
      registry.reconcile(record.id, undefined, {
        source: "subagent",
        allowedConnectionIds: ["notes-a"],
        allowedResources: [{ ...target, id: "file-2" }],
      }),
    ).rejects.toThrow(/outside.*scope/iu);
    await expect(
      registry.reconcile(record.id, undefined, {
        source: "subagent",
        allowedConnectionIds: ["notes-a"],
        allowedResources: [target],
      }),
    ).resolves.toMatchObject({ state: "observed_applied" });
    const otherOwner = new AppsOperationRegistry(
      { list: () => [connection()] },
      [],
      journal,
      "owner-2",
    );
    await expect(otherOwner.reconcile(record.id)).rejects.toThrow(/owner mismatch/iu);
  });

  it("discovers only ready operations with allowed connections and capabilities", async () => {
    const registry = new AppsOperationRegistry(
      {
        list: () => [
          connection(),
          connection({ id: "notes-disabled", enabledCapabilities: [] }),
          connection({ id: "notes-reauth", status: "reauth_required" }),
        ],
      },
      [{ appId: "notes", operations: [operation()] }],
    );
    const discovered = await registry.discover({}, ["notes-a", "notes-disabled", "notes-reauth"]);
    expect(discovered.connections.map(({ id }) => id)).toEqual([
      "notes-a",
      "notes-disabled",
      "notes-reauth",
    ]);
    expect(discovered.operations.map(({ toolName }) => toolName)).toEqual(["notes_pages_list"]);
    expect(discovered.operations[0]).not.toHaveProperty("prepare");
  });

  it("publishes the operation resource scope for delegated sub-agent filtering", async () => {
    const registry = new AppsOperationRegistry({ list: () => [connection()] }, [
      { appId: "notes", operations: [operation({ resourceScope: "file" })] },
    ]);
    const discovered = await registry.discover({}, ["notes-a"]);
    expect(discovered.operations[0]).toMatchObject({ resourceScope: "file" });
  });

  it("only exposes read operations whose delegated file or folder resource is in scope", () => {
    const file = { appId: "notes", connectionId: "notes-a", kind: "file" as const, id: "file-1" };
    const folder = {
      appId: "notes",
      connectionId: "notes-a",
      kind: "folder" as const,
      id: "folder-1",
    };
    expect(
      isAppsOperationVisible(operation({ resourceScope: "file", effect: "read" }), {
        source: "subagent",
        allowedConnectionIds: ["notes-a"],
        allowedResources: [file],
      }),
    ).toBe(true);
    expect(
      isAppsOperationVisible(operation({ resourceScope: "file", effect: "read" }), {
        source: "subagent",
        allowedConnectionIds: ["notes-a"],
        allowedResources: [folder],
      }),
    ).toBe(false);
    expect(
      isAppsOperationVisible(operation({ resourceScope: "folder", effect: "write" }), {
        source: "subagent",
        allowedConnectionIds: ["notes-a"],
        allowedResources: [folder],
      }),
    ).toBe(false);
  });

  it("rejects duplicate operation ids, tool names and sensitive schema fields", () => {
    expect(
      () =>
        new AppsOperationRegistry({ list: () => [] }, [
          { appId: "notes", operations: [operation(), operation({ id: "other" })] },
        ]),
    ).toThrow(/duplicate.*tool/iu);
    expect(
      () =>
        new AppsOperationRegistry({ list: () => [] }, [
          {
            appId: "notes",
            operations: [
              operation({
                inputSchema: {
                  type: "object",
                  properties: { token: { type: "string" } },
                  additionalProperties: false,
                },
              }),
            ],
          },
        ]),
    ).toThrow(/reserved/iu);
  });

  it("validates operation arguments with the registered finite schema", () => {
    const registry = new AppsOperationRegistry({ list: () => [] }, [
      {
        appId: "notes",
        operations: [
          operation({
            inputSchema: {
              type: "object",
              properties: { limit: { type: "integer", minimum: 1, maximum: 10 } },
              required: ["limit"],
              additionalProperties: false,
            },
          }),
        ],
      },
    ]);
    expect(registry.validateArguments("notes_pages_list", { limit: 3 })).toEqual({ limit: 3 });
    expect(() => registry.validateArguments("notes_pages_list", { limit: 11 })).toThrow();
  });
});
