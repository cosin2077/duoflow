import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // jsdom interaction tests wait on real React updates. The full suite can
    // briefly oversubscribe slower builders; a timeout must not leak an active
    // userEvent sequence into the following test.
    testTimeout: 15_000,
    environment: "jsdom",
    setupFiles: ["./tests/vitest-jsdom-perf.ts"],
    include: [
      "tests/**/*.test.ts",
      "src/**/*.test.ts",
      "src/**/*.test.tsx",
      "entrypoints/**/*.test.tsx",
    ],
  },
});
