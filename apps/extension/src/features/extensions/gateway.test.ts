import { describe, expect, it, vi } from "vitest";

import { DynamicExtensionGateway } from "./gateway";

const identity = {
  origin: "https://example.test",
  tabId: 7,
  frameId: 0,
  documentId: "document-1",
};
const tool = {
  name: "inspect_fixture",
  description: "Inspect fixture",
  parameters: { type: "object", properties: {} },
  manifest: {
    dom: "read" as const,
    connectOrigins: [] as string[],
    storage: "none" as const,
    surfaces: ["agent" as const],
    timeoutMs: 10_000,
  },
};

describe("DynamicExtensionGateway", () => {
  it("executes only for the registered origin, tab, frame, and document", async () => {
    const execute = vi.fn(async () => ({ observation: "fixture" }));
    const gateway = new DynamicExtensionGateway();
    const [registered] = await gateway.register(
      identity,
      gateway.captureRegistrationLease(identity),
      [tool],
      new Set(),
      execute,
    );
    if (!registered) throw new Error("registered tool is missing");

    await expect(
      registered.execute(
        { name: tool.name, arguments: {} } as Parameters<typeof registered.execute>[0],
        {
          site: "https://example.test/article",
          target: { ...identity, windowId: 2, url: "https://example.test/article" },
          signal: new AbortController().signal,
        },
      ),
    ).resolves.toEqual({ observation: "fixture" });
    await expect(
      registered.execute(
        { name: tool.name, arguments: {} } as Parameters<typeof registered.execute>[0],
        {
          site: "https://example.test/article",
          target: {
            ...identity,
            windowId: 2,
            documentId: "document-replaced",
            url: "https://example.test/article",
          },
        },
      ),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    expect(execute).toHaveBeenCalledOnce();
  });

  it("aborts in-flight execution when its document registration is removed", async () => {
    let observedSignal: AbortSignal | undefined;
    const gateway = new DynamicExtensionGateway();
    const [registered] = await gateway.register(
      identity,
      gateway.captureRegistrationLease(identity),
      [tool],
      new Set(),
      async (_request) => {
        observedSignal = _request.signal;
        return new Promise(() => undefined);
      },
    );
    if (!registered) throw new Error("registered tool is missing");
    const pending = registered.execute(
      { name: tool.name, arguments: {} } as Parameters<typeof registered.execute>[0],
      {
        site: "https://example.test",
        target: { ...identity, windowId: 2, url: "https://example.test" },
      },
    );
    await vi.waitFor(() => expect(observedSignal).toBeDefined());

    gateway.unregister(identity);

    expect(observedSignal?.aborted).toBe(true);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("aborts every in-flight page tool when page extension access is revoked", async () => {
    const secondIdentity = {
      origin: "https://other.test",
      tabId: 8,
      frameId: 0,
      documentId: "document-2",
    };
    const observedSignals: AbortSignal[] = [];
    const gateway = new DynamicExtensionGateway();
    const [first] = await gateway.register(
      identity,
      gateway.captureRegistrationLease(identity),
      [tool],
      new Set(),
      async ({ signal }) => {
        observedSignals.push(signal);
        return new Promise(() => undefined);
      },
    );
    const [second] = await gateway.register(
      secondIdentity,
      gateway.captureRegistrationLease(secondIdentity),
      [tool],
      new Set(),
      async ({ signal }) => {
        observedSignals.push(signal);
        return new Promise(() => undefined);
      },
    );
    if (!first || !second) throw new Error("registered tools are missing");
    const calls = [
      first.execute({ name: tool.name, arguments: {} } as Parameters<typeof first.execute>[0], {
        site: "https://example.test",
        target: { ...identity, windowId: 2, url: "https://example.test" },
      }),
      second.execute({ name: tool.name, arguments: {} } as Parameters<typeof second.execute>[0], {
        site: "https://other.test",
        target: { ...secondIdentity, windowId: 2, url: "https://other.test" },
      }),
    ];
    await vi.waitFor(() => expect(observedSignals).toHaveLength(2));

    expect(gateway.unregisterAll()).toBe(2);

    expect(observedSignals.every(({ aborted }) => aborted)).toBe(true);
    await Promise.all(
      calls.map((call) => expect(call).rejects.toMatchObject({ name: "AbortError" })),
    );
  });

  it("rejects a late page tool registration whose access lease was revoked", async () => {
    const gateway = new DynamicExtensionGateway();
    const lease = gateway.captureRegistrationLease(identity);

    gateway.unregisterAll();

    await expect(
      gateway.register(identity, lease, [tool], new Set(), async () => ({ observation: "late" })),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("reports reserved and duplicate page tool names instead of dropping them silently", async () => {
    const gateway = new DynamicExtensionGateway();
    const registered = await gateway.register(
      identity,
      gateway.captureRegistrationLease(identity),
      [
        { ...tool, name: "reserved_tool" },
        { ...tool, name: "kept_tool" },
        { ...tool, name: "kept_tool" },
      ],
      new Set(["reserved_tool"]),
      async () => ({ observation: "ok" }),
    );

    expect(registered.map(({ definition }) => definition.name)).toEqual(["kept_tool"]);
    expect(gateway.rejectedTools(identity)).toEqual([
      { name: "reserved_tool", reason: "reserved" },
      { name: "kept_tool", reason: "duplicate" },
    ]);
  });

  it("does not invalidate another tab's page tool lease on targeted tab removal", async () => {
    const gateway = new DynamicExtensionGateway();
    const other = {
      origin: "https://other.test",
      tabId: 8,
      frameId: 0,
      documentId: "document-2",
    };
    const otherLease = gateway.captureRegistrationLease(other);

    gateway.unregisterTab(identity.tabId);

    await expect(
      gateway.register(other, otherLease, [tool], new Set(), async () => ({ observation: "ok" })),
    ).resolves.toHaveLength(1);
  });
});
