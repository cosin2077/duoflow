import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: "**/browser-control-bench.spec.ts",
  outputDir: "test-results/browser-bench",
  timeout: 180_000,
  use: {
    ...base.use,
    trace: "off",
    screenshot: "off",
    video: "off",
  },
});
