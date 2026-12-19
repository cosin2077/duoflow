import { defineConfig } from "@playwright/test";
import { loadLocalEvalEnv } from "../../scripts/eval-env.mjs";
import base from "./playwright.config";

loadLocalEvalEnv();

export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: "**/live-stream-eval.spec.ts",
  outputDir: "test-results/live-stream-eval",
  timeout: 120_000,
  use: {
    ...base.use,
    trace: "off",
    screenshot: "off",
    video: "off",
  },
});
