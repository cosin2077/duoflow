import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import { parse } from "acorn";
import { describe, expect, it } from "vitest";
import { upstreamRepository } from "../../../../../scripts/upstream-snapshot.mjs";
import { ExtensionSourceProtection } from "./extension-source-protection";

const commit = "79969d2fc28219dc318e0c0534d44f97e6715eab";
const source = execFileSync(
  "git",
  ["--no-replace-objects", "show", `${commit}:userscript/tampermonkey.web-assist.js`],
  { cwd: await upstreamRepository(), encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
);
const names = new Set([
  "protectExtensionSource",
  "restoreExtensionSource",
  "extensionSafeSchema",
  "restoreExtensionProtectedJson",
]);
const functions: string[] = [];
function visit(node: unknown): void {
  if (!node || typeof node !== "object") return;
  const value = node as { type?: string; id?: { name?: string }; start?: number; end?: number };
  if (value.type === "FunctionDeclaration" && value.id?.name && names.has(value.id.name)) {
    functions.push(source.slice(value.start, value.end));
    return;
  }
  for (const child of Object.values(node))
    if (Array.isArray(child)) for (const entry of child) visit(entry);
    else if (child && typeof child === "object") visit(child);
}
visit(parse(source, { ecmaVersion: "latest" }));
if (functions.length !== names.size) throw new Error("Fixed upstream protection functions missing");
const oracle = runInNewContext(`const EXTENSION_SOURCE_VIEWS=new Map();let counter=0;
const uid=(prefix)=>prefix+(++counter); const stableCapabilityHash=(value)=>JSON.stringify(value);
const extensionError=(code,message)=>Object.assign(new Error(message),{code});
${functions.join("\n")}
({source:protectExtensionSource,restore:restoreExtensionSource,schema:extensionSafeSchema,restoreSchema:restoreExtensionProtectedJson});`) as {
  source(
    source: string,
    resource: string,
    revision: string,
  ): { source: string; sourceEditToken: string };
  restore(
    source: string,
    current: string,
    resource: string,
    revision: string,
    token: string,
  ): string;
  schema(
    value: unknown,
    resource: string,
    revision: string,
  ): { parameters: unknown; schemaEditToken: string };
  restoreSchema(
    value: unknown,
    current: unknown,
    resource: string,
    revision: string,
    token: string,
  ): unknown;
};
const secret = "fixture-only-parity-key";
describe("fixed 0.76.8 source protection differential", () => {
  it.each([
    `async args=>{const API_KEY='${secret}';return args.value;}`,
    `async()=>{const headers=new Headers();headers.set('Authorization','Bearer ${secret}');return headers;}`,
    `async()=>({password:'${secret}',route:'/v1/files'})`,
  ])("both runtimes mask secrets and restore exact literals with ordinary logic edits", (input) => {
    const native = new ExtensionSourceProtection();
    const upstream = oracle.source(input, "tool:a", "1");
    const local = native.source(input, "tool:a", "1");
    expect(upstream.source).not.toContain(secret);
    expect(local.source).not.toContain(secret);
    expect(native.restoreSource(local.source, input, "tool:a", "1", local.sourceEditToken)).toBe(
      oracle.restore(upstream.source, input, "tool:a", "1", upstream.sourceEditToken),
    );
    for (const view of [upstream, local])
      expect(view.source).toContain(
        input.includes("route") ? "/v1/files" : input.includes("args") ? "args.value" : "headers",
      );
    expect(() =>
      native.restoreSource(
        local.source + local.source,
        input,
        "tool:a",
        "1",
        local.sourceEditToken,
      ),
    ).toThrow();
    expect(() =>
      oracle.restore(
        upstream.source + upstream.source,
        input,
        "tool:a",
        "1",
        upstream.sourceEditToken,
      ),
    ).toThrow();
  });
  it("both runtimes retain ordinary schema and restore protected default/enum values", () => {
    const input = {
      type: "object",
      additionalProperties: false,
      properties: {
        apiKey: { type: "string", default: secret, enum: [secret] },
        mode: { type: "string", enum: ["read", "write"] },
      },
    };
    const native = new ExtensionSourceProtection();
    const upstream = oracle.schema(input, "schema:a", "1");
    const local = native.json(input, "schema:a", "1");
    expect(JSON.stringify(upstream.parameters)).not.toContain(secret);
    expect(JSON.stringify(local.value)).not.toContain(secret);
    expect(JSON.stringify(local.value)).toContain("read");
    expect(native.restoreJson(local.value, input, "schema:a", "1", local.editToken)).toEqual(
      oracle.restoreSchema(upstream.parameters, input, "schema:a", "1", upstream.schemaEditToken),
    );
  });
});
