import {
  CanonicalMessageSchema,
  canonicalSha256Digest,
  createId,
  ToolCallSchema,
  ToolDefinitionSchema,
  toolDefinitionDigest,
} from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import { projectExtensionCallArguments } from "./extension-call-protection";

import { GrantService, type SessionStorageArea } from "./grants";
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
  it("signs restored execution parameters while keeping persisted approval parameters redacted", async () => {
    const storage = memoryStorage();
    const protection = createSessionToolCallProtection(storage);
    const original = await downloadCall();
    const visible = await protection.protect(original);
    const execution = await protection.restore(visible);
    const grants = new GrantService(storage);
    const grant = await grants.issue({
      runId: visible.runId,
      sitePattern: "https://fixture.test/*",
      capabilities: [visible.name],
      definitionDigest: visible.definitionDigest,
      toolCallId: visible.id,
      requestDigest: await canonicalSha256Digest({
        arguments: execution.arguments,
        approvalContext: execution.approvalContext ?? null,
      }),
      ttlMs: 10000,
      replayAllowed: false,
    });
    const approved = { ...visible, approvalGrantId: grant.id };
    expect(JSON.stringify(approved.arguments)).not.toContain("secret-token");
    expect(
      await grants.verify(grant.id, await protection.restore(approved), "https://fixture.test"),
    ).toBe(true);
    expect(
      await grants.verify(
        grant.id,
        { ...execution, arguments: { ...execution.arguments, url: "https://other.test/file" } },
        "https://fixture.test",
      ),
    ).toBe(false);
  });
  it("hides executable extension secrets in calls/messages and restores only the bound session arguments", async () => {
    const protection = createSessionToolCallProtection(memoryStorage());
    const original = await downloadCall();
    const call = ToolCallSchema.parse({
      ...original,
      name: "manage_tools",
      arguments: {
        action: "create",
        scope: "global",
        tool: {
          name: "fixture",
          implementation: "async()=>{const token='fixture-private-value';return token}",
          description: "use fixture-private-value",
          parameters: { properties: { apiKey: { default: "fixture-private-value" } } },
        },
      },
    });
    const protectedCall = await protection.protect(call);
    expect(JSON.stringify(protectedCall)).not.toContain("fixture-private-value");
    const diagnostic = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: createId("conversation"),
      role: "assistant",
      content: "",
      unexecutedToolCalls: [
        { executed: false, id: "partial", name: call.name, arguments: call.arguments },
      ],
      createdAt: 1,
      updatedAt: 1,
    });
    expect(JSON.stringify(protection.sanitizeMessage(diagnostic))).not.toContain(
      "fixture-private-value",
    );
    expect(
      await protection.restore({
        ...protectedCall,
        arguments: Object.fromEntries(Object.entries(protectedCall.arguments).reverse()),
      }),
    ).toEqual(call);
    expect(await protection.restore(protectedCall)).toEqual(call);
    expect(await protection.protect(protectedCall)).toEqual(protectedCall);
    await expect(
      protection.restore({
        ...protectedCall,
        arguments: { ...protectedCall.arguments, action: "update" },
      }),
    ).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
    await protection.clear(call.id);
    await expect(protection.restore(protectedCall)).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
    });
  });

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

  it("redacts nested secrets from ordinary persisted calls and restores only the bound arguments", async () => {
    const secret = "fixture-generic-private-value";
    const protection = createSessionToolCallProtection(memoryStorage());
    const original = ToolCallSchema.parse({
      ...(await downloadCall()),
      name: "fetch_url",
      arguments: {
        url: "https://example.test/",
        request: { password: secret, nested: { apiKey: secret } },
      },
    });

    const protectedCall = await protection.protect(original);
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: createId("conversation"),
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: original.idempotencyKey,
          name: original.name,
          arguments: original.arguments,
        },
      ],
      toolCallIds: [original.id],
      createdAt: 1,
      updatedAt: 1,
    });
    const sanitizedMessage = protection.sanitizeMessage(message);

    expect(JSON.stringify(protectedCall.arguments)).not.toContain(secret);
    expect(JSON.stringify(sanitizedMessage)).not.toContain(secret);
    expect(protectedCall.arguments).toMatchObject({
      request: { password: "[已脱敏]", nested: { apiKey: "[已脱敏]" } },
      protectedArguments: true,
    });
    await expect(protection.restore(protectedCall)).resolves.toEqual(original);
    await expect(
      protection.restore({
        ...protectedCall,
        arguments: { ...protectedCall.arguments, url: "https://attacker.test/" },
      }),
    ).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
  });
});

it("redacts nested management source in unresolved proxy stream diagnostics", () => {
  const secret = "fixture-proxy-private-value";
  const projected = projectExtensionCallArguments("call_tool", {
    name: "manage_tools",
    arguments: {
      action: "create",
      tool: {
        implementation: `async()=>{const token='${secret}';return token}`,
        parameters: { apiKey: secret },
      },
    },
  });
  expect(JSON.stringify(projected)).not.toContain(secret);
  expect(projected?.name).toBe("manage_tools");
});

it.each(["download_file", "llm_process"])(
  "hides all nested proxy headers for %s including arbitrary header names",
  (name) => {
    const secret = "fixture-header-private-value";
    expect(
      JSON.stringify(
        projectExtensionCallArguments("call_tool", {
          name,
          arguments: { headers: { "x-auth-custom": secret } },
        }),
      ),
    ).not.toContain(secret);
  },
);

it("labels omitted executable history as non-source without altering trusted input", () => {
  const input = { action: "create", hook: { source: "async()=>{", name: "Fixture" } };
  const projected = projectExtensionCallArguments("manage_scripts", input);
  expect(JSON.stringify(projected)).toContain("仅为记录投影");
  expect(JSON.stringify(projected)).toContain("禁止回写");
  expect(input.hook.source).toBe("async()=>{");
});

it("preserves numeric token-count/budget parameters while still redacting credential tokens", async () => {
  const protection = createSessionToolCallProtection(memoryStorage());
  const original = ToolCallSchema.parse({
    ...(await downloadCall()),
    name: "file_system",
    arguments: {
      action: "read",
      path: "notes.md",
      maxOutputTokens: 4096,
      tokenBudget: 8192,
      accessToken: "secret-access-token",
      token: "secret-raw-token",
    },
  });

  const protectedCall = await protection.protect(original);
  expect(protectedCall.arguments).toMatchObject({
    maxOutputTokens: 4096,
    tokenBudget: 8192,
    accessToken: "[已脱敏]",
    token: "[已脱敏]",
  });

  const projected = projectExtensionCallArguments("call_tool", {
    name: "llm_process",
    arguments: {
      maxOutputTokens: 2048,
      tokenLimit: 16000,
      authToken: "secret-auth-token",
    },
  });
  expect(projected).toMatchObject({
    name: "llm_process",
    arguments: {
      maxOutputTokens: 2048,
      tokenLimit: 16000,
      authToken: "[已脱敏]",
    },
  });
});
