import { useSyncExternalStore } from "react";

type InteractionModality = "pointer" | "keyboard";

let modality: InteractionModality = "pointer";
const listeners = new Set<() => void>();
let attached = false;

function notify() {
  for (const listener of listeners) listener();
}

function onKeyDown(event: KeyboardEvent) {
  if (
    event.key === "Tab" ||
    event.key.startsWith("Arrow") ||
    event.key === "Enter" ||
    event.key === " "
  ) {
    if (modality !== "keyboard") {
      modality = "keyboard";
      notify();
    }
  }
}

function onPointerDown() {
  if (modality !== "pointer") {
    modality = "pointer";
    notify();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!attached && typeof document !== "undefined") {
    attached = true;
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && attached && typeof document !== "undefined") {
      attached = false;
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    }
  };
}

function getSnapshot(): InteractionModality {
  return modality;
}

/**
 * Shared singleton tracker for keyboard vs pointer modality (1 document listener pair
 * across the entire surface instead of N pairs per mounted menu/button).
 */
export function useInteractionModality(): InteractionModality {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
