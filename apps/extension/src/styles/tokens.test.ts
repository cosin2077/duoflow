import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const tokens = readFileSync("src/styles/tokens.css", "utf8");

describe("surface theme tokens", () => {
  it("defines the strong divider token used by recovery actions", () => {
    expect(tokens).toMatch(/--wa-line-strong\s*:/);
  });

  it("provides a complete dark color scheme for extension and injected surfaces", () => {
    const darkTheme = tokens.match(
      /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{([\s\S]*?)\n\}/,
    )?.[1];

    expect(darkTheme).toContain("color-scheme: dark");
    for (const token of [
      "--wa-paper",
      "--wa-paper-raised",
      "--wa-paper-muted",
      "--wa-ink",
      "--wa-ink-soft",
      "--wa-line",
      "--wa-line-strong",
      "--wa-accent",
      "--wa-accent-soft",
      "--wa-error",
    ]) {
      expect(darkTheme).toContain(`${token}:`);
    }
  });
});
