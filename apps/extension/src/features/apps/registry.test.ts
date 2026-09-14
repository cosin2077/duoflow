import type { AppsConnectionSummary } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";
import { type AppsOperationDescriptor, AppsOperationRegistry } from "./registry";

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
