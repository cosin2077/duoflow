import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

const localEnvPath = new URL("../../.env", import.meta.url);
if (existsSync(localEnvPath)) {
  const localEnv = parseEnv(readFileSync(localEnvPath, "utf8"));
  for (const key of [
    "DUOFLOW_EVAL_BASE_URL",
    "DUOFLOW_EVAL_MODEL",
    "DUOFLOW_EVAL_JUDGE_MODEL",
    "DUOFLOW_EVAL_API_KEY",
    "ANYSEARCH_API_KEY",
  ]) {
    const value = localEnv[key];
    if (process.env[key] === undefined && value !== undefined) process.env[key] = value;
  }
}

export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: "**/trajectory-replay-live.spec.ts",
  outputDir: "test-results/trajectory-replay-live",
  timeout: 300_000,
  use: {
    ...base.use,
    trace: "off",
    screenshot: "off",
    video: "off",
  },
});
