export const ISOLATED_PASTE_EVENT = "web-assist:isolated-paste";

export interface IsolatedPasteDetail {
  clipboardData: DataTransfer | null;
}

const OWNED_UI_SELECTOR = [
  "[data-web-assist-root]",
  "[data-web-assist-hook-approval]",
  "[data-web-assist-pointer-root]",
  ".wa-root",
  "#webassist-toasts",
  '[data-wa-owned="web-assist"]',
].join(",");

function isElement(node: EventTarget): node is Element {
  return (node as Node).nodeType === 1 && typeof (node as Element).matches === "function";
}

function isOwnedUiEvent(event: Event): boolean {
  return event.composedPath().some((node) => isElement(node) && node.matches(OWNED_UI_SELECTOR));
}

/**
 * Keep host-page capture listeners from applying editing commands to the product UI
 * inputs. CTRL/CMD and paste events still use the browser's default editing
 * behavior; file paste is forwarded to the focused input as a non-composed event.
 */
export function installUiInputIsolation(ownerWindow: Window): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.ctrlKey && !event.metaKey) return;
    if (event.key.length !== 1 || event.isComposing || event.keyCode === 229) return;
    if (!isOwnedUiEvent(event)) return;
    event.stopImmediatePropagation();
  };
  const onPaste = (event: ClipboardEvent) => {
    if (!isOwnedUiEvent(event)) return;
    event.stopImmediatePropagation();
    const target = event.composedPath()[0];
    if (!target || !isElement(target)) return;
    const forwarded = new CustomEvent<IsolatedPasteDetail>(ISOLATED_PASTE_EVENT, {
      bubbles: true,
      cancelable: true,
      composed: false,
      detail: { clipboardData: event.clipboardData },
    });
    if (!target.dispatchEvent(forwarded)) event.preventDefault();
  };
  ownerWindow.addEventListener("keydown", onKeyDown, true);
  ownerWindow.addEventListener("paste", onPaste, true);
  return () => {
    ownerWindow.removeEventListener("keydown", onKeyDown, true);
    ownerWindow.removeEventListener("paste", onPaste, true);
  };
}

export function subscribeIsolatedPaste(
  element: HTMLElement,
  handler: (clipboardData: DataTransfer) => boolean,
): () => void {
  const listener = (event: Event) => {
    const clipboardData = (event as CustomEvent<IsolatedPasteDetail>).detail?.clipboardData;
    if (!clipboardData || !handler(clipboardData)) return;
    event.preventDefault();
  };
  element.addEventListener(ISOLATED_PASTE_EVENT, listener);
  return () => element.removeEventListener(ISOLATED_PASTE_EVENT, listener);
}
