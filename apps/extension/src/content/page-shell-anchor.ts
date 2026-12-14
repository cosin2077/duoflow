/** Keep the page surface in the document's sequential focus order. */
export const PAGE_SHELL_UI_ANCHOR = "body";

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
