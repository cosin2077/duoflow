import { createId, domainError } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { RpcRouter } from "../../platform/messaging/router";
import { CompanionBackupService } from "./backup";
import { registerCompanionRoutes } from "./routes";

describe("companion routes", () => {
  it("rejects native backup calls when the companion permission is revoked", async () => {
    const call = vi.fn(async () => ({ bytes: 1 }));
    const backup = new CompanionBackupService({
      createEncryptedBackup: async () => new Uint8Array([1]),
      restoreEncryptedBackup: async () => undefined,
      call,
    });
    const router = registerCompanionRoutes(new RpcRouter(), backup, async () => {
      throw domainError("PERMISSION_DENIED", "Companion permission is disabled");
    });

    const response = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "companion.backup",
      params: { passphrase: "password" },
    });

    expect(response).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(call).not.toHaveBeenCalled();
  });
});
