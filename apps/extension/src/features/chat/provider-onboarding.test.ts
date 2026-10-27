import { describe, expect, it } from "vitest";
import { providerOnboardingHint, providerOnboardingPermissions } from "./provider-onboarding";

describe("provider onboarding interface language", () => {
  it("uses Chinese for the current Chinese interface", () => {
    expect(providerOnboardingHint()).toContain("对话和页面操作只需要一个模型");
    expect(providerOnboardingHint()).not.toContain("Chat and page");
    expect(providerOnboardingPermissions()).toContain("读取和更改网站数据");
    expect(providerOnboardingPermissions()).toContain("浏览记录");
    expect(providerOnboardingPermissions()).toContain("通知");
  });
  it("returns only English when an English interface requests it", () => {
    expect(providerOnboardingHint("en")).toContain("Chat and page actions only need a model");
    expect(providerOnboardingPermissions("en")).toContain("read and change site data");
    expect(providerOnboardingPermissions("en")).toContain("read browsing history");
    expect(providerOnboardingPermissions("en")).toContain("show notifications");
    expect(providerOnboardingHint("en")).not.toMatch(/[\u4e00-\u9fff]/u);
    expect(providerOnboardingPermissions("en")).not.toMatch(/[\u4e00-\u9fff]/u);
  });
});
