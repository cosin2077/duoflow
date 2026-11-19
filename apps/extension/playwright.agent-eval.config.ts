import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: "**/agent-evaluation-live.spec.ts",
  outputDir: "test-results/agent-eval-live",
  timeout: 100_000,
  use: {
    ...base.use,
    trace: "off",
    screenshot: "off",
    video: "off",
  },
});
