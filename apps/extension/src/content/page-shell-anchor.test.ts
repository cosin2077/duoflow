import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  applyPageShellMountTypography,
  CONTENT_GEN_ATTR,
  installContentShellLifecycle,
  isExtensionContextInvalidated,
  isolatePageShellHost,
  PAGE_SHELL_GEN_ATTR,
  PAGE_SHELL_TAG_NAME,
  PAGE_SHELL_UI_ANCHOR,
  type PageShellMountState,
  pageShellReattachTarget,
  pageShellWatchdogAction,
  pruneStalePageShellHosts,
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
      expect(computed.width).not.toBe("50%");
      expect(computed.color).not.toBe("rgb(255, 0, 0)");
      expect(computed.position).toBe("fixed");
      expect(computed.zIndex).toBe("2147483645");
      expect(host.style.getPropertyPriority("all")).toBe("important");
      expect(host.style.getPropertyPriority("display")).toBe("important");
      expect(host.style.getPropertyValue("font-size")).toBe("");
      // JSDOM does not implement the `all` shorthand; the browser assertion in
      // r2-coverage verifies that the hostile stylesheet cannot set this value.
      expect(getComputedStyle(document.body).transform).toBe("translateZ(0)");
    } finally {
      style.remove();
      host.remove();
    }
  });

  it("pins the shadow mount to the product typography baseline", () => {
    const mount = document.createElement("div");
    applyPageShellMountTypography(mount);

    expect(mount.style.fontSize).toBe("14px");
    expect(mount.style.lineHeight).toBe("1.65");
    expect(mount.style.fontFamily).toContain("var(--wa-font-body");
    expect(mount.style.writingMode).toBe("horizontal-tb");
    expect(mount.style.letterSpacing).toBe("0");
    expect(mount.style.wordBreak).toBe("normal");
    expect(mount.style.direction).toBe("ltr");
    expect(mount.style.textAlign).toBe("left");
    expect(mount.style.textTransform).toBe("none");
  });

  it("keeps page composer chips on one unshrunk text line", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/tokens.css"), "utf8");
    const chipRule = css.match(
      /\.wa-page-root \.wa-composer-toolbar \.wa-composer-actions > \.wa-deep-research-toggle,\s*\.wa-page-root \.wa-composer-toolbar \.wa-composer-permission \.wa-more-button\s*\{([^}]*)\}/u,
    );
    expect(chipRule?.[1]).toMatch(/white-space:\s*nowrap/u);
    expect(chipRule?.[1]).toMatch(/flex-shrink:\s*0/u);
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
    expect(pageShellWatchdogAction(state, { hostConnected: false, targetAvailable: true })).toBe(
      "skip",
    );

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
    expect(
      pageShellWatchdogAction(state, { hostConnected: host.isConnected, targetAvailable: true }),
    ).toBe("skip");
  });

  it("detects invalidated chrome extension contexts safely across extension and test runtimes", () => {
    expect(isExtensionContextInvalidated(undefined, false)).toBe(false);
    expect(isExtensionContextInvalidated({ id: "ext-123" }, true)).toBe(false);
    expect(isExtensionContextInvalidated({}, true)).toBe(true);
    expect(isExtensionContextInvalidated(undefined, true)).toBe(true);
    const throwingRuntime = Object.defineProperty({}, "id", {
      get() {
        throw new Error("Extension context invalidated.");
      },
    }) as { id?: string };
    expect(isExtensionContextInvalidated(throwingRuntime, true)).toBe(true);
  });

  it("prunes stale duoflow-ui hosts while keeping the active generation host", () => {
    const page = document.implementation.createHTMLDocument("stale hosts");
    const legacyHost = page.createElement(PAGE_SHELL_TAG_NAME);
    const oldGenHost = page.createElement(PAGE_SHELL_TAG_NAME);
    oldGenHost.setAttribute(PAGE_SHELL_GEN_ATTR, "gen-old");
    const activeHost = page.createElement(PAGE_SHELL_TAG_NAME);
    activeHost.setAttribute(PAGE_SHELL_GEN_ATTR, "gen-active");
    page.body.append(legacyHost, oldGenHost, activeHost);

    const removed = pruneStalePageShellHosts(page, "gen-active");

    expect(removed).toBe(2);
    expect(legacyHost.isConnected).toBe(false);
    expect(oldGenHost.isConnected).toBe(false);
    expect(activeHost.isConnected).toBe(true);
  });

  it("enforces same-world singleton teardown when a second instance starts in the same Isolated World", () => {
    const page = document.implementation.createHTMLDocument("same world");
    const fakeGlobal = {} as typeof globalThis;
    const disposeFirst = vi.fn();
    const disposeSecond = vi.fn();

    const first = installContentShellLifecycle({
      doc: page,
      host: fakeGlobal,
      generation: "gen-1",
      isInvalidated: () => false,
      onDispose: disposeFirst,
    });
    expect(first.isDisposed()).toBe(false);
    expect(page.documentElement.getAttribute(CONTENT_GEN_ATTR)).toBe("gen-1");

    const second = installContentShellLifecycle({
      doc: page,
      host: fakeGlobal,
      generation: "gen-2",
      isInvalidated: () => false,
      onDispose: disposeSecond,
    });

    expect(disposeFirst).toHaveBeenCalledTimes(1);
    expect(first.isDisposed()).toBe(true);
    expect(disposeSecond).not.toHaveBeenCalled();
    expect(second.isDisposed()).toBe(false);
    expect(page.documentElement.getAttribute(CONTENT_GEN_ATTR)).toBe("gen-2");

    second.dispose();
    expect(disposeSecond).toHaveBeenCalledTimes(1);
    expect(second.isDisposed()).toBe(true);
  });

  it("disposes an invalidated cross-world instance when a reloaded script takes ownership, but ignores host-page tampering while healthy", async () => {
    const page = document.implementation.createHTMLDocument("cross world");
    const worldA = {} as typeof globalThis;
    const worldB = {} as typeof globalThis;
    let worldAInvalidated = false;
    const disposeA = vi.fn();
    const disposeB = vi.fn();

    const hostA = page.createElement(PAGE_SHELL_TAG_NAME);
    hostA.setAttribute(PAGE_SHELL_GEN_ATTR, "gen-a");
    page.body.append(hostA);

    const lifecycleA = installContentShellLifecycle({
      doc: page,
      host: worldA,
      generation: "gen-a",
      isInvalidated: () => worldAInvalidated,
      onDispose: () => {
        hostA.remove();
        disposeA();
      },
    });

    // Host page tampering with the attribute while extension context is healthy must NOT tear down world A.
    page.documentElement.setAttribute(CONTENT_GEN_ATTR, "spoofed-by-page");
    await Promise.resolve();
    expect(disposeA).not.toHaveBeenCalled();
    expect(lifecycleA.isDisposed()).toBe(false);
    expect(hostA.isConnected).toBe(true);

    // Extension reloads: world A's chrome.runtime is invalidated and world B mounts with gen-b.
    worldAInvalidated = true;
    const lifecycleB = installContentShellLifecycle({
      doc: page,
      host: worldB,
      generation: "gen-b",
      isInvalidated: () => false,
      onDispose: disposeB,
    });

    // World B immediately prunes world A's DOM host, and MutationObserver disposes world A cleanly.
    expect(hostA.isConnected).toBe(false);
    await Promise.resolve();
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(lifecycleA.isDisposed()).toBe(true);
    expect(disposeB).not.toHaveBeenCalled();
    expect(lifecycleB.isDisposed()).toBe(false);

    lifecycleB.dispose();
  });
});
