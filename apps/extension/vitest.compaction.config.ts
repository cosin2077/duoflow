import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["evals/compaction-eval.bench.ts"],
    testTimeout: 60_000,
    reporters: ["default"],
  },
});
