import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import { createId, ToolCallSchema } from "@web-assist/contracts";
import { parse } from "acorn";
import { describe, expect, it } from "vitest";
import { upstreamRepository } from "../../../../../scripts/upstream-snapshot.mjs";
import { ConversationManagerApproval } from "./conversation-manager-approval";
import type { DispatchContext } from "./dispatcher";

const commit = "8dcf9eecec288abcf55e9ce8f3055e094d0535aa";
const source = execFileSync(
  "git",
  ["--no-replace-objects", "show", `${commit}:userscript/tampermonkey.web-assist.js`],
  {
    cwd: await upstreamRepository(),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  },
);
const names = new Set([
  "toolApprovalHost",
  "toolApprovalScope",
  "toolApprovalCapabilitySignature",
  "toolApprovalContextAllowed",
  "toolApprovalKey",
  "findStoredToolApproval",
  "rememberToolApproval",
  "toolApprovalPersistable",
  "stableCapabilityText",
  "stableCapabilityHash",
]);
const blocks: string[] = [];
let managerDeclaration = "";
let limitDeclaration = "";
function visit(node: unknown): void {
  if (!node || typeof node !== "object") return;
  const value = node as {
    type?: string;
    id?: { name?: string };
    start?: number;
    end?: number;
    declarations?: Array<{ id: { name?: string } }>;
  };
  if (value.type === "FunctionDeclaration" && value.id?.name && names.has(value.id.name)) {
    blocks.push(source.slice(value.start, value.end));
    return;
  }
  if (value.type === "VariableDeclaration") {
    if (value.declarations?.some(({ id }) => id.name === "EXTENSION_MANAGER_NAMES"))
      managerDeclaration = source.slice(value.start, value.end);
    if (value.declarations?.some(({ id }) => id.name === "TOOL_APPROVAL_MAX_SESSION_ENTRIES"))
      limitDeclaration = source.slice(value.start, value.end);
  }
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const entry of child) visit(entry);
    } else if (child && typeof child === "object") visit(child);
  }
}
visit(parse(source, { ecmaVersion: "latest" }));
if (blocks.length !== names.size || !managerDeclaration || !limitDeclaration)
  throw new Error("Fixed upstream approval functions missing");
interface Descriptor {
  name: string;
  definition: { version: number };
}
interface OracleContext {
  surface: string;
  source: string;
  convId: string;
}
interface Oracle {
  remember(descriptor: Descriptor, context: OracleContext, args: unknown): void;
  permits(descriptor: Descriptor, context: OracleContext, args: unknown): boolean;
  persistable(descriptor: Descriptor): boolean;
  origin(value: string): void;
}
function oracle(): Oracle {
  return runInNewContext(`const sessionToolApprovals = new Map();
let location = {origin:"https://example.test"};
${managerDeclaration}
${limitDeclaration}
${blocks.join("\n")}
const policy={risk:"WRITE"};
({remember:(descriptor,context,args)=>rememberToolApproval("session-approved",descriptor,policy,context,args,{persistable:false}),
permits:(descriptor,context,args)=>findStoredToolApproval(descriptor,policy,context,args,{allowPersistent:false})==="session-approved",
persistable:(descriptor)=>toolApprovalPersistable(descriptor,policy,{}),
origin:(value)=>{location={origin:value};}});`) as Oracle;
}
function local(name: string) {
  const data: Record<string, unknown> = {};
  const service = new ConversationManagerApproval(
    {
      get: async (key) => ({ [key]: data[key] }),
      set: async (items) => {
        Object.assign(data, structuredClone(items));
      },
      remove: async (key) => {
        delete data[key];
      },
    },
    async () => true,
    async () => true,
    async () => true,
  );
  const call = ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name,
    arguments: { action: "create", scope: "site", content: "one" },
    status: "approved",
    approvalGrantId: createId("grant"),
    idempotencyKey: "one",
    definitionDigest: "a".repeat(64),
    capability: {
      scope: "local",
      effect: "reversible-write",
      risk: "high",
      executor: "background",
      replay: "never",
      permissions: [],
    },
    createdAt: 1,
    updatedAt: 1,
    artifactIds: [],
  });
  const context: DispatchContext = {
    mode: "guarded",
    source: "user",
    surface: "agent",
    conversationId: "conv-one",
    site: "https://example.test/page",
    target: {
      tabId: 1,
      frameId: 0,
      documentId: "doc",
      chromeDocumentId: "chrome-doc",
      url: "https://example.test/page",
    },
  };
  return { service, call, context };
}
const managers = [
  "manage_tools",
  "manage_skills",
  "manage_system_prompt",
  "manage_scripts",
  "manage_memory",
];
describe("fixed Client 0.78.13 manager session approval differential", () => {
  it.each(managers)(
    "%s grants the whole manager only after explicit session approval",
    async (name) => {
      const upstream = oracle();
      const h = local(name);
      const descriptor = { name, definition: { version: 1 } };
      const context = { surface: "main", source: "user", convId: "conv-one" };
      await h.service.activateView({
        id: "view",
        uiDocumentId: "ui",
        conversationId: "conv-one",
        revision: 1,
      });
      expect(await h.service.permits(h.call, h.context)).toBe(
        upstream.permits(descriptor, context, h.call.arguments),
      );
      await h.service.allow(h.call, h.context, "view");
      upstream.remember(descriptor, context, h.call.arguments);
      const args = {
        action: "delete",
        scope: "global",
        name: "other",
        id: "other",
        content: "changed",
        parameters: { type: "object" },
      };
      const later = ToolCallSchema.parse({
        ...h.call,
        id: createId("tool"),
        runId: createId("run"),
        arguments: args,
      });
      expect(await h.service.permits(later, h.context)).toBe(true);
      expect(await h.service.permits(later, h.context)).toBe(
        upstream.permits(descriptor, context, args),
      );
      expect(upstream.persistable(descriptor)).toBe(false);
      expect(
        await h.service.permits(ToolCallSchema.parse({ ...later, name: "call_script" }), h.context),
      ).toBe(false);
      expect(
        await h.service.permits(
          ToolCallSchema.parse({ ...later, definitionDigest: "b".repeat(64) }),
          h.context,
        ),
      ).toBe(upstream.permits({ ...descriptor, definition: { version: 2 } }, context, args));
      expect(await h.service.permits(later, { ...h.context, conversationId: "conv-two" })).toBe(
        upstream.permits(descriptor, { ...context, convId: "conv-two" }, args),
      );
      for (const initiator of ["runtime", "subagent", "server-remote", "system"] as const) {
        expect(await h.service.permits(later, { ...h.context, source: initiator })).toBe(
          upstream.permits(descriptor, { ...context, source: initiator }, args),
        );
      }
      upstream.origin("https://other.test");
      expect(
        await h.service.permits(later, { ...h.context, site: "https://other.test/page" }),
      ).toBe(upstream.permits(descriptor, context, args));
    },
  );
  it("records the stronger native switch expiry instead of silently inheriting the upstream Map", async () => {
    const upstream = oracle();
    const h = local("manage_scripts");
    const descriptor = { name: "manage_scripts", definition: { version: 1 } };
    const context = { surface: "main", source: "user", convId: "conv-one" };
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui",
      conversationId: "conv-one",
      revision: 1,
    });
    await h.service.allow(h.call, h.context, "view");
    upstream.remember(descriptor, context, h.call.arguments);
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui",
      conversationId: "conv-two",
      revision: 2,
    });
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui",
      conversationId: "conv-one",
      revision: 3,
    });
    expect(upstream.permits(descriptor, context, h.call.arguments)).toBe(true);
    expect(await h.service.permits(h.call, h.context)).toBe(false);
  });
});
