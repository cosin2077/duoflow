import "fake-indexeddb/auto";
import { writeFile } from "node:fs/promises";
import { it } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { registerEnhancedControlTool } from "../enhanced-control/tool";
import { createBrowserToolRegistry } from "./tools";

it("exports the actual registry without executing tools", async () => {
  const db = new WebAssistDatabase(`contract-inventory-${crypto.randomUUID()}`);
  const unused = async () => { throw new Error("inventory must not execute tools"); };
  const registry = createBrowserToolRegistry(unused, { navigateRun: unused, openRunTab: unused, goBack: unused, waitForDocument: unused }, {
    database: db, search: {}, fetch, cdp: {}, downloads: {}, clearConsoleLogs: unused, flushConsoleLogs: unused,
    artifacts: {}, runSubAgent: unused, requestCompaction: unused, isPageModificationEnabled: unused,
    agentConfig: {}, scripts: { manager: {}, execute: unused }, legacyAnnotationTools: false,
    nativeBrowser: { cookies: {}, notifications: {}, clipboard: {}, runtime: {} },
  } as never);
  registerEnhancedControlTool(registry, {} as never);
  await writeFile("/private/tmp/web-assist-contracts-local-0796.json", JSON.stringify(registry.definitions()));
  await db.delete();
});
