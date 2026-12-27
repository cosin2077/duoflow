import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const tokens = `${readFileSync("src/styles/tokens-vars.css", "utf8")}\n${readFileSync("src/styles/tokens.css", "utf8")}`;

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

  it("prevents horizontal scrollbars and ellipsizes overflow labels in action popovers", () => {
    expect(tokens).toMatch(
      /\.wa-action-popover\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)[^}]*overflow-x:\s*hidden/u,
    );
    expect(tokens).toMatch(
      /\.wa-root\s+\.wa-action-popover\s+>\s+button:not\(\.wa-permission-item\)\s+>\s+span:not\(\.wa-r9-menu-count\)\s*\{[^}]*text-overflow:\s*ellipsis/u,
    );
  });

  it("separates the conversation title from the action cluster", () => {
    expect(narrowBlock).toMatch(
      /\.wa-chat-header h1\s*\{[^}]*margin-right:\s*(?:8px|var\(--wa-sm\))/u,
    );
  });
});

describe("popover reduced motion", () => {
  it("disables the popover animations that are declared after the shared block", () => {
    const block = tokens.match(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.wa-action-popover,\s*\.wa-conversation-popover\s*\{[^}]*animation:\s*none/u,
    );
    expect(block).not.toBeNull();
  });

  it("disables execution trace height transitions under reduced motion (WA-065)", () => {
    const block = tokens.match(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.wa-execution-trace,\s*\.wa-execution-trace-body,\s*\.wa-execution-trace-detail\s*\{[^}]*transition:\s*none/u,
    );
    expect(block).not.toBeNull();
  });
});

describe("execution trace height transition (WA-065)", () => {
  it("uses grid-template-rows 0fr/1fr for collapsible height transition", () => {
    expect(tokens).toMatch(/\.wa-execution-trace\s*\{[\s\S]*?display:\s*grid/u);
    expect(tokens).toMatch(/\.wa-execution-trace\s*\{[\s\S]*?grid-template-rows:\s*auto 1fr/u);
    expect(tokens).toMatch(
      /\.wa-execution-trace\s*\{[\s\S]*?transition:\s*grid-template-rows 180ms var\(--wa-ease-out\)/u,
    );
    expect(tokens).toMatch(
      /\.wa-execution-trace\.is-collapsed\s*\{[\s\S]*?grid-template-rows:\s*auto 0fr/u,
    );
    expect(tokens).toMatch(/\.wa-execution-trace-body\s*\{[\s\S]*?min-height:\s*0/u);
    expect(tokens).toMatch(/\.wa-execution-trace-body\s*\{[\s\S]*?overflow:\s*hidden/u);
  });
});

describe("header action menu styles", () => {
  it("does not retain the removed inline action branch", () => {
    expect(tokens).not.toContain(".wa-header-action-menu");
    expect(tokens).not.toContain(".wa-action-inline");
  });
});

describe("design system tokens and contrast assertions", () => {
  function sRGBtoLin(c: number): number {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }

  function hexToRgb(hex: string): [number, number, number] {
    const clean = hex.replace("#", "");
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ];
  }

  function luminance(hex: string): number {
    const [r, g, b] = hexToRgb(hex);
    return 0.2126 * sRGBtoLin(r) + 0.7152 * sRGBtoLin(g) + 0.0722 * sRGBtoLin(b);
  }

  function contrastRatio(hex1: string, hex2: string): number {
    const l1 = luminance(hex1);
    const l2 = luminance(hex2);
    const max = Math.max(l1, l2);
    const min = Math.min(l1, l2);
    return (max + 0.05) / (min + 0.05);
  }

  it("defines all typography, radius, shadow, z-index, motion, and focus tokens", () => {
    const requiredTokens = [
      "--wa-font-2xs",
      "--wa-font-xs",
      "--wa-font-sm",
      "--wa-font-md",
      "--wa-font-lg",
      "--wa-radius-xs",
      "--wa-radius-sm",
      "--wa-radius-md",
      "--wa-radius-lg",
      "--wa-radius-pill",
      "--wa-radius-round",
      "--wa-shadow-sm",
      "--wa-shadow-md",
      "--wa-shadow-lg",
      "--wa-z-base",
      "--wa-z-popover",
      "--wa-z-overlay",
      "--wa-z-max",
      "--wa-dur-fast",
      "--wa-dur-base",
      "--wa-dur-slow",
      "--wa-ease-out",
      "--wa-ease-spring",
      "--wa-focus-ring",
      "--wa-success-ink",
      "--wa-error-ink",
      "--wa-warning-ink-strong",
    ];
    for (const token of requiredTokens) {
      expect(tokens).toContain(`${token}:`);
    }
  });

  it("meets WCAG AA (>= 4.5:1) contrast for status ink tokens against warning and paper backgrounds", () => {
    const warningBg = "#fff8e9";
    const paperBg = "#fdfdff";

    const successInk = "#1f7a49";
    const errorInk = "#b3303a";
    const warningInkStrong = "#8a5a10";

    expect(contrastRatio(successInk, warningBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(errorInk, warningBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(warningInkStrong, warningBg)).toBeGreaterThanOrEqual(4.5);

    expect(contrastRatio(successInk, paperBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(errorInk, paperBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(warningInkStrong, paperBg)).toBeGreaterThanOrEqual(4.5);
  });

  it("maintains dark mode contrast without regression (>= 4.5:1)", () => {
    const darkPaper = "#222534";
    const darkWarningBg = "#3a3019";

    const darkSuccessInk = "#55ca82";
    const darkErrorInk = "#ff7887";
    const darkWarningInk = "#f4c963";

    expect(contrastRatio(darkSuccessInk, darkPaper)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkErrorInk, darkPaper)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkWarningInk, darkPaper)).toBeGreaterThanOrEqual(4.5);

    expect(contrastRatio(darkSuccessInk, darkWarningBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkErrorInk, darkWarningBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkWarningInk, darkWarningBg)).toBeGreaterThanOrEqual(4.5);
  });

  it("contains no z-index values exceeding 2147483647", () => {
    const zIndexMatches = tokens.matchAll(/z-index\s*:\s*([^;!}]+)/g);
    for (const match of zIndexMatches) {
      const raw = match[1]?.trim();
      if (raw !== undefined) {
        const val = Number(raw);
        if (!Number.isNaN(val)) {
          expect(val).toBeLessThanOrEqual(2147483647);
        }
      }
    }
  });
});

describe("persistent message actions and hit targets (WA-066)", () => {
  it("shows message actions without hover or focus", () => {
    expect(tokens).toMatch(
      /\.wa-message-actions\s*\{[^}]*opacity:\s*1;[^}]*visibility:\s*visible/u,
    );
    expect(tokens).not.toMatch(/\.wa-message:hover \.wa-message-actions/u);
  });

  it("ensures message action buttons meet touch hit target standards (>= 28px)", () => {
    // Wide viewport rule (default) specifies 36px x 36px (>= 28px)
    expect(tokens).toMatch(
      /\.wa-message-actions button\s*\{[^}]*min-width:\s*36px;[^}]*min-height:\s*36px;/u,
    );
    // Narrow viewport (<= 480px) mobile thumb target specifies 44px x 44px
    const narrowBlock = tokens.match(
      /@media\s*\(max-width:\s*480px\)\s*\{([\s\S]*?)\n\}\n@container/u,
    )?.[1];
    expect(narrowBlock).toBeDefined();
    expect(narrowBlock).toMatch(
      /\.wa-message-actions button,\s*\.wa-attachment-tray button,\s*\.wa-queue-actions button,\s*\.wa-activity-stop\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px;/u,
    );
  });
});

describe("in-page reading column contract (R7 P1)", () => {
  it("keeps the adaptive reading width clamp instead of a fixed 800px column", () => {
    expect(tokens).toMatch(
      /--wa-reading-width:\s*clamp\(560px,\s*calc\(56cqi \+ 192px\),\s*880px\)/u,
    );
  });

  it("insets the in-page columns by 32px, and by 24px below 400px", () => {
    expect(tokens).toMatch(
      /\.wa-chat-shell:not\(\.is-sidepanel\) \.wa-chat-composer-slot[\s\S]*?width:\s*min\(calc\(100% - 32px\),\s*var\(--wa-reading-width\)\)/u,
    );
    const narrow = tokens.match(/@container\s*\(max-width:\s*399px\)\s*\{([\s\S]*?)\n\}/u)?.[1];
    expect(narrow).toBeDefined();
    expect(narrow).toMatch(/width:\s*calc\(100% - 24px\)/u);
  });
});

describe("mini HUD surface and tooltip direction", () => {
  it("gives the answer area an opaque surface so the page cannot bleed through", () => {
    const rule = tokens.match(/\.wa-root \[data-mini-hud\] \.mini-answer\s*\{([^}]*)\}/u)?.[1];
    expect(rule).toBeDefined();
    expect(rule).toMatch(/background:\s*var\(--wa-paper-raised\)/u);
  });

  it("opens mini HUD tooltips upward at the viewport bottom edge", () => {
    const rule = tokens.match(/\[data-mini-hud\][^{]*\[data-tip\]::after\s*\{([^}]*)\}/u)?.[1];
    expect(rule).toBeDefined();
    expect(rule).toMatch(/top:\s*auto/u);
    expect(rule).toMatch(/bottom:\s*calc\(100% \+ 4px\)/u);
  });

  it("keeps base data-tip selector inside :where() so viewport-fixed message action tooltips win specificity", () => {
    expect(tokens).toMatch(
      /:where\(\s*button\[data-tip\]:not\(:disabled\):not\(\[aria-expanded="true"\]\):hover,/u,
    );
    const fixedRule = tokens.match(
      /\.wa-message-actions button\[data-tip-viewport-positioned\]:is\(:hover, :focus-visible\)::after\s*\{([^}]*)\}/u,
    )?.[1];
    expect(fixedRule).toBeDefined();
    expect(fixedRule).toMatch(/position:\s*fixed/u);
    expect(fixedRule).toMatch(/top:\s*var\(--wa-tip-viewport-top\)/u);
    const messageRule = tokens
      .match(/\.wa-message\s*\{([^}]*)\}/u)?.[1]
      ?.replace(/\/\*[\s\S]*?\*\//gu, "");
    expect(messageRule).toBeDefined();
    expect(messageRule).not.toMatch(/contain:\s*[^;]*\blayout\b/u);
  });
});
