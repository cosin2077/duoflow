import "fake-indexeddb/auto";
import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import { createId, SettingsSnapshotSchema, ToolCallSchema } from "@web-assist/contracts";
import { parse } from "acorn";
import { afterEach, describe, expect, it } from "vitest";
import { upstreamRepository } from "../../../../../scripts/upstream-snapshot.mjs";
import { WebAssistDatabase } from "../../platform/storage/database";
import { SettingsStore } from "../../platform/storage/settings";
import { MemoryService } from "../research/memory";
import { ToolRegistry } from "../tools/registry";
import { registerMemoryTools } from "./memory-tools";

const commit = "79969d2fc28219dc318e0c0534d44f97e6715eab";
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
  "manageMemory",
  "memoryRecordEntries",
  "savedMemoryRecords",
  "legacyMemoryId",
  "latestMemoryForScope",
  "memoryRecordsPatch",
  "extensionPage",
  "extensionScopes",
  "assertExtensionVersion",
  "extensionError",
  "assertExtensionSurface",
]);
const functions: string[] = [];
function visit(node: unknown): void {
  if (!node || typeof node !== "object") return;
  const value = node as { type?: string; id?: { name?: string }; start?: number; end?: number };
  if (value.type === "FunctionDeclaration" && value.id?.name && names.has(value.id.name)) {
    functions.push(source.slice(value.start, value.end));
    return;
  }
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) for (const entry of child) visit(entry);
    else if (child && typeof child === "object") visit(child);
  }
}
visit(parse(source, { ecmaVersion: "latest" }));
if (functions.length !== names.size) throw new Error("Fixed upstream Memory functions missing");

interface RecordProjection {
  id: string;
  scope: string;
  title: string;
  content: string;
  active: boolean;
  revision: number;
}
interface Result {
  ok: boolean;
  code?: string;
  count?: number;
  nextOffset?: number | null;
  records?: RecordProjection[];
  items?: RecordProjection[];
  record?: RecordProjection;
  deleted?: boolean;
}
function oracle() {
  // Only the host storage, lock, approval and bounded-body adapters are fixtures.
  // The actual manager, index, search, revision and pagination functions come from Git.
  return runInNewContext(`
    const location={host:"example.test"};const GM_SETTINGS_KEY="settings";
    const chatSettings={memoryRaw:"old fact\\nretained fact",memoryRecordsRaw:"[]",siteMemoryRaw:"site fact",siteMemoryRecordsRaw:"[]"};
    const gmGet=()=>chatSettings;const loadSiteData=()=>({"example.test":{memory:chatSettings.siteMemoryRaw,memoryRecordsRaw:chatSettings.siteMemoryRecordsRaw}});
    let count=0;const uid=prefix=>prefix+(++count);
    const statusText=(value,max)=>String(value??"").trim().slice(0,max);
    const firstSentence=(value,max)=>String(value).trim().slice(0,max);
    const fileSystemAssertSignal=signal=>signal?.throwIfAborted();const assertSharedStoreReadable=()=>{};
    const needConfirm=()=>({ok:false,code:"confirmation_required"});
    const withSharedStoreMutationLock=async callback=>callback();
    const saveSettings=patch=>{Object.assign(chatSettings,patch);return true;};
    const applyRemoteSettingsToUi=()=>{};const boundedExtensionBody=async body=>body;
    ${functions.join("\n")}
    ({run:manageMemory,text:scope=>latestMemoryForScope(scope)});
  `) as { run(args: Record<string, unknown>): Promise<Result>; text(scope: string): string };
}
const databases: WebAssistDatabase[] = [];
afterEach(async () => {
  for (const database of databases.splice(0)) await database.delete();
});
function native() {
  const database = new WebAssistDatabase(`memory-parity-${crypto.randomUUID()}`);
  databases.push(database);
  let snapshot = SettingsSnapshotSchema.parse({
    providers: { profiles: [] },
    extensions: {
      globalMemory: "old fact\nretained fact",
      siteMemory: { "example.test": "site fact" },
    },
  });
  const store = new SettingsStore({
    get: async (key) => ({ [key]: snapshot }),
    set: async (values) => {
      snapshot = SettingsSnapshotSchema.parse(Object.values(values)[0]);
    },
    remove: async () => undefined,
    setAccessLevel: async () => undefined,
  });
  const registry = registerMemoryTools(new ToolRegistry(), new MemoryService(database), {
    load: () => store.getSnapshot(),
    updateSnapshot: (update, beforeCommit) =>
      store.updateSnapshotForAgentConfig(update, beforeCommit),
    saveAgent: async () => snapshot,
    saveProvider: async () => snapshot,
    saveCapabilities: async () => snapshot,
    saveServices: async () => snapshot,
    saveExtensions: async () => snapshot,
  });
  const tool = registry.get("manage_memory");
  if (!tool) throw new Error("Missing Memory manager");
  return {
    text: (scope: string) =>
      scope === "global"
        ? snapshot.extensions.globalMemory
        : (snapshot.extensions.siteMemory["example.test"] ?? ""),
    run: async (args: Record<string, unknown>): Promise<Result> =>
      JSON.parse(
        (
          await tool.execute(
            ToolCallSchema.parse({
              id: createId("tool"),
              runId: createId("run"),
              name: "manage_memory",
              arguments: args,
              definitionDigest: "a".repeat(64),
              capability: tool.definition.capability,
              status: "planned",
              idempotencyKey: crypto.randomUUID(),
              createdAt: 1,
              updatedAt: 1,
            }),
            {
              site: "https://example.test/",
              source: "user",
              surface: "agent",
              approvalGranted: true,
            },
          )
        ).observation,
      ),
  };
}
function common(record: RecordProjection | undefined) {
  if (!record) throw new Error("Missing Memory record");
  const { scope, content, active, revision } = record;
  return { scope, content, active, revision };
}
describe("fixed 0.76.8 Memory differential", () => {
  it("agrees on legacy content CRUD, inactive read/search and exact deletion", async () => {
    const a = oracle(),
      b = native();
    for (const scope of ["global", "site"]) {
      const original = scope === "global" ? "old fact" : "site fact";
      const run = async (api: ReturnType<typeof oracle>) => {
        const list = await api.run({ action: "list", scope, limit: 1 });
        expect(list).toMatchObject({ ok: true, count: scope === "global" ? 2 : 1 });
        const id = list.records?.[0]?.id;
        const got = await api.run({ action: "get", scope, id });
        expect(got.record?.content).toBe(original);
        let changed = await api.run({
          action: "update",
          scope,
          id,
          expected_revision: got.record?.revision,
          content: "new fact",
          confirmed: true,
        });
        changed = await api.run({
          action: "disable",
          scope,
          id,
          expected_revision: changed.record?.revision,
          confirmed: true,
        });
        const inactive = await api.run({ action: "get", scope, id });
        const search = await api.run({
          action: "search",
          scope,
          query: "new fact",
          includeInactive: true,
        });
        expect(search.items).toContainEqual(expect.objectContaining({ id, active: false }));
        const enabled = await api.run({
          action: "enable",
          scope,
          id,
          expected_revision: inactive.record?.revision,
          confirmed: true,
        });
        await api.run({
          action: "delete",
          scope,
          id,
          expected_revision: enabled.record?.revision,
          confirmed: true,
        });
        return {
          disabled: common(inactive.record),
          enabled: common(enabled.record),
          text: api.text(scope),
        };
      };
      expect(await run(b)).toEqual(await run(a));
    }
  });
  it("agrees on create active=false, paging, title edits and batch removal across scopes", async () => {
    const a = oracle(),
      b = native();
    const run = async (api: ReturnType<typeof oracle>) => {
      const created = await api.run({
        action: "create",
        scope: "global",
        content: "private preference",
        title: "Preference",
        active: false,
        confirmed: true,
      });
      expect(api.text("global")).not.toContain("private preference");
      const updated = await api.run({
        action: "update",
        scope: "global",
        id: created.record?.id,
        title: "New title",
        expected_revision: 1,
        confirmed: true,
      });
      expect(updated.record?.title).toBe("New title");
      const list = await api.run({ action: "list", scope: "all", offset: 1, limit: 1 });
      expect(list).toMatchObject({ count: 4, nextOffset: 2 });
      const search = await api.run({
        action: "search",
        scope: "all",
        query: "fact",
        offset: 1,
        limit: 1,
      });
      expect(search).toMatchObject({ count: 3, nextOffset: 2 });
      await api.run({ action: "delete", scope: "both", contains: "fact", confirmed: true });
      return { record: common(updated.record), global: api.text("global"), site: api.text("site") };
    };
    expect(await run(b)).toEqual(await run(a));
  });
});
