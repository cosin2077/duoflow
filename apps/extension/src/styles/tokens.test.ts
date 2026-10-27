import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const tokens = readFileSync("src/styles/tokens.css", "utf8");

describe("surface theme tokens", () => {
  it("defines the strong divider token used by recovery actions", () => {
    expect(tokens).toMatch(/--wa-line-strong\s*:/);
  });

  it("provides a complete dark color scheme for extension and injected surfaces", () => {
    // Several dark-mode blocks exist (for example the composer placeholder); pick the one that
    // defines the color tokens rather than whichever comes first in the file.
    const darkTheme = [
      ...tokens.matchAll(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{([\s\S]*?)\n\}/g),
    ]
      .map((match) => match[1])
      .find((block) => block?.includes("--wa-paper:") ?? false);

    expect(darkTheme).toBeDefined();
    if (darkTheme === undefined) throw new Error("dark theme block is missing");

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

describe("narrow-screen header and overflow menu", () => {
  /** The `@media (max-width: 480px)` block, where the header icon sizing lives. */
  const narrowBlock = tokens.match(
    /@media\s*\(max-width:\s*480px\)\s*\{([\s\S]*?)\n\}\n@container/u,
  )?.[1];

  it("keeps header icons at 44px touch targets", () => {
    expect(narrowBlock).toBeDefined();
    expect(narrowBlock).toMatch(/\.wa-root \.wa-header-button\s*\{[^}]*min-width:\s*44px/u);
  });

  it("does not force menu rows to the 44px icon box", () => {
    // The overflow menu's rows carry .wa-header-button; without this override their text
    // wraps one character per line inside the 44px icon box.
    expect(narrowBlock).toMatch(
      /\.wa-root \.wa-action-popover button\.wa-header-button\s*\{[^}]*width:\s*auto/u,
    );
    expect(narrowBlock).toMatch(
      /\.wa-root \.wa-action-popover button\.wa-header-button\s*\{[^}]*white-space:\s*nowrap/u,
    );
  });

  it("gives the narrow menu enough width for its longest label", () => {
    expect(narrowBlock).toMatch(/\.wa-action-popover\s*\{[^}]*min-width:\s*11rem/u);
  });

  it("separates the conversation title from the action cluster", () => {
    expect(narrowBlock).toMatch(/\.wa-chat-header h1\s*\{[^}]*margin-right:\s*8px/u);
  });
});

describe("popover reduced motion", () => {
  it("disables the popover animations that are declared after the shared block", () => {
    const block = tokens.match(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.wa-action-popover,\s*\.wa-conversation-popover\s*\{[^}]*animation:\s*none/u,
    );
    expect(block).not.toBeNull();
  });
});

describe("page settings shell icons", () => {
  it("sizes the inline settings icon without loading the full surfaces stylesheet", () => {
    expect(tokens).toMatch(
      /\.wa-settings-shell \.wa-section-heading > svg\s*\{[^}]*width:\s*18px;[^}]*height:\s*18px;/u,
    );
  });
});
