import { describe, expect, it } from "vitest";
import { providerOnboardingHint } from "./provider-onboarding";

describe("provider onboarding interface language", () => {
  it("uses Chinese for the current Chinese interface", () => {
    expect(providerOnboardingHint()).toContain("读取和更改您在所有网站上的数据");
    expect(providerOnboardingHint()).not.toContain("Read and change");
  });
  it("returns only English when an English interface requests it", () => {
    expect(providerOnboardingHint("en")).toContain("Read and change all your data on all websites");
    expect(providerOnboardingHint("en")).not.toMatch(/[\u4e00-\u9fff]/u);
  });
});
