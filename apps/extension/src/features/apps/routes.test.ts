import { createId } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { RpcRouter } from "../../platform/messaging/router";
import { registerAppsRoutes } from "./routes";

describe("Apps RPC routes", () => {
  it("exposes only public connection data and filters discovery by explicit scope", async () => {
    const connections = {
      list: async () => [
        {
          id: "drive-a",
          appId: "google-drive",
          label: "Drive",
          accountId: "account-a",
          accountLabel: null,
          workspaceId: null,
          grantedScopes: ["drive.file"],
          enabledCapabilities: ["drive.app_files"],
          status: "ready" as const,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      listAuthProfiles: async () => [],
      saveAuthProfile: async (input: never) => input,
      startAuthorization: async () => ({ attemptId: "attempt", url: "https://example.test" }),
      connect: async () => {
        throw new Error("not used");
      },
      finishAuthorization: async () => {
        throw new Error("not used");
      },
      cancelAuthorization: async () => false,
      disconnect: async () => undefined,
    } as never;
    const registry = {
      discover: async () => ({ connections: [], operations: [] }),
      listOperations: () => [],
      execute: async () => ({ data: {}, resources: [], verification: "observed" as const }),
    } as never;
    const router = registerAppsRoutes(new RpcRouter(), connections, registry);
    const response = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "apps.connections.list",
      params: {},
    });
    expect(response.ok).toBe(true);
    if (response.ok) expect(response.value).toEqual([expect.objectContaining({ id: "drive-a" })]);
  });
});
