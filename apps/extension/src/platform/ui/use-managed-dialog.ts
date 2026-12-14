import { type RefObject, useEffect, useRef, useSyncExternalStore } from "react";
import { pageUiStateFor } from "./page-ui-state";
import { deepActiveElement, getFocusableElements, lockDocumentScroll } from "./ui-root";

export interface ManagedDialogOptions {
  enabled?: boolean;
  modal?: boolean;
  trapFocus?: boolean;
  focusContainer?: boolean;
  lockScroll?: boolean;
  trigger?: HTMLElement | null;
  onEscape?(event: KeyboardEvent): void;
}

interface ManagedDialogEntry {
  dialog: HTMLElement;
  ownerDocument: Document;
  scope: Node;
  trigger?: HTMLElement;
  modal: boolean;
  focusFrame: number | undefined;
  order: number;
}

const dialogStacks = new Map<Node, ManagedDialogEntry[]>();
const inertState = new Map<HTMLElement, boolean>();
let dialogOrder = 0;
function topDialog(document: Document): ManagedDialogEntry | undefined {
  let latest: ManagedDialogEntry | undefined;
  for (const stack of dialogStacks.values()) {
    for (const entry of stack)
      if (
        entry.ownerDocument === document &&
        entry.dialog.isConnected &&
        (!latest || entry.order > latest.order)
      )
        latest = entry;
  }
  return latest;
}

function parentBranch(element: Element, scope: Node): Element | undefined {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root instanceof ShadowRoot && root !== scope ? root.host : undefined;
}

function applyInert(
  dialog: HTMLElement,
  scope: Node,
  ownedDialogs: readonly HTMLElement[] = [],
): void {
  let branch: Element = dialog;
  for (let parent = parentBranch(branch, scope); parent; parent = parentBranch(branch, scope)) {
    for (const sibling of parent.children) {
      if (
        sibling === branch ||
        !(sibling instanceof HTMLElement) ||
        sibling.tagName === "STYLE" ||
        ownedDialogs.some((owned) => sibling.contains(owned))
      ) {
        continue;
      }
      if (!inertState.has(sibling)) inertState.set(sibling, sibling.inert);
      sibling.inert = true;
    }
    branch = parent;
  }
}

function refreshInertState(): void {
  for (const [element, wasInert] of inertState) element.inert = wasInert;
  inertState.clear();
  for (const entries of dialogStacks.values()) {
    const modalIndex = entries.findLastIndex((entry) => entry.modal);
    const active = entries[modalIndex];
    if (active?.dialog.isConnected)
      applyInert(
        active.dialog,
        active.scope,
        entries.slice(modalIndex + 1).map((entry) => entry.dialog),
      );
  }
}

function stackFor(scope: Node): ManagedDialogEntry[] {
  const current = dialogStacks.get(scope);
  if (current) return current;
  const created: ManagedDialogEntry[] = [];
  dialogStacks.set(scope, created);
  return created;
}

export function hasActiveManagedDialog(ownerDocument: Document = globalThis.document): boolean {
  return topDialog(ownerDocument) !== undefined;
}

export function useManagedDialog<T extends HTMLElement>(
  onClose: () => void,
  initialFocus: string,
  options: ManagedDialogOptions | boolean = {},
): RefObject<T | null> {
  const dialogRef = useRef<T>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const escapeRef = useRef(typeof options === "boolean" ? undefined : options.onEscape);
  escapeRef.current = typeof options === "boolean" ? undefined : options.onEscape;
  const pageUiState = pageUiStateFor(document);
  const dismissed = useSyncExternalStore(pageUiState.subscribe, pageUiState.snapshot);
  const enabled =
    !dismissed && (typeof options === "boolean" ? options : (options.enabled ?? true));
  const modal = typeof options === "boolean" ? true : (options.modal ?? true);
  const trapFocus = typeof options === "boolean" ? true : (options.trapFocus ?? true);
  const focusContainer = typeof options === "boolean" ? false : (options.focusContainer ?? false);
  const lockScroll = typeof options === "boolean" ? false : (options.lockScroll ?? false);
  const explicitTrigger = typeof options === "boolean" ? undefined : options.trigger;

  useEffect(() => {
    if (!enabled) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const ownerDocument = dialog.ownerDocument;
    const scope = dialog.getRootNode();
    const active = deepActiveElement(ownerDocument);
    const trigger =
      explicitTrigger ??
      (active instanceof HTMLElement && !dialog.contains(active) ? active : undefined);
    const entry: ManagedDialogEntry = {
      dialog,
      ownerDocument,
      scope,
      ...(trigger ? { trigger } : {}),
      modal,
      focusFrame: undefined,
      order: ++dialogOrder,
    };
    const stack = stackFor(scope);
    const view = ownerDocument.defaultView;
    for (const existing of stack) {
      if (existing.focusFrame === undefined) continue;
      view?.cancelAnimationFrame(existing.focusFrame);
      existing.focusFrame = undefined;
    }
    stack.push(entry);
    refreshInertState();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || topDialog(ownerDocument) !== entry) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (escapeRef.current) escapeRef.current(event);
        else closeRef.current();
        return;
      }
      if (event.key !== "Tab" || !trapFocus) return;
      const current = deepActiveElement(ownerDocument);
      // A non-modal dialog (e.g. InlineAgentCard) must not steal Shift+Tab from outside host UI.
      if (!modal && (!current || !dialog.contains(current))) return;
      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) {
        event.preventDefault();
        dialog.tabIndex = -1;
        dialog.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0];
      const last = focusables.at(-1);
      if (event.shiftKey && (current === first || !current || !dialog.contains(current))) {
        event.preventDefault();
        last?.focus({ preventScroll: true });
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first?.focus({ preventScroll: true });
      }
    };
    const unlockScroll = lockScroll ? lockDocumentScroll(ownerDocument) : undefined;
    // Listen on the root boundary (ShadowRoot / Document) instead of `dialog` directly so
    // React's delegated `onKeyDown` inside the dialog (e.g. Select / Menu Escape) runs first.
    if (scope !== ownerDocument) {
      scope.addEventListener("keydown", handleKeyDown as EventListener);
    }
    ownerDocument.addEventListener("keydown", handleKeyDown);
    if (view) {
      entry.focusFrame = view.requestAnimationFrame(() => {
        entry.focusFrame = undefined;
        if (topDialog(ownerDocument) !== entry || !dialog.isConnected) return;
        const current = deepActiveElement(ownerDocument);
        if (current && dialog.contains(current)) return;
        if (focusContainer) {
          dialog.tabIndex = -1;
          dialog.focus({ preventScroll: true });
          return;
        }
        const target =
          dialog.querySelector<HTMLElement>(initialFocus) ?? getFocusableElements(dialog)[0];
        if (target) target.focus({ preventScroll: true });
        else {
          dialog.tabIndex = -1;
          dialog.focus({ preventScroll: true });
        }
      });
    }

    return () => {
      if (view && entry.focusFrame !== undefined) {
        view.cancelAnimationFrame(entry.focusFrame);
        entry.focusFrame = undefined;
      }
      if (scope !== ownerDocument) {
        scope.removeEventListener("keydown", handleKeyDown as EventListener);
      }
      ownerDocument.removeEventListener("keydown", handleKeyDown);
      unlockScroll?.();
      const index = stack.indexOf(entry);
      if (index >= 0) stack.splice(index, 1);
      if (stack.length === 0) dialogStacks.delete(scope);
      refreshInertState();
      if (entry.trigger?.isConnected && !entry.trigger.inert && !pageUiState.snapshot()) {
        entry.trigger.focus({ preventScroll: true });
      }
    };
  }, [
    enabled,
    explicitTrigger,
    focusContainer,
    initialFocus,
    lockScroll,
    modal,
    trapFocus,
    pageUiState,
  ]);

  return dialogRef;
}

/** A settings page is a keyboard base surface, beneath any managed overlay. */
export function useSettingsEscape(
  onEscape: (event: KeyboardEvent) => void,
): RefObject<HTMLElement | null> {
  const root = useRef<HTMLElement>(null);
  const handleEscapeRef = useRef(onEscape);
  handleEscapeRef.current = onEscape;
  useEffect(() => {
    const document = root.current?.ownerDocument;
    if (!document) return;
    const handle = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        topDialog(document)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      handleEscapeRef.current(event);
    };
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, []);
  return root;
}
