import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["evals/trajectory-counterfactual.bench.ts"],
    testTimeout: 30_000,
    reporters: ["default"],
  },
});
