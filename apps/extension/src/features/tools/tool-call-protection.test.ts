import {
  CanonicalMessageSchema,
  createId,
  ToolCallSchema,
  ToolDefinitionSchema,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import type { SessionStorageArea } from "./grants";
import { createSessionToolCallProtection } from "./tool-call-protection";

function memoryStorage(): SessionStorageArea {
  const values: Record<string, unknown> = {};
  return {
    async get(key) {
      return key in values ? { [key]: values[key] } : {};
    },
    async set(items) {
      Object.assign(values, items);
    },
    async remove(key) {
      delete values[key];
    },
  };
}

const definition = ToolDefinitionSchema.parse({
  name: "download_file",
  description: "Download a file",
  parameters: { type: "object" },
  capability: {
    scope: "browser",
    effect: "external-write",
    risk: "high",
    executor: "background",
    replay: "never",
    permissions: ["downloads"],
  },
  runtime: { outputTrust: "web", timeoutMs: 30_000, surfaces: ["agent"] },
});

async function downloadCall() {
  return ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name: definition.name,
    arguments: {
      url: "https://cdn.example.test/private.pdf",
      headers: {
        Authorization: "Bearer secret-token",
        Cookie: "sid=secret-cookie",
        Empty: "",
      },
      saveAs: true,
    },
    capability: definition.capability,
    definitionDigest: await toolDefinitionDigest(definition),
    status: "planned",
    idempotencyKey: "provider-download-1",
    createdAt: 1,
    updatedAt: 1,
  });
}

describe("session tool call protection", () => {
  it("keeps download header values out of persisted calls and messages", async () => {
    const protection = createSessionToolCallProtection(memoryStorage());
    const call = await downloadCall();
    const protectedCall = await protection.protect(call);
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: createId("conversation"),
      role: "assistant",
      content: "",
      toolCalls: [{ id: "provider-download-1", name: call.name, arguments: call.arguments }],
      toolCallIds: [call.id],
      createdAt: 1,
      updatedAt: 1,
    });
    const sanitizedMessage = protection.sanitizeMessage(message);

    expect(protectedCall.arguments).toEqual({
      url: "https://cdn.example.test/private.pdf",
      headerNames: ["Authorization", "Cookie"],
      saveAs: true,
    });
    expect(sanitizedMessage.toolCalls?.[0]?.arguments).toEqual(protectedCall.arguments);
    expect(JSON.stringify({ protectedCall, sanitizedMessage })).not.toContain("secret-token");
    expect(JSON.stringify({ protectedCall, sanitizedMessage })).not.toContain("secret-cookie");

    await expect(protection.restore(protectedCall)).resolves.toMatchObject({
      arguments: {
        url: "https://cdn.example.test/private.pdf",
        headers: {
          Authorization: "Bearer secret-token",
          Cookie: "sid=secret-cookie",
        },
        saveAs: true,
      },
    });
    await protection.clear(call.id);
    await expect(protection.restore(protectedCall)).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
    });
  });

  it("keeps one-time LLM header values in session storage and restores them only for execution", async () => {
    const protection = createSessionToolCallProtection(memoryStorage());
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "llm_process",
      arguments: {
        instruction: "process",
        headers: { "x-request-token": "private-request-secret" },
      },
      capability: definition.capability,
      definitionDigest: await toolDefinitionDigest(definition),
      status: "planned",
      idempotencyKey: "provider-llm-process-1",
      createdAt: 1,
      updatedAt: 1,
    });

    const protectedCall = await protection.protect(call);
    expect(protectedCall.arguments).toEqual({
      instruction: "process",
      headerNames: ["x-request-token"],
    });
    expect(JSON.stringify(protectedCall)).not.toContain("private-request-secret");
    await expect(protection.restore(protectedCall)).resolves.toMatchObject({
      arguments: {
        instruction: "process",
        headers: { "x-request-token": "private-request-secret" },
      },
    });
    await protection.clear(call.id);
    await expect(protection.restore(protectedCall)).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
    });
  });
});
