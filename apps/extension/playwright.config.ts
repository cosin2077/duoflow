import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testIgnore: [
    "**/agent-evaluation-live.spec.ts",
    "**/live-stream-eval.spec.ts",
    "**/browser-control-bench.spec.ts",
    "**/trajectory-replay-live.spec.ts",
  ],
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 12_000 },
  reporter: "list",
  outputDir: "test-results",
  use: {
    // Match the extension fixture and reuse Playwright's installed full Chromium.
    channel: "chromium",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
