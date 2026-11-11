import { describe, expect, it } from "vitest";
import { PAGE_SHELL_UI_ANCHOR, pageShellReattachTarget } from "./page-shell-anchor";

describe("in-page UI mount order", () => {
  it("anchors the page shell after the host body controls for sequential focus navigation", () => {
    const page = document.implementation.createHTMLDocument("fixture");
    const main = page.createElement("main");
    const outsideInput = page.createElement("input");
    const frame = page.createElement("iframe");
    main.append(outsideInput, frame);
    page.body.append(main);

    expect(PAGE_SHELL_UI_ANCHOR).toBe("body");
    const host = page.createElement("div");
    const target = pageShellReattachTarget(page);
    expect(target).toBe(page.body);
    target?.append(host);
    expect([...page.body.children].indexOf(host)).toBeGreaterThan(
      [...page.body.children].indexOf(main),
    );
  });

  it("waits for body instead of reattaching the shell outside the body", () => {
    const page = document.implementation.createHTMLDocument("fixture");
    page.documentElement.removeChild(page.body);
    expect(pageShellReattachTarget(page)).toBeNull();
  });
});
