import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 30_000,
    environment: "jsdom",
    include: ["evals/agent-micro.bench.ts"],
  },
});
