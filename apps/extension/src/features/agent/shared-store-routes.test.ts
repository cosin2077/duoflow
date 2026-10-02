import "fake-indexeddb/auto";

import { createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { RpcRouter } from "../../platform/messaging/router";
import { WebAssistDatabase } from "../../platform/storage/database";
import { SharedStoreService } from "./shared-store";
import { registerSharedStoreManagerRoutes } from "./shared-store-routes";

const databases: WebAssistDatabase[] = [];

function setup() {
  const database = new WebAssistDatabase(`shared-store-routes-${crypto.randomUUID()}`);
  databases.push(database);
  const service = new SharedStoreService(database, () => 100);
  const router = registerSharedStoreManagerRoutes(new RpcRouter(), service);
  return { database, service, router };
}

async function invoke(router: RpcRouter, params: unknown) {
  const response = await router.dispatch({
    version: 1,
    id: createId("request"),
    method: "settings.shared-store.execute",
    params,
  });
  if (!response.ok) throw new Error(response.error.message);
  return response.value as Record<string, unknown>;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("shared store settings routes", () => {
  it("lists, pages, previews and revision-deletes both data and memo records", async () => {
    const { service, router } = setup();
    await service.executeData(
      {
        action: "set",
        key: "state",
        value: { progress: "a😀bc" },
        expectedRevision: null,
        confirmed: true,
      },
      { approvalGranted: true },
    );
    await service.executeMemo(
      {
        action: "save",
        title: "handoff",
        content: "a😀bc",
        expectedRevision: null,
        confirmed: true,
      },
      { approvalGranted: true },
    );

    await expect(invoke(router, { action: "list", kind: "data" })).resolves.toMatchObject({
      total: 1,
      items: [{ kind: "data", key: "state", namespace: "global" }],
    });
    const dataRead = await invoke(router, {
      action: "get",
      kind: "data",
      name: "state",
      offset: 0,
      limit: 4,
    });
    expect(dataRead).toMatchObject({
      found: true,
      content: "{\n  ",
      totalChars: expect.any(Number),
      nextOffset: 4,
    });
    const memoRead = await invoke(router, {
      action: "get",
      kind: "memo",
      name: "handoff",
      offset: 0,
      limit: 2,
    });
    expect(memoRead).toMatchObject({
      found: true,
      content: "a😀",
      offset: 0,
      totalChars: 5,
      nextOffset: 3,
    });

    await expect(
      invoke(router, {
        action: "delete",
        kind: "memo",
        name: "handoff",
        namespace: "global",
        expectedRevision: memoRead.revision,
      }),
    ).resolves.toMatchObject({ ok: true, deleted: true });
    await expect(service.executeMemo({ action: "get", title: "handoff" })).resolves.toMatchObject({
      found: false,
    });
  });

  it("rejects stale settings deletes", async () => {
    const { service, router } = setup();
    const saved = await service.executeData(
      { action: "set", key: "state", value: 1, expectedRevision: null, confirmed: true },
      { approvalGranted: true },
    );
    if (!saved || typeof saved !== "object" || !("revision" in saved))
      throw new Error("missing revision");
    await service.executeData(
      {
        action: "set",
        key: "state",
        value: 2,
        expectedRevision: saved.revision as string,
        confirmed: true,
      },
      { approvalGranted: true },
    );
    await expect(
      invoke(router, {
        action: "delete",
        kind: "data",
        name: "state",
        expectedRevision: saved.revision,
      }),
    ).resolves.toMatchObject({ ok: false, code: "revision_conflict" });
  });
});
