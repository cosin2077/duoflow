import type { ResearchAnchorRecord, ShortcutSettings, TextQuoteAnchor } from "@duoflow/contracts";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { isExtensionContextInvalidated } from "../../content/page-shell-anchor";
import {
  positionResearchPopover,
  type ResearchPopoverPosition,
} from "../../features/research/floating-position";
import {
  type HoldSelection,
  HoldToExplainController,
} from "../../features/research/hold-to-explain";
import { trimSelectionRange } from "../../features/research/selection-range";
import { createTextQuote, createTextQuoteSegments } from "../../features/research/text-quote";
import type { SelectionSpeechState, SelectionState } from "./overlay-helpers";

export interface UseSelectionAndHoldOptions {
  extensionEnabled: boolean;
  selectionToolbarEnabled: boolean;
  holdToExplainEnabled: boolean;
  hostSelectionBySite: ShortcutSettings["hostSelectionBySite"];
  captureActiveRef: RefObject<boolean>;
  hasBlockingModal: boolean;
  runTranslation: (input: {
    text: string;
    position: ResearchPopoverPosition;
    anchor?: TextQuoteAnchor;
    range?: Range;
    kind?: "translation" | "explanation";
    researchAnchorId?: ResearchAnchorRecord["id"];
  }) => void;
}

export function useSelectionAndHold({
  extensionEnabled,
  selectionToolbarEnabled,
  holdToExplainEnabled,
  hostSelectionBySite,
  captureActiveRef,
  hasBlockingModal,
  runTranslation,
}: UseSelectionAndHoldOptions) {
  const [selection, setSelection] = useState<SelectionState>();
  const selectionRef = useRef<SelectionState | undefined>(undefined);
  const [holdArmed, setHoldArmed] = useState(false);
  const [selectionSpeech, setSelectionSpeech] = useState<SelectionSpeechState>();

  // Selection toolbar tracking (respects global selectionToolbarEnabled, active modals, and per-site hostSelectionBySite).
  useEffect(() => {
    const selectionBlocked =
      !extensionEnabled ||
      !selectionToolbarEnabled ||
      hasBlockingModal ||
      isExtensionContextInvalidated() ||
      (typeof location !== "undefined" && Boolean(hostSelectionBySite[location.host]));
    if (selectionBlocked) {
      setSelection(undefined);
      selectionRef.current = undefined;
      return;
    }
    const updateSelection = (event: Event) => {
      if (isExtensionContextInvalidated()) {
        selectionRef.current = undefined;
        setSelection(undefined);
        return;
      }
      const current = document.getSelection();
      if (!current || current.rangeCount === 0 || current.isCollapsed) {
        selectionRef.current = undefined;
        setSelection(undefined);
        return;
      }
      const rawRange = current.getRangeAt(0);
      const anchorNode = rawRange.commonAncestorContainer;
      const anchorElement =
        anchorNode.nodeType === Node.ELEMENT_NODE
          ? (anchorNode as Element)
          : anchorNode.parentElement;
      if (anchorElement?.closest("[data-duoflow-root], [data-duoflow-owned]")) return;
      const startEl =
        rawRange.startContainer.nodeType === Node.ELEMENT_NODE
          ? (rawRange.startContainer as Element)
          : rawRange.startContainer.parentElement;
      const endEl =
        rawRange.endContainer.nodeType === Node.ELEMENT_NODE
          ? (rawRange.endContainer as Element)
          : rawRange.endContainer.parentElement;
      // Avoid interrupting developers selecting code snippets inside <pre> / <code> blocks.
      if (startEl?.closest("pre, code") && endEl?.closest("pre, code")) {
        selectionRef.current = undefined;
        setSelection(undefined);
        return;
      }
      const trimmed = trimSelectionRange(rawRange);
      const text = trimmed.toString().trim();
      if (!text) {
        selectionRef.current = undefined;
        setSelection(undefined);
        return;
      }
      try {
        const measuredBounds =
          typeof trimmed.getBoundingClientRect === "function"
            ? trimmed.getBoundingClientRect()
            : { left: 0, top: 0, bottom: 0, width: 0 };
        const bounds =
          measuredBounds.width > 0 || measuredBounds.bottom > measuredBounds.top
            ? measuredBounds
            : {
                left:
                  event.type === "pointerup" && "clientX" in event
                    ? Number(event.clientX)
                    : window.innerWidth / 2,
                top:
                  event.type === "pointerup" && "clientY" in event
                    ? Number(event.clientY)
                    : window.innerHeight / 2,
                bottom:
                  event.type === "pointerup" && "clientY" in event
                    ? Number(event.clientY)
                    : window.innerHeight / 2,
                width: 0,
              };
        const anchor = createTextQuote(trimmed);
        let segments: TextQuoteAnchor[] | undefined;
        try {
          segments = createTextQuoteSegments(trimmed);
        } catch {
          segments = [anchor];
        }
        const next: SelectionState = {
          text,
          anchor,
          ...(segments ? { segments } : {}),
          range: trimmed.cloneRange(),
          position: positionResearchPopover(bounds, window.innerWidth),
          toolbarPosition: positionResearchPopover(bounds, window.innerWidth, {
            alignment: "left",
            width: 320,
            preferAbove: true,
          }),
        };
        selectionRef.current = next;
        setSelection(next);
      } catch {
        // Ignore detached ranges during rapid DOM updates.
      }
    };
    const isInsideOwnUi = (event: Event): boolean => {
      const path = typeof event.composedPath === "function" ? event.composedPath() : [];
      for (const node of path) {
        if (
          node instanceof Element &&
          (node.hasAttribute("data-duoflow-owned") || node.hasAttribute("data-duoflow-root"))
        ) {
          return true;
        }
      }
      const target = event.target;
      return (
        target instanceof Element &&
        Boolean(target.closest("[data-duoflow-root], [data-duoflow-owned]"))
      );
    };
    let interactingWithOwnUi = false;
    const onPointerDown = (event: Event) => {
      interactingWithOwnUi = isInsideOwnUi(event);
    };
    const onPointerUp = (event: Event) => {
      if (interactingWithOwnUi || isInsideOwnUi(event)) {
        window.setTimeout(() => {
          interactingWithOwnUi = false;
        }, 0);
        return;
      }
      interactingWithOwnUi = false;
      updateSelection(event);
    };
    const onPointerCancel = () => {
      interactingWithOwnUi = false;
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.shiftKey || event.key === "Shift") updateSelection(event);
    };
    const onSelectionChange = () => {
      if (interactingWithOwnUi) return;
      const active = document.activeElement;
      if (
        active instanceof Element &&
        active.closest("[data-duoflow-root], [data-duoflow-owned]")
      ) {
        return;
      }
      const current = document.getSelection();
      if (!current || current.rangeCount === 0 || current.isCollapsed) {
        if (selectionRef.current) {
          selectionRef.current = undefined;
          setSelection(undefined);
        }
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("pointercancel", onPointerCancel);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointercancel", onPointerCancel);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [extensionEnabled, hasBlockingModal, hostSelectionBySite, selectionToolbarEnabled]);

  const dismissSelection = useCallback(() => {
    selectionRef.current = undefined;
    setSelection(undefined);
    document.getSelection()?.removeAllRanges();
  }, []);

  // Hold-to-Explain gesture.
  useEffect(() => {
    if (!extensionEnabled || !holdToExplainEnabled) return;
    const readSelection = (): HoldSelection | undefined => {
      const current = document.getSelection();
      if (!current || current.rangeCount === 0 || current.isCollapsed) return undefined;
      const range = trimSelectionRange(current.getRangeAt(0));
      const text = range.toString().trim();
      return text ? { text, range } : undefined;
    };
    const controller = new HoldToExplainController({
      enabled: () => extensionEnabled && holdToExplainEnabled && !captureActiveRef.current,
      hasBlockingModal: () => hasBlockingModal,
      getSelection: readSelection,
      onStateChange: (state) => setHoldArmed(state !== "idle"),
      onTrigger: (hold: HoldSelection) => {
        const bounds =
          typeof hold.range.getBoundingClientRect === "function"
            ? hold.range.getBoundingClientRect()
            : {
                left: window.innerWidth / 2,
                top: window.innerHeight / 2,
                bottom: window.innerHeight / 2,
                width: 0,
              };
        let anchor: TextQuoteAnchor | undefined;
        try {
          anchor = createTextQuote(hold.range);
        } catch {
          anchor = undefined;
        }
        runTranslation({
          text: hold.text,
          kind: "explanation",
          position: positionResearchPopover(bounds, window.innerWidth),
          ...(anchor ? { anchor } : {}),
          range: hold.range,
        });
      },
    });
    const onKeyDown = (event: KeyboardEvent) => {
      controller.handleKeyDown(event);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      controller.handleKeyUp(event);
    };
    const onPointerDown = (event: PointerEvent) => {
      controller.handlePointerDown(event);
    };
    const onPointerUp = (event: PointerEvent) => {
      controller.handlePointerUp(event);
    };
    const onPointerCancel = (event: PointerEvent) => {
      controller.handlePointerCancel(event);
    };
    const onBlur = () => controller.handleBlur();
    const onVisibilityChange = () => controller.handleVisibilityChange(document.hidden);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keyup", onKeyUp, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerCancel, true);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("keyup", onKeyUp, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerCancel, true);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      controller.dispose();
    };
  }, [captureActiveRef, extensionEnabled, hasBlockingModal, holdToExplainEnabled, runTranslation]);

  return {
    selection,
    selectionRef,
    dismissSelection,
    holdArmed,
    selectionSpeech,
    setSelectionSpeech,
  };
}
