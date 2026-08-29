import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { pageCapabilityRevocation } from "./page-capability-revocation";

function settings(
  permissions: Partial<{
    enhancedControl: boolean;
    pageSource: boolean;
    pageExtensions: boolean;
  }> = {},
) {
  const base = SettingsSnapshotSchema.parse({
    providers: { profiles: [] },
  });
  return SettingsSnapshotSchema.parse({
    ...base,
    permissions: {
      ...base.permissions,
      enhancedControl:
        permissions.enhancedControl === false
          ? { enabled: false }
          : { enabled: true, acknowledgedAt: 1 },
      pageSource:
        permissions.pageSource === false
          ? { enabled: false }
          : { enabled: true, acknowledgedAt: 1 },
      pageExtensions:
        permissions.pageExtensions === false
          ? { enabled: false }
          : { enabled: true, acknowledgedAt: 1 },
    },
  });
}

describe("page capability revocation", () => {
  it("uses each storage event value so a fast off then on cannot skip revocation", () => {
    const disabled = settings({ pageExtensions: false });
    const enabled = settings({ pageExtensions: true });

    expect(pageCapabilityRevocation({ oldValue: enabled, newValue: disabled })).toEqual({
      enhancedControl: false,
      pageSource: false,
      pageExtensions: true,
      runtimePlugins: true,
    });
    expect(pageCapabilityRevocation({ oldValue: disabled, newValue: enabled })).toEqual({
      enhancedControl: false,
      pageSource: false,
      pageExtensions: false,
      runtimePlugins: false,
    });
  });

  it("revokes conservatively when the new stored settings are missing or malformed", () => {
    expect(pageCapabilityRevocation({ oldValue: settings(), newValue: undefined })).toEqual({
      enhancedControl: true,
      pageSource: true,
      pageExtensions: true,
      runtimePlugins: true,
    });
    expect(pageCapabilityRevocation({ oldValue: settings(), newValue: { invalid: true } })).toEqual(
      {
        enhancedControl: true,
        pageSource: true,
        pageExtensions: true,
        runtimePlugins: true,
      },
    );
  });

  it("reports Enhanced Control and Page Source revocation independently", () => {
    const base = settings();
    const next = settings({ enhancedControl: false, pageSource: false });

    expect(pageCapabilityRevocation({ oldValue: base, newValue: next })).toEqual({
      enhancedControl: true,
      pageSource: true,
      pageExtensions: true,
      runtimePlugins: true,
    });
  });
});
