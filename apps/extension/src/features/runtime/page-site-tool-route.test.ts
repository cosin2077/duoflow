import { createId, type SettingsSnapshot, SettingsSnapshotSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { DocumentRegistry } from "../supervisor/document-registry";
import { createPageSiteToolRoute } from "./page-site-tool-route";
import {
  normalizeSiteToolRegistration,
  SITE_TOOL_REGISTRATION_APPROVAL_STORAGE_KEY,
  SITE_TOOL_REGISTRATION_SESSION_STORAGE_KEY,
  SiteToolRegistrationInputSchema,
  SiteToolRegistrationStore,
} from "./site-tool-registration";

const extensionId = "extension-id";
const origin = "https://example.test";

function enabledSettings(): SettingsSnapshot {
  return SettingsSnapshotSchema.parse({
    providers: { profiles: [] },
    permissions: {
      enhancedControl: { enabled: true, acknowledgedAt: 1 },
      pageExtensions: { enabled: true, acknowledgedAt: 1 },
    },
  });
}

function createStore() {
  const local = new Map<string, unknown>();
  const session = new Map<string, unknown>();
  const area = (values: Map<string, unknown>) => ({
    async get(key: string) {
      return values.has(key) ? { [key]: values.get(key) } : {};
    },
    async set(items: Record<string, unknown>) {
      for (const [key, value] of Object.entries(items)) values.set(key, value);
    },
    async remove(key: string) {
      values.delete(key);
    },
  });
  const store = new SiteToolRegistrationStore(area(local), area(session));
  return { store, local, session };
}

function registration(input: {
  implementation?: string;
  name?: string;
  persist?: boolean;
  replace?: boolean;
  runtime?: "page" | "privileged";
}) {
  return {
    persist: input.persist ?? false,
    replace: input.replace ?? false,
    context: { source: "fixture" },
    tools: [
      {
        name: input.name ?? "read_page_data",
        description: "从页面读取测试数据",
        parameters: { type: "object", properties: {} },
        implementation: input.implementation ?? "async (args) => ({ ok: true, args })",
        implementationKind: "string" as const,
        runtime: input.runtime ?? "page",
        connectOrigins: [] as string[],
        manifest: {
          dom: "read" as const,
          connectOrigins: [] as string[],
          storage: "none" as const,
          surfaces: ["agent" as const],
          timeoutMs: 10_000,
        },
      },
    ],
  };
}

describe("page site tool registration route", () => {
  function setup(options: { approval?: (signal: AbortSignal) => Promise<boolean> } = {}) {
    const documents = new DocumentRegistry();
    documents.register({
      tabId: 7,
      frameId: 0,
      documentId: "internal-document",
      chromeDocumentId: "chrome-document",
      url: `${origin}/article`,
      navigationEpoch: 1,
      registeredAt: 1,
    });
    const { store, local, session } = createStore();
    let settings = enabledSettings();
    const approvals = {
      request: vi.fn(async (request: { signal: AbortSignal }) =>
        options.approval ? options.approval(request.signal) : true,
      ),
    };
    const route = createPageSiteToolRoute({
      extensionId,
      documents,
      settings: { getSnapshot: async () => settings },
      registrations: store,
      approvals,
      builtInNames: new Set(["page_snapshot"]),
    });
    const sender = {
      id: extensionId,
      tab: { id: 7 },
      frameId: 0,
      documentId: "chrome-document",
      url: `${origin}/article`,
    };
    const invoke = async (input = registration({})) => {
      const pending = route(
        {
          version: 1,
          id: createId("request"),
          method: "page.site-tools.register",
          params: { documentId: "internal-document", registration: input },
        },
        sender,
      );
      if (pending === undefined) throw new Error("site tool route did not handle registration");
      return pending;
    };
    return {
      approvals,
      documents,
      invoke,
      local,
      session,
      setSettings(value: SettingsSnapshot) {
        settings = value;
      },
      store,
    };
  }

  it("binds approved privileged code to the Chrome document and exact origin", async () => {
    const { approvals, invoke, store, local } = setup();
    const result = await invoke(registration({ runtime: "privileged" }));

    expect(result).toMatchObject({ ok: true, value: { approved: true } });
    expect(approvals.request).toHaveBeenCalledWith(
      expect.objectContaining({
        origin,
        toolName: "register_site_tools",
        target: { tabId: 7, frameId: 0, documentId: "chrome-document" },
        arguments: expect.objectContaining({
          tools: [
            expect.objectContaining({ implementation: "async (args) => ({ ok: true, args })" }),
          ],
        }),
      }),
    );
    expect(await store.listSessionTools(origin, "internal-document")).toHaveLength(1);
    expect(await store.listPersistent(origin)).toEqual([]);
    expect(local.has(SITE_TOOL_REGISTRATION_APPROVAL_STORAGE_KEY)).toBe(true);
  });

  it("persists strings only after approval and replaces the previous same-name record", async () => {
    const { invoke, store } = setup();
    await invoke(registration({ persist: true, implementation: "async () => 'first'" }));
    await invoke(
      registration({
        persist: true,
        replace: true,
        implementation: "async () => 'second'",
      }),
    );

    await expect(store.listPersistent(origin)).resolves.toMatchObject([
      { name: "read_page_data", implementation: "async () => 'second'" },
    ]);
  });

  it("treats a reordered connectOrigins and padded text as the same registration", async () => {
    const { approvals, invoke, store } = setup();
    const base = registration({ runtime: "privileged" });
    const tool = base.tools.at(0);
    if (!tool) throw new Error("fixture tool is missing");
    const withOrigins = (connectOrigins: string[], description = tool.description) => ({
      persist: false,
      replace: false,
      context: { source: "fixture" },
      tools: [
        {
          ...tool,
          description,
          connectOrigins,
          manifest: { ...tool.manifest, connectOrigins },
        },
      ],
    });
    await expect(
      invoke(withOrigins(["https://a.example", "https://b.example"])),
    ).resolves.toMatchObject({ ok: true });

    // 同一份注册换个 origins 顺序、给 description 加首尾空白：不应被判成「已登记且不同」。
    const reordered = withOrigins(
      ["https://b.example", "https://a.example"],
      `  ${tool.description}  `,
    );
    await expect(invoke(reordered)).resolves.toMatchObject({ ok: true });
    // 归一化后 manifest 文本一致，因此不会重复弹审批。
    expect(approvals.request).toHaveBeenCalledTimes(1);
    expect((await store.listPersistent(origin)).length).toBe(0);
  });

  it("asks again when the implementation changes", async () => {
    const { approvals, invoke } = setup();
    const first = await invoke(registration({ implementation: "async () => 'first'" }));
    const second = await invoke(registration({ implementation: "async () => 'second'" }));

    expect(first).toMatchObject({ ok: true, value: { approved: true } });
    expect(second).toMatchObject({ ok: true, value: { approved: true } });
    expect(approvals.request).toHaveBeenCalledTimes(2);
    expect(
      (first as { value: { toolDigests: Record<string, string> } }).value.toolDigests,
    ).not.toEqual((second as { value: { toolDigests: Record<string, string> } }).value.toolDigests);
  });

  it("rejects built-in conflicts before opening an approval", async () => {
    const { approvals, invoke } = setup();
    const input = registration({ name: "page_snapshot" });
    expect(SiteToolRegistrationInputSchema.safeParse(input)).toMatchObject({ success: true });
    expect(normalizeSiteToolRegistration(origin, input).origin).toBe(origin);
    const result = await invoke(input);

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_CONFIGURATION",
        message: "工具 page_snapshot 与扩展现有工具冲突",
      },
    });
    expect(approvals.request).not.toHaveBeenCalled();
  });

  it("invalidates a pending approval when the page extension permission is revoked", async () => {
    let decide: ((approved: boolean) => void) | undefined;
    let signal: AbortSignal | undefined;
    const { invoke, setSettings, store } = setup({
      approval: (requestSignal) =>
        new Promise<boolean>((resolve) => {
          signal = requestSignal;
          decide = resolve;
        }),
    });
    const pending = invoke(registration({ runtime: "privileged" }));
    await vi.waitFor(() => expect(decide).toBeTypeOf("function"));

    setSettings(
      SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
        permissions: {
          enhancedControl: { enabled: true, acknowledgedAt: 1 },
          pageExtensions: { enabled: false },
        },
      }),
    );
    const clearing = store.clearAll();
    expect(signal?.aborted).toBe(true);
    decide?.(true);
    await clearing;

    expect(await pending).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(await store.listPersistent(origin)).toEqual([]);
    expect(await store.listSessionTools(origin, "internal-document")).toEqual([]);
  });

  it("clears session registrations with their document lifecycle", async () => {
    const { invoke, store, session } = setup();
    await invoke(registration({ runtime: "privileged" }));
    expect(session.has(SITE_TOOL_REGISTRATION_SESSION_STORAGE_KEY)).toBe(true);

    await store.clearDocument("internal-document");
    expect(await store.listSessionTools(origin, "internal-document")).toEqual([]);
  });
});
