import "fake-indexeddb/auto";

import { createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { RpcRouter } from "../../platform/messaging/router";
import { GlobalJsonFileSystem } from "./global-json";
import { registerGlobalJsonManagerRoutes } from "./global-json-routes";

const databases: WebAssistDatabase[] = [];

function createRouter() {
  const database = new WebAssistDatabase(`global-json-routes-${crypto.randomUUID()}`);
  databases.push(database);
  return registerGlobalJsonManagerRoutes(new RpcRouter(), new GlobalJsonFileSystem(database));
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("global JSON management routes", () => {
  it("exposes directory reads to the trusted settings route and rejects writes", async () => {
    const router = createRouter();
    const response = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "settings.global-json.execute",
      params: { action: "list", offset: 0, limit: 10 },
    });

    expect(response).toMatchObject({ ok: true, value: { ok: true, total: 0, items: [] } });
    await expect(
      router.dispatch({
        version: 1,
        id: createId("request"),
        method: "settings.global-json.execute",
        params: { action: "write", namespace: "global", key: "unsafe", value: "{}" },
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
  });
});
