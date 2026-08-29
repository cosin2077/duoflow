import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { companionPermissionRevoked, revokeCompanionPermission } from "./permission-revocation";

function settings(enabled: boolean) {
  const base = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });
  return SettingsSnapshotSchema.parse({
    ...base,
    permissions: {
      ...base.permissions,
      companion: enabled ? { enabled: true, acknowledgedAt: 1 } : { enabled: false },
    },
  });
}

describe("Companion permission revocation", () => {
  it("detects only enabled-to-disabled storage transitions", () => {
    expect(
      companionPermissionRevoked({ oldValue: settings(true), newValue: settings(false) }),
    ).toBe(true);
    expect(
      companionPermissionRevoked({ oldValue: settings(false), newValue: settings(true) }),
    ).toBe(false);
    expect(
      companionPermissionRevoked({ oldValue: settings(false), newValue: settings(false) }),
    ).toBe(false);
  });

  it("disconnects the host before removing Chrome nativeMessaging access", async () => {
    const disconnect = vi.fn();
    const remove = vi.fn(async () => true);

    await revokeCompanionPermission({ disconnect }, { remove });

    expect(disconnect).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith({ permissions: ["nativeMessaging"] });
    expect(disconnect.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      remove.mock.invocationCallOrder[0] ?? 0,
    );
  });
});
