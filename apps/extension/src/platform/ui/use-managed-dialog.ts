import { type RefObject, useEffect, useRef } from "react";

interface ManagedDialogEntry {
  dialog: HTMLElement;
  trigger?: HTMLElement;
}

const dialogStack: ManagedDialogEntry[] = [];
const inertState = new Map<HTMLElement, boolean>();

function focusableElements(dialog: HTMLElement): HTMLElement[] {
  return [
    ...dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
    ),
  ].filter((element) => !element.hidden && element.getAttribute("aria-hidden") !== "true");
}

function parentBranch(element: Element): Element | undefined {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : undefined;
}

function refreshInertState(): void {
  for (const [element, wasInert] of inertState) element.inert = wasInert;
  inertState.clear();
  const active = dialogStack.at(-1);
  if (!active?.dialog.isConnected) return;

  let branch: Element = active.dialog;
  for (let parent = parentBranch(branch); parent; parent = parentBranch(branch)) {
    for (const sibling of parent.children) {
      if (sibling === branch || !(sibling instanceof HTMLElement) || sibling.tagName === "STYLE") {
        continue;
      }
      inertState.set(sibling, sibling.inert);
      sibling.inert = true;
    }
    branch = parent;
  }
}

export function useManagedDialog<T extends HTMLElement>(
  onClose: () => void,
  initialFocus: string,
): RefObject<T | null> {
  const dialogRef = useRef<T>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const trigger =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const entry: ManagedDialogEntry = { dialog, ...(trigger ? { trigger } : {}) };
    dialogStack.push(entry);
    refreshInertState();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (dialogStack.at(-1) !== entry) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusables = focusableElements(dialog);
      if (focusables.length === 0) {
        event.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0];
      const last = focusables.at(-1);
      if (
        event.shiftKey &&
        (document.activeElement === first || !dialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        last?.focus({ preventScroll: true });
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus({ preventScroll: true });
      }
    };
    dialog.addEventListener("keydown", handleKeyDown);
    const frame = window.requestAnimationFrame(() => {
      if (dialogStack.at(-1) !== entry || !dialog.isConnected) return;
      const target =
        dialog.querySelector<HTMLElement>(initialFocus) ?? focusableElements(dialog)[0];
      if (target) target.focus({ preventScroll: true });
      else {
        dialog.tabIndex = -1;
        dialog.focus({ preventScroll: true });
      }
    });

    return () => {
      window.cancelAnimationFrame(frame);
      dialog.removeEventListener("keydown", handleKeyDown);
      const index = dialogStack.indexOf(entry);
      if (index >= 0) dialogStack.splice(index, 1);
      refreshInertState();
      if (entry.trigger?.isConnected && !entry.trigger.inert) {
        entry.trigger.focus({ preventScroll: true });
      }
    };
  }, [initialFocus]);

  return dialogRef;
}
