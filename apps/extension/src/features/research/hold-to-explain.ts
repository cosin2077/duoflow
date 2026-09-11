import { isSensitiveField } from "../../content/redaction";

export type HoldToExplainState = "idle" | "armed" | "selecting";

export interface HoldSelection {
  text: string;
  range: Range;
  containsTarget?: boolean;
}

export interface HoldToExplainDependencies {
  enabled(): boolean;
  hasBlockingModal?(): boolean;
  getSelection?(): HoldSelection | undefined;
  getSelectionAtPoints?(input: {
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    target: EventTarget | null;
  }): HoldSelection | undefined;
  onTrigger(selection: HoldSelection): void;
  onStateChange?(state: HoldToExplainState): void;
}

interface SelectionSnapshot {
  text: string;
  range: Range;
  startContainer: Node;
  startOffset: number;
  endContainer: Node;
  endOffset: number;
}

interface PointerState {
  id: number;
  x: number;
  y: number;
  target: EventTarget | null;
  baseline?: SelectionSnapshot;
}

function selectionSnapshot(selection: HoldSelection | undefined): SelectionSnapshot | undefined {
  if (!selection?.range) return undefined;
  const { range } = selection;
  return {
    text: String(selection.text ?? ""),
    range,
    startContainer: range.startContainer,
    startOffset: range.startOffset,
    endContainer: range.endContainer,
    endOffset: range.endOffset,
  };
}

function sameSelection(left: SelectionSnapshot | undefined, right: SelectionSnapshot | undefined) {
  return Boolean(
    left &&
      right &&
      left.text === right.text &&
      (left.range === right.range ||
        (left.startContainer === right.startContainer &&
          left.startOffset === right.startOffset &&
          left.endContainer === right.endContainer &&
          left.endOffset === right.endOffset)),
  );
}

function elementForTarget(target: EventTarget | null): Element | undefined {
  if (target instanceof Element) return target;
  return target instanceof Node ? (target.parentElement ?? undefined) : undefined;
}

function composedParent(element: Element): Element | undefined {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root instanceof ShadowRoot && root.host instanceof Element ? root.host : undefined;
}

function isEditable(element: Element): boolean {
  const value = element.getAttribute("contenteditable")?.toLowerCase();
  return value !== undefined && value !== "false";
}

export function isHoldToExplainBlockedTarget(target: EventTarget | null): boolean {
  const element = elementForTarget(target);
  if (!element) return false;
  let current: Element | undefined = element;
  while (current) {
    if (
      current.matches(
        ".wa-root, [data-web-assist-root], input, textarea, select, button, [role='textbox'], [data-sensitive]",
      ) ||
      isEditable(current)
    ) {
      return true;
    }
    if (isSensitiveField(current)) return true;
    current = composedParent(current);
  }
  return false;
}

function selectionTouchesSensitive(selection: HoldSelection): boolean {
  const { range } = selection;
  if (
    isHoldToExplainBlockedTarget(range.startContainer) ||
    isHoldToExplainBlockedTarget(range.endContainer)
  ) {
    return true;
  }
  const ownerDocument = range.startContainer.ownerDocument;
  if (!ownerDocument) return false;
  const root = ownerDocument.body ?? ownerDocument.documentElement;
  if (!root) return false;
  const walker = ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    try {
      if (range.intersectsNode(node) && isHoldToExplainBlockedTarget(node)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function containsStartTarget(selection: HoldSelection, target: EventTarget | null): boolean {
  if (typeof selection.containsTarget === "boolean") return selection.containsTarget;
  const start = selection.range.startContainer;
  if (target === start) return true;
  if (target instanceof Node && target.contains(start)) return true;
  const element = elementForTarget(target);
  return element?.contains(start) ?? false;
}

function pointerTypeIsMouse(event: Pick<PointerEvent, "pointerType">): boolean {
  return !event.pointerType || event.pointerType === "mouse";
}

export class HoldToExplainController {
  private currentState: HoldToExplainState = "idle";
  private pointer: PointerState | undefined;
  private enabledState = true;

  constructor(private readonly dependencies: HoldToExplainDependencies) {}

  get state(): HoldToExplainState {
    return this.currentState;
  }

  setEnabled(enabled: boolean): void {
    this.enabledState = enabled;
    if (!enabled) this.reset();
  }

  handleKeyDown(event: Pick<KeyboardEvent, "key" | "repeat">): boolean {
    if (
      event.key !== "Alt" ||
      event.repeat ||
      !this.enabledState ||
      !this.dependencies.enabled() ||
      this.dependencies.hasBlockingModal?.()
    ) {
      return false;
    }
    this.pointer = undefined;
    this.setState("armed");
    return true;
  }

  handleKeyUp(event: Pick<KeyboardEvent, "key" | "altKey">): void {
    if (event.key === "Alt" || event.altKey === false) this.reset();
  }

  handlePointerDown(
    event: Pick<
      PointerEvent,
      "button" | "pointerId" | "pointerType" | "isPrimary" | "clientX" | "clientY" | "target"
    >,
  ): boolean {
    if (
      this.currentState !== "armed" ||
      event.button !== 0 ||
      event.isPrimary === false ||
      !pointerTypeIsMouse(event) ||
      !this.enabledState ||
      !this.dependencies.enabled() ||
      isHoldToExplainBlockedTarget(event.target) ||
      this.dependencies.hasBlockingModal?.()
    ) {
      return false;
    }
    const baseline = selectionSnapshot(this.dependencies.getSelection?.());
    this.pointer = {
      id: event.pointerId,
      x: Number(event.clientX) || 0,
      y: Number(event.clientY) || 0,
      target: event.target,
      ...(baseline === undefined ? {} : { baseline }),
    };
    this.setState("selecting");
    return true;
  }

  handlePointerUp(
    event: Pick<PointerEvent, "pointerId" | "pointerType" | "clientX" | "clientY">,
  ): boolean {
    const pointer = this.pointer;
    if (
      this.currentState !== "selecting" ||
      !pointer ||
      event.pointerId !== pointer.id ||
      !pointerTypeIsMouse(event)
    ) {
      this.reset();
      return false;
    }
    const moved =
      Math.hypot(
        (Number(event.clientX) || 0) - pointer.x,
        (Number(event.clientY) || 0) - pointer.y,
      ) >= 4;
    const selection = moved
      ? (this.dependencies.getSelection?.() ??
        this.dependencies.getSelectionAtPoints?.({
          startX: pointer.x,
          startY: pointer.y,
          endX: Number(event.clientX) || 0,
          endY: Number(event.clientY) || 0,
          target: pointer.target,
        }))
      : undefined;
    const baseline = pointer.baseline;
    const allowed =
      this.enabledState && this.dependencies.enabled() && !this.dependencies.hasBlockingModal?.();
    this.reset();
    if (
      !allowed ||
      !selection?.text.trim() ||
      !selection.range ||
      sameSelection(baseline, selectionSnapshot(selection)) ||
      !containsStartTarget(selection, pointer.target) ||
      selectionTouchesSensitive(selection)
    ) {
      return false;
    }
    this.dependencies.onTrigger({
      ...selection,
      range: selection.range.cloneRange?.() ?? selection.range,
    });
    return true;
  }

  handlePointerCancel(event?: Pick<PointerEvent, "pointerId">): void {
    if (!this.pointer || event?.pointerId === undefined || event.pointerId === this.pointer.id) {
      this.reset();
    }
  }

  handleBlur(): void {
    this.reset();
  }

  handleVisibilityChange(hidden: boolean): void {
    if (hidden) this.reset();
  }

  handleEscape(): void {
    this.reset();
  }

  cancel(): void {
    this.reset();
  }

  dispose(): void {
    this.reset();
  }

  private setState(state: HoldToExplainState): void {
    this.currentState = state;
    this.dependencies.onStateChange?.(state);
  }

  private reset(): void {
    this.pointer = undefined;
    if (this.currentState !== "idle") this.setState("idle");
  }
}
