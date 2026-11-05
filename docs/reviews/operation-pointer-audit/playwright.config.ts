import { defineConfig } from "@playwright/test";
import base from "../../../apps/extension/playwright.config";

export default defineConfig({
  ...base,
  testDir: ".",
  outputDir: "../../../apps/extension/test-results/operation-pointer-audit",
});
