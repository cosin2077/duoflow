/** Keep the page surface in the document's sequential focus order. */
export const PAGE_SHELL_UI_ANCHOR = "body";

/** The shell watchdog reattaches only after body exists; never place it beside body under html. */
export function pageShellReattachTarget(document: Document): HTMLElement | null {
  return document.body;
}
