import "@testing-library/jest-dom/vitest";

import { afterEach, describe, expect, it } from "vitest";
import {
  $$ui,
  $ui,
  deepActiveElement,
  ensureOpenUiShadowRoot,
  ensureUiOverlayContainer,
  getFocusableElements,
  lockDocumentScroll,
} from "./ui-root";

afterEach(() => {
  document.body.replaceChildren();
  document.body.style.overflow = "";
});

describe("ui root helpers", () => {
  it("queries only within the supplied extension UI root", () => {
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });
    const inside = document.createElement("button");
    inside.id = "same-id";
    const outside = document.createElement("button");
    outside.id = "same-id";
    shadowRoot.append(inside);
    document.body.append(host, outside);

    expect($ui("#same-id", shadowRoot)).toBe(inside);
    expect($$ui("button", shadowRoot)).toEqual([inside]);
  });

  it("creates one open shadow mount and copies extension styles", () => {
    const style = document.createElement("style");
    style.textContent = ".wa-root { color: red; }";
    document.head.append(style);
    const host = document.createElement("div");
    document.body.append(host);
    const first = ensureOpenUiShadowRoot(host);
    const second = ensureOpenUiShadowRoot(host);
    expect(first).toBe(second);
    expect(host.shadowRoot?.mode).toBe("open");
    expect(host.shadowRoot?.querySelector("style")?.textContent).toContain("color: red");
    style.remove();
  });

  it("resolves the deepest focused element through nested open ShadowRoots", () => {
    const outerHost = document.createElement("div");
    const outerRoot = outerHost.attachShadow({ mode: "open" });
    const innerHost = document.createElement("div");
    const innerRoot = innerHost.attachShadow({ mode: "open" });
    const target = document.createElement("button");
    target.type = "button";
    innerRoot.append(target);
    outerRoot.append(innerHost);
    document.body.append(outerHost);

    target.focus();

    expect(document.activeElement).toBe(outerHost);
    expect(outerRoot.activeElement).toBe(innerHost);
    expect(innerRoot.activeElement).toBe(target);
    expect(deepActiveElement(document)).toBe(target);
  });

  it("keeps one overlay container under the current Web Assist root", () => {
    const host = document.createElement("div");
    const shadowRoot = host.attachShadow({ mode: "open" });
    const uiRoot = document.createElement("div");
    uiRoot.className = "wa-root";
    shadowRoot.append(uiRoot);
    document.body.append(host);

    const first = ensureUiOverlayContainer(uiRoot);
    const second = ensureUiOverlayContainer(uiRoot);

    expect(first).toBe(second);
    expect(first.parentElement).toBe(uiRoot);
    expect(first).toHaveClass("wa-overlay-root");
    expect(uiRoot.querySelectorAll("[data-web-assist-overlay-root]")).toHaveLength(1);
  });

  it("restores document scrolling only after the last lock is released", () => {
    document.body.style.overflow = "auto";
    const releaseFirst = lockDocumentScroll(document);
    const releaseSecond = lockDocumentScroll(document);

    expect(document.body.style.overflow).toBe("hidden");
    releaseFirst();
    expect(document.body.style.overflow).toBe("hidden");
    releaseFirst();
    expect(document.body.style.overflow).toBe("hidden");
    releaseSecond();
    expect(document.body.style.overflow).toBe("auto");
  });

  it("skips controls hidden by CSS in collapsed containers", () => {
    const dialog = document.createElement("div");
    const visible = document.createElement("button");
    visible.type = "button";
    visible.textContent = "Visible";
    const displayNone = document.createElement("div");
    displayNone.style.display = "none";
    const collapsedByDisplay = document.createElement("button");
    collapsedByDisplay.type = "button";
    displayNone.append(collapsedByDisplay);
    const visibilityHidden = document.createElement("div");
    visibilityHidden.style.visibility = "hidden";
    const collapsedByVisibility = document.createElement("button");
    collapsedByVisibility.type = "button";
    visibilityHidden.append(collapsedByVisibility);
    dialog.append(visible, displayNone, visibilityHidden);
    document.body.append(dialog);

    expect(getFocusableElements(dialog)).toEqual([visible]);
  });

  describe("instant tooltip placement", () => {
    const mountComposerButton = (): HTMLButtonElement => {
      const host = document.createElement("div");
      const shadowRoot = host.attachShadow({ mode: "open" });
      const uiRoot = document.createElement("div");
      uiRoot.className = "wa-root";
      const composer = document.createElement("div");
      composer.className = "wa-composer";
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("data-tip", "跟随全局设置 · 当前：按需确认");
      composer.append(button);
      uiRoot.append(composer);
      shadowRoot.append(uiRoot);
      document.body.append(host);
      ensureUiOverlayContainer(uiRoot);
      return button;
    };

    const place = (element: HTMLElement, top: number, bottom: number) => {
      element.getBoundingClientRect = () =>
        ({
          left: 100,
          right: 140,
          width: 40,
          height: bottom - top,
          top,
          bottom,
          x: 100,
          y: top,
          toJSON: () => ({}),
        }) as DOMRect;
      element.dispatchEvent(new Event("pointerover", { bubbles: true, composed: true }));
    };

    it("keeps the composer's upward tip while it still fits above the control", () => {
      const button = mountComposerButton();

      place(button, 500, 540);

      // Undefined means "whatever the stylesheet does", which for the composer is upward.
      expect(button.dataset.tipPlacement).toBeUndefined();
    });

    it("flips a composer tip downward when opening upward would leave the viewport", () => {
      const button = mountComposerButton();

      place(button, 10, 50);

      // The send hint sits below the composer, so this flip is the last resort, not the default.
      expect(button.dataset.tipPlacement).toBe("bottom");
    });

    it("flips a default downward tip upward when the control sits near the viewport bottom", () => {
      const host = document.createElement("div");
      const shadowRoot = host.attachShadow({ mode: "open" });
      const uiRoot = document.createElement("div");
      uiRoot.className = "wa-root";
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("data-tip", "关闭");
      uiRoot.append(button);
      shadowRoot.append(uiRoot);
      document.body.append(host);
      ensureUiOverlayContainer(uiRoot);

      place(button, window.innerHeight - 40, window.innerHeight - 4);

      expect(button.dataset.tipPlacement).toBe("top");
    });
  });
});
