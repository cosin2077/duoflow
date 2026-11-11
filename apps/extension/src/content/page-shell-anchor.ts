/** Keep the page surface in the document's sequential focus order. */
export const PAGE_SHELL_UI_ANCHOR = "body";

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
