import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["evals/trajectory-offline-runner.bench.ts"],
    testTimeout: 180_000,
    reporters: ["default"],
  },
});
