import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const menusCss = readFileSync(
  resolve(__dirname, "sidepanel-menus.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");
const surfacesCss = readFileSync(resolve(__dirname, "../../styles/surfaces.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

describe("side panel history date cues", () => {
  it("never hides the row clock on hover or focus", () => {
    // Hovering used to set `visibility: hidden` on `.wa-conversation-time`, which removed the only
    // per-row time cue exactly while the user was pointing at the row.
    const hideRules = [
      ...menusCss.matchAll(/[^{}]*\.wa-conversation-time[^{}]*\{([^}]*)\}/g),
    ].filter(([, body]) => /visibility:\s*hidden/.test(body ?? ""));
    expect(hideRules).toHaveLength(0);
  });

  it("renders the row clock at a readable ink instead of the faint token", () => {
    const block = menusCss.match(
      /\.wa-chat-shell\.is-sidepanel \.wa-conversation-metadata time\s*\{([^}]*)\}/,
    );
    expect(block).not.toBeNull();
    expect(block?.[1]).toMatch(/color:\s*var\(--wa-ink-soft\)/);
    expect(block?.[1]).not.toMatch(/--wa-ink-faint|--wa-ghost-ink/);
  });

  it("pins the day header inside its own group and gives it an opaque band", () => {
    const listCss = menusCss;
    const dayRule = listCss.match(
      /\.wa-chat-shell\.is-sidepanel \.wa-r9-history-day\s*\{([^}]*)\}/,
    );
    expect(dayRule?.[1]).toMatch(/position:\s*sticky/);
    expect(dayRule?.[1]).toMatch(/top:\s*0/);
    expect(dayRule?.[1]).toMatch(/background:\s*var\(--wa-paper-raised\)/);
    // The strong header ink is what makes the band read as a separator, not body text.
    expect(dayRule?.[1]).toMatch(/color:\s*var\(--wa-ink\)/);
    expect(listCss).toMatch(/\.wa-r9-history-group\s*\{/);
    // The old loose rule in surfaces.css set the faint colour at a larger size; if it comes back it
    // silently re-dims the header.
    expect(surfacesCss).not.toMatch(/\.wa-r9-history-day\s*\{/);
  });
});
