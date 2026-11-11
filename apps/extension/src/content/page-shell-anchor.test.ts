import { describe, expect, it } from "vitest";
import {
  PAGE_SHELL_UI_ANCHOR,
  isolatePageShellHost,
  pageShellReattachTarget,
  pageShellWatchdogAction,
  type PageShellMountState,
} from "./page-shell-anchor";

describe("in-page UI mount order", () => {
  it("isolates the WXT host from body and direct-child styles", () => {
    const style = document.createElement("style");
    style.textContent = `
      body { transform: translateZ(0); filter: opacity(1); contain: layout paint; }
      body > * {
        display: flex;
        flex-direction: column;
        writing-mode: vertical-rl;
        font-size: 48px;
        width: 50%;
        color: rgb(255, 0, 0);
      }
    `;
    document.head.append(style);
    const host = document.createElement("div");
    host.dataset.isolatedHostTest = "";
    document.body.append(host);

    try {
      isolatePageShellHost(host);

      const computed = getComputedStyle(host);
      expect(computed.display).toBe("block");
      expect(computed.flexDirection).not.toBe("column");
      expect(computed.writingMode).not.toBe("vertical-rl");
      expect(computed.fontSize).not.toBe("48px");
      expect(computed.width).not.toBe("50%");
      expect(computed.color).not.toBe("rgb(255, 0, 0)");
      expect(computed.position).toBe("fixed");
      expect(computed.zIndex).toBe("2147483642");
      expect(host.style.getPropertyPriority("all")).toBe("important");
      expect(host.style.getPropertyPriority("display")).toBe("important");
      expect(getComputedStyle(document.body).transform).toBe("translateZ(0)");
    } finally {
      style.remove();
      host.remove();
    }
  });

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
    expect(
      pageShellWatchdogAction(
        { autoMountPending: true, mountInProgress: false, hasMounted: false },
        { hostConnected: false, targetAvailable: false },
      ),
    ).toBe("wait");
  });

  it("does not double-mount while WXT autoMount or a connected host owns the shell", () => {
    const state: PageShellMountState = {
      autoMountPending: true,
      mountInProgress: false,
      hasMounted: false,
    };
    expect(
      pageShellWatchdogAction(state, { hostConnected: false, targetAvailable: true }),
    ).toBe("skip");

    state.autoMountPending = false;
    state.mountInProgress = true;
    expect(pageShellWatchdogAction(state, { hostConnected: false, targetAvailable: true })).toBe(
      "skip",
    );

    state.mountInProgress = false;
    state.hasMounted = true;
    expect(pageShellWatchdogAction(state, { hostConnected: true, targetAvailable: true })).toBe(
      "skip",
    );
  });

  it("lets WXT claim a late body and reattaches the same mounted host after body replacement", () => {
    const state: PageShellMountState = {
      autoMountPending: true,
      mountInProgress: false,
      hasMounted: false,
    };
    expect(pageShellWatchdogAction(state, { hostConnected: false, targetAvailable: false })).toBe(
      "wait",
    );

    // WXT connects its one host after body appears; its onMount callback clears
    // autoMountPending before the watchdog's next mutation checkpoint.
    state.autoMountPending = false;
    state.hasMounted = true;
    const page = document.implementation.createHTMLDocument("body replacement");
    const originalBody = page.body;
    const host = page.createElement("div");
    originalBody.append(host);
    expect(pageShellReattachTarget(page)).toBe(originalBody);

    // If a page replaces body, the detached existing host is moved into the new
    // body instead of creating another host or mounting a second React root.
    const replacement = page.createElement("body");
    page.documentElement.replaceChild(replacement, originalBody);
    expect(pageShellReattachTarget(page)).toBe(replacement);
    expect(host.isConnected).toBe(false);
    expect(pageShellWatchdogAction(state, { hostConnected: false, targetAvailable: true })).toBe(
      "reattach",
    );
    replacement.append(host);
    expect(pageShellWatchdogAction(state, { hostConnected: host.isConnected, targetAvailable: true })).toBe(
      "skip",
    );
  });
});
