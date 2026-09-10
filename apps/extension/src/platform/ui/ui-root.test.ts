import "@testing-library/jest-dom/vitest";

import { afterEach, describe, expect, it } from "vitest";
import {
  deepActiveElement,
  ensureUiOverlayContainer,
  getFocusableElements,
  lockDocumentScroll,
} from "./ui-root";

afterEach(() => {
  document.body.replaceChildren();
  document.body.style.overflow = "";
});

describe("ui root helpers", () => {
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
});
