/** Keep the page surface in the document's sequential focus order. */
export const PAGE_SHELL_UI_ANCHOR = "body";
export const PAGE_SHELL_TAG_NAME = "duoflow-ui";
export const PAGE_SHELL_GEN_ATTR = "data-duoflow-shell-gen";
export const CONTENT_GEN_ATTR = "data-duoflow-content-gen";

const CONTENT_TEARDOWN_KEY = "__duoflowContentTeardown" as const;

type ContentTeardownHost = typeof globalThis & {
  [CONTENT_TEARDOWN_KEY]?: () => void;
};

/**
 * Detect whether a Chrome MV3 content script's extension context has been
 * invalidated (e.g. after reloading or updating the unpacked extension).
 * Returns false in non-extension test environments where `chrome` is absent.
 */
export function isExtensionContextInvalidated(
  runtime: { id?: string } | undefined = typeof chrome !== "undefined" ? chrome.runtime : undefined,
  hasChrome = typeof chrome !== "undefined",
): boolean {
  if (!hasChrome && runtime === undefined) return false;
  try {
    return !runtime?.id;
  } catch {
    return true;
  }
}

/**
 * Remove any orphaned `<duoflow-ui>` hosts left behind by earlier extension
 * reloads whose WXT `CustomEvent.detail` was stripped across Chrome Isolated Worlds.
 */
export function pruneStalePageShellHosts(doc: Document, activeGeneration: string): number {
  let removed = 0;
  for (const host of doc.querySelectorAll<HTMLElement>(PAGE_SHELL_TAG_NAME)) {
    if (host.getAttribute(PAGE_SHELL_GEN_ATTR) === activeGeneration) continue;
    host.remove();
    removed += 1;
  }
  return removed;
}

export interface ContentShellLifecycle {
  readonly generation: string;
  isDisposed(): boolean;
  dispose(): void;
}

/**
 * Enforces a single live DuoFlow content-script shell per document across both:
 * 1. Same Isolated World duplicate injections (via globalThis teardown hook);
 * 2. Cross-Isolated-World extension reloads (via shared DOM attribute +
 *    `chrome.runtime.id` invalidation check, immune to host-page tampering).
 */
export function installContentShellLifecycle(options: {
  doc?: Document;
  host?: ContentTeardownHost;
  generation?: string;
  isInvalidated?: () => boolean;
  onDispose: () => void;
}): ContentShellLifecycle {
  const doc = options.doc ?? document;
  const host = options.host ?? (globalThis as ContentTeardownHost);
  const generation = options.generation ?? crypto.randomUUID();
  const isInvalidated = options.isInvalidated ?? (() => isExtensionContextInvalidated());

  // Same-world singleton: tear down any earlier instance in this Isolated World.
  try {
    host[CONTENT_TEARDOWN_KEY]?.();
  } catch {
    // Ignore errors from a stale teardown callback.
  }

  // Publish the new generation on the shared DOM so orphaned Isolated Worlds
  // from prior extension reloads detect supersession immediately, and prune any
  // already-orphaned `<duoflow-ui>` hosts.
  doc.documentElement?.setAttribute(CONTENT_GEN_ATTR, generation);
  pruneStalePageShellHosts(doc, generation);

  let disposed = false;
  let observer: MutationObserver | undefined;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    observer?.disconnect();
    observer = undefined;
    if (host[CONTENT_TEARDOWN_KEY] === dispose) {
      delete host[CONTENT_TEARDOWN_KEY];
    }
    options.onDispose();
  };

  host[CONTENT_TEARDOWN_KEY] = dispose;

  if (typeof MutationObserver !== "undefined" && doc.documentElement) {
    observer = new MutationObserver(() => {
      if (disposed) return;
      if (doc.documentElement?.getAttribute(CONTENT_GEN_ATTR) !== generation && isInvalidated()) {
        dispose();
      }
    });
    observer.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: [CONTENT_GEN_ATTR],
    });
  }

  return {
    generation,
    isDisposed: () => disposed,
    dispose,
  };
}

const PAGE_SHELL_HOST_STYLES: ReadonlyArray<readonly [string, string]> = [
  ["position", "fixed"],
  ["inset", "0"],
  ["z-index", "2147483645"],
  ["display", "block"],
  ["flex-direction", "row"],
  ["writing-mode", "horizontal-tb"],
  ["color", "CanvasText"],
  ["width", "100vw"],
  ["height", "100vh"],
  ["margin", "0"],
  ["padding", "0"],
  ["border", "0"],
  ["box-sizing", "border-box"],
  ["overflow", "visible"],
  ["pointer-events", "none"],
];

/** Reset the WXT host itself without changing styles inside its shadow root. */
export function isolatePageShellHost(host: HTMLElement): void {
  host.style.setProperty("all", "initial", "important");
  for (const [property, value] of PAGE_SHELL_HOST_STYLES) {
    host.style.setProperty(property, value, "important");
  }
}

const PAGE_SHELL_MOUNT_TEXT_STYLES: ReadonlyArray<readonly [string, string]> = [
  ["font-size", "14px"],
  ["line-height", "1.65"],
  [
    "font-family",
    'var(--wa-font-body, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif)',
  ],
  ["writing-mode", "horizontal-tb"],
  ["letter-spacing", "0"],
  ["word-break", "normal"],
  ["direction", "ltr"],
  ["font-style", "normal"],
  ["font-kerning", "normal"],
  ["text-align", "left"],
  ["text-transform", "none"],
];

/** Pin product typography at the shadow mount so it cannot inherit page metrics. */
export function applyPageShellMountTypography(mount: HTMLElement): void {
  for (const [property, value] of PAGE_SHELL_MOUNT_TEXT_STYLES) {
    mount.style.setProperty(property, value);
  }
}

/** The shell watchdog reattaches only after body exists; never place it beside body under html. */
export function pageShellReattachTarget(document: Document): HTMLElement | null {
  return document.body;
}

export interface PageShellMountState {
  /** WXT owns a first/repeated autoMount while this is set. */
  autoMountPending: boolean;
  /** A watchdog initiated mount is between selecting its action and connecting the host. */
  mountInProgress: boolean;
  /** The same WXT host has completed at least one mount. */
  hasMounted: boolean;
}

export interface PageShellWatchdogSnapshot {
  hostConnected: boolean;
  targetAvailable: boolean;
}

export type PageShellWatchdogAction = "skip" | "wait" | "mount" | "reattach";

/**
 * Keep the watchdog from racing WXT autoMount or appending a host that is
 * already connected. Reuse the same host after body replacement.
 */
export function pageShellWatchdogAction(
  state: PageShellMountState,
  snapshot: PageShellWatchdogSnapshot,
): PageShellWatchdogAction {
  if (state.mountInProgress || snapshot.hostConnected) return "skip";
  if (!snapshot.targetAvailable) return "wait";
  if (state.autoMountPending) return "skip";
  return state.hasMounted ? "reattach" : "mount";
}
