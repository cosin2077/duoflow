import { describe, expect, it } from "vitest";
import { resolveContentGateForSender } from "./content-gate";

function mockSnapshot(excludedSitePatterns: string[], pageNetworkHookEnabled = true) {
  return async () => ({
    agent: {
      excludedSitePatterns,
      pageNetworkHookEnabled,
    } as never,
  });
}

describe("resolveContentGateForSender", () => {
  it("excludes exact and wildcard user-configured domains without exposing the pattern list", async () => {
    const decision = await resolveContentGateForSender(
      { id: "ext-id", url: "http://127.0.0.1:4173/excluded" },
      "ext-id",
      mockSnapshot(["127.0.0.1", "*.bank.example.com"]),
    );
    expect(decision).toEqual({ excluded: true, pageNetworkHookEnabled: false });
    expect(Object.keys(decision).sort()).toEqual(["excluded", "pageNetworkHookEnabled"]);
  });

  it("excludes subframes embedded inside an excluded top-level tab", async () => {
    const decision = await resolveContentGateForSender(
      {
        id: "ext-id",
        url: "https://cdn.thirdparty.example/widget",
        tab: { url: "https://portal.bank.example.com/account" },
      },
      "ext-id",
      mockSnapshot(["*.bank.example.com"]),
    );
    expect(decision).toEqual({ excluded: true, pageNetworkHookEnabled: false });
  });

  it("respects pageNetworkHookEnabled=false by default and allows opt-in true for non-excluded sites", async () => {
    const disabled = await resolveContentGateForSender(
      { id: "ext-id", url: "https://docs.example.com/guide" },
      "ext-id",
      mockSnapshot(["*.bank.example.com"], false),
    );
    expect(disabled).toEqual({ excluded: false, pageNetworkHookEnabled: false });

    const enabled = await resolveContentGateForSender(
      { id: "ext-id", url: "https://docs.example.com/guide" },
      "ext-id",
      mockSnapshot(["*.bank.example.com"], true),
    );
    expect(enabled).toEqual({ excluded: false, pageNetworkHookEnabled: true });
  });

  it("fails closed when sender.id does not match the extension runtime id", async () => {
    const decision = await resolveContentGateForSender(
      { id: "other-ext", url: "https://docs.example.com/guide" },
      "ext-id",
      mockSnapshot([]),
    );
    expect(decision).toEqual({ excluded: true, pageNetworkHookEnabled: false });
  });
});
