import { PageControlError } from "../features/page-control/types";
import { constrainedInputHint, formatConstrainedInput } from "./input-value";
import { isSensitiveField } from "./redaction";

type Modifier = "shift" | "ctrl" | "alt" | "meta";
type UiEventInit = MouseEventInit & {
  pointerId?: number;
  pointerType?: string;
  isPrimary?: boolean;
};

function modifierFlags(
  modifiers: Modifier[],
): Pick<MouseEventInit, "shiftKey" | "ctrlKey" | "altKey" | "metaKey"> {
  return {
    shiftKey: modifiers.includes("shift"),
    ctrlKey: modifiers.includes("ctrl"),
    altKey: modifiers.includes("alt"),
    metaKey: modifiers.includes("meta"),
  };
}

function dispatchMouseEvent(
  element: Element,
  type: string,
  init: UiEventInit,
  pointer = false,
): boolean {
  const view = element.ownerDocument.defaultView;
  const EventConstructor =
    pointer && view?.PointerEvent !== undefined
      ? view.PointerEvent
      : (view?.MouseEvent ?? MouseEvent);
  try {
    return element.dispatchEvent(new EventConstructor(type, { ...init, view }));
  } catch (error) {
    if (
      !(error instanceof TypeError) ||
      !/member view|Failed to convert value to 'Window'/u.test(String(error.message))
    )
      throw error;
    return element.dispatchEvent(new EventConstructor(type, init));
  }
}

function dispatchMouseMoveSequence(
  element: Element,
  clientX: number,
  clientY: number,
  modifiers: Modifier[],
): void {
  const base: UiEventInit = {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    button: 0,
    buttons: 0,
    detail: 0,
    ...modifierFlags(modifiers),
  };
  const pointer = { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true };
  dispatchMouseEvent(element, "pointerover", pointer, true);
  dispatchMouseEvent(element, "pointerenter", pointer, true);
  dispatchMouseEvent(element, "mouseover", base);
  dispatchMouseEvent(element, "mouseenter", base);
  dispatchMouseEvent(element, "pointermove", pointer, true);
  dispatchMouseEvent(element, "mousemove", base);
}

function dispatchClickSequence(
  element: Element,
  clientX: number,
  clientY: number,
  options: {
    button?: "left" | "right" | "middle";
    clickCount?: number;
    modifiers?: Modifier[];
  },
): boolean {
  const button = options.button === "right" ? 2 : options.button === "middle" ? 1 : 0;
  const buttons = button === 0 ? 1 : button === 1 ? 4 : 2;
  const detail = Math.min(Math.max(options.clickCount ?? 1, 1), 3);
  const base: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    button,
    detail,
    ...modifierFlags(options.modifiers ?? []),
  };
  dispatchMouseMoveSequence(element, clientX, clientY, options.modifiers ?? []);
  dispatchMouseEvent(element, "pointerdown", { ...base, buttons }, true);
  dispatchMouseEvent(element, "mousedown", { ...base, buttons });
  dispatchMouseEvent(element, "pointerup", { ...base, buttons: 0 }, true);
  dispatchMouseEvent(element, "mouseup", { ...base, buttons: 0 });
  if (button === 2) {
    return dispatchMouseEvent(element, "contextmenu", { ...base, buttons: 0 });
  }
  if (button === 1) {
    return dispatchMouseEvent(element, "auxclick", { ...base, buttons: 0 });
  }
  const allowed = dispatchMouseEvent(element, "click", { ...base, buttons: 0 });
  if (detail > 1) {
    dispatchMouseEvent(element, "dblclick", { ...base, buttons: 0 });
    if (detail > 2) dispatchMouseEvent(element, "click", { ...base, buttons: 0 });
  }
  return allowed;
}

export function clickElement(
  element: Element,
  options: {
    button?: "left" | "right" | "middle";
    clickCount?: number;
    modifiers?: Modifier[];
  } = {},
): boolean {
  if (!(element instanceof HTMLElement)) {
    throw new PageControlError("NOT_FOUND", "The target cannot be clicked");
  }
  if (
    ("disabled" in element && Boolean((element as HTMLButtonElement).disabled)) ||
    element.getAttribute("aria-disabled") === "true"
  ) {
    throw new PageControlError("PERMISSION_DENIED", "The target is disabled");
  }
  element.scrollIntoView?.({ block: "center", inline: "center" });
  element.focus();
  const bounds = element.getBoundingClientRect();
  return dispatchClickSequence(
    element,
    bounds.left + bounds.width / 2,
    bounds.top + bounds.height / 2,
    options,
  );
}

export function clickElementAt(
  element: Element,
  clientX: number,
  clientY: number,
  options: {
    button?: "left" | "right" | "middle";
    clickCount?: number;
    modifiers?: Modifier[];
  } = {},
): boolean {
  if (
    ("disabled" in element && Boolean((element as HTMLButtonElement).disabled)) ||
    element.getAttribute("aria-disabled") === "true"
  ) {
    throw new PageControlError("PERMISSION_DENIED", "The target is disabled");
  }
  if (element instanceof HTMLElement) element.focus();
  return dispatchClickSequence(element, clientX, clientY, options);
}

export function inputElement(
  element: Element,
  value: string,
  options: { allowSensitive?: boolean; mode?: "replace" | "append" } = {},
): void {
  if (isSensitiveField(element) && options.allowSensitive !== true) {
    throw new PageControlError("PERMISSION_DENIED", "Sensitive fields require direct user input");
  }
  const appendMode = options.mode === "append";
  const view = element.ownerDocument.defaultView;
  const isHtmlElement =
    element instanceof HTMLElement ||
    Boolean(view?.HTMLElement && element instanceof view.HTMLElement);
  const contentEditable =
    isHtmlElement &&
    ((element as HTMLElement).isContentEditable ||
      (element.hasAttribute("contenteditable") &&
        element.getAttribute("contenteditable")?.toLowerCase() !== "false") ||
      element.ownerDocument.designMode === "on");
  const InputCtor = view?.HTMLInputElement ?? HTMLInputElement;
  const TextAreaCtor = view?.HTMLTextAreaElement ?? HTMLTextAreaElement;
  const isInputEl = element instanceof HTMLInputElement || element instanceof InputCtor;
  const isTextAreaEl = element instanceof HTMLTextAreaElement || element instanceof TextAreaCtor;
  if (isInputEl || isTextAreaEl) {
    const inputLike = element as HTMLInputElement | HTMLTextAreaElement;
    const prototype = isInputEl ? InputCtor.prototype : TextAreaCtor.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (!setter) throw new PageControlError("NOT_FOUND", "The input value setter is unavailable");
    const isFocused = element.ownerDocument.activeElement === element;
    const caretBase =
      appendMode && isFocused && typeof inputLike.selectionStart === "number"
        ? inputLike.selectionStart
        : inputLike.value.length;
    const nextRawValue = (() => {
      if (!appendMode) return value;
      const existing = inputLike.value;
      const start = caretBase;
      const end =
        isFocused && typeof inputLike.selectionEnd === "number" ? inputLike.selectionEnd : start;
      return `${existing.slice(0, start)}${value}${existing.slice(end)}`;
    })();
    const written = isInputEl
      ? formatConstrainedInput((inputLike as HTMLInputElement).type, nextRawValue, {
          min: (inputLike as HTMLInputElement).min,
          max: (inputLike as HTMLInputElement).max,
          step: (inputLike as HTMLInputElement).step,
        })
      : nextRawValue;
    setter.call(inputLike, written);
    if (appendMode && typeof inputLike.setSelectionRange === "function") {
      try {
        const clamped = Math.min(written.length, caretBase + value.length);
        inputLike.setSelectionRange(clamped, clamped);
      } catch {
        /* Input types like email/number do not support selection ranges. */
      }
    }
    const constrainedTypes = new Set([
      "time",
      "date",
      "datetime-local",
      "month",
      "week",
      "number",
      "range",
      "color",
    ]);
    const rejectedByBrowser =
      element instanceof HTMLInputElement &&
      ((written !== nextRawValue && element.value !== written) ||
        (constrainedTypes.has(element.type.toLowerCase()) &&
          written.trim() !== "" &&
          element.value !== written));
    if (rejectedByBrowser) {
      throw new PageControlError(
        "NOT_FOUND",
        `The ${element.type} field rejected "${value}". Use ${constrainedInputHint(element.type, {
          min: element.min,
          max: element.max,
          step: element.step,
        })}.`,
      );
    }
  } else if (element instanceof HTMLSelectElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    if (!setter) throw new PageControlError("NOT_FOUND", "The select value setter is unavailable");
    setter.call(element, value);
  } else if (contentEditable) {
    const doc = element.ownerDocument;
    const wasFocused = doc.activeElement === element || element.contains(doc.activeElement);
    (element as HTMLElement).focus();
    if (appendMode) {
      const selection = view?.getSelection?.();
      if (!wasFocused && selection && typeof doc.createRange === "function") {
        const endRange = doc.createRange();
        endRange.selectNodeContents(element);
        endRange.collapse(false);
        selection.removeAllRanges();
        selection.addRange(endRange);
      }
      element.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          composed: true,
          inputType: "insertText",
          data: value,
        }),
      );
      let inserted = false;
      if (typeof doc.execCommand === "function") {
        try {
          inserted = doc.execCommand("insertText", false, value);
        } catch {
          inserted = false;
        }
      }
      if (!inserted) {
        if (
          selection &&
          selection.rangeCount > 0 &&
          element.contains(selection.getRangeAt(0).commonAncestorContainer)
        ) {
          const range = selection.getRangeAt(0);
          range.deleteContents();
          const textNode = doc.createTextNode(value);
          range.insertNode(textNode);
          range.setStartAfter(textNode);
          range.collapse(true);
          selection.removeAllRanges();
          selection.addRange(range);
        } else {
          element.appendChild(doc.createTextNode(value));
        }
      }
    } else {
      element.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          composed: true,
          inputType: "deleteContent",
          data: null,
        }),
      );
      element.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          composed: true,
          inputType: "insertText",
          data: value,
        }),
      );
      element.textContent = value;
    }
  } else {
    throw new PageControlError("NOT_FOUND", "The target does not accept text input");
  }
  element.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      composed: true,
      inputType: "insertText",
      data: value,
    }),
  );
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function requireHtmlElement(element: Element): HTMLElement {
  if (!(element instanceof HTMLElement)) {
    throw new PageControlError("NOT_FOUND", "The target is not an HTML element");
  }
  return element;
}

const KEY_SPECS: Record<string, { key: string; code: string; keyCode: number; location?: number }> =
  {
    Enter: { key: "Enter", code: "Enter", keyCode: 13 },
    Escape: { key: "Escape", code: "Escape", keyCode: 27 },
    Tab: { key: "Tab", code: "Tab", keyCode: 9 },
    Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
    Delete: { key: "Delete", code: "Delete", keyCode: 46 },
    ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
    ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
    ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
    ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
    Space: { key: " ", code: "Space", keyCode: 32 },
    Home: { key: "Home", code: "Home", keyCode: 36 },
    End: { key: "End", code: "End", keyCode: 35 },
    PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
    PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
    Shift: { key: "Shift", code: "ShiftLeft", keyCode: 16, location: 1 },
    Control: { key: "Control", code: "ControlLeft", keyCode: 17, location: 1 },
    Alt: { key: "Alt", code: "AltLeft", keyCode: 18, location: 1 },
    Meta: { key: "Meta", code: "MetaLeft", keyCode: 91, location: 1 },
  };

function keySpec(input: string): { key: string; code: string; keyCode: number; location?: number } {
  const normalized = input === " " ? "Space" : input;
  const known = KEY_SPECS[normalized];
  if (known) return known;
  if (/^F(?:[1-9]|1[0-2])$/u.test(input)) {
    return { key: input, code: input, keyCode: 111 + Number(input.slice(1)) };
  }
  if (input.length === 1) {
    const upper = input.toUpperCase();
    return {
      key: input,
      code: /[A-Z]/u.test(upper) ? `Key${upper}` : /\d/u.test(input) ? `Digit${input}` : "",
      keyCode: upper.charCodeAt(0),
    };
  }
  return { key: input, code: "", keyCode: 0 };
}

export function pressElementKey(element: Element, key: string, modifiers: Modifier[] = []): void {
  const target = requireHtmlElement(element);
  target.focus();
  const spec = keySpec(key);
  const init: KeyboardEventInit & { which: number } = {
    ...spec,
    which: spec.keyCode,
    bubbles: true,
    cancelable: true,
    ...modifierFlags(modifiers),
  };
  const view = target.ownerDocument.defaultView;
  const KeyboardEventConstructor = view?.KeyboardEvent ?? KeyboardEvent;
  for (const type of ["keydown", "keypress", "keyup"] as const) {
    const event = new KeyboardEventConstructor(type, init);
    if (event.which !== init.which) {
      Object.defineProperty(event, "which", { configurable: true, value: init.which });
    }
    target.dispatchEvent(event);
  }
}

export interface SelectOptionsOutcome {
  selected: string[];
  selectedLabels: string[];
  multiple: boolean;
}

export function selectElementOptions(element: Element, values: string[]): SelectOptionsOutcome {
  if (!(element instanceof HTMLSelectElement)) {
    throw new PageControlError(
      "NOT_FOUND",
      "The target is not a select element (for custom dropdowns or comboboxes, use click_element to open the menu and click or scroll to an option)",
    );
  }
  const normalizedValues = values.filter((value) => typeof value === "string");
  if (normalizedValues.length === 0) {
    throw new PageControlError("NOT_FOUND", "At least one option value must be provided");
  }
  const options = [...element.options];
  const findMatchingOption = (requestedValue: string): HTMLOptionElement | undefined => {
    const exact = options.find(
      ({ value, text }) => value === requestedValue || text === requestedValue,
    );
    if (exact) return exact;
    const needle = requestedValue.trim().toLowerCase();
    if (!needle) return undefined;
    const ciExact = options.find(
      ({ value, text }) =>
        value.trim().toLowerCase() === needle || text.trim().toLowerCase() === needle,
    );
    if (ciExact) return ciExact;
    const prefixMatches = options.filter(
      ({ value, text }) =>
        text.trim().toLowerCase().startsWith(needle) ||
        value.trim().toLowerCase().startsWith(needle),
    );
    if (prefixMatches.length === 1) return prefixMatches[0];
    const substringMatches = options.filter(
      ({ value, text }) =>
        text.trim().toLowerCase().includes(needle) || value.trim().toLowerCase().includes(needle),
    );
    if (substringMatches.length === 1) return substringMatches[0];
    return undefined;
  };
  const formatAvailableOptions = (): string =>
    options
      .slice(0, 20)
      .map(({ value, text }) => {
        const label = text.trim();
        return label && label !== value ? `${label} (${value})` : value || label;
      })
      .join(", ");

  const requested = new Set(
    normalizedValues.map((requestedValue) => {
      const match = findMatchingOption(requestedValue);
      if (!match) {
        const available = formatAvailableOptions();
        throw new PageControlError(
          "NOT_FOUND",
          available
            ? `A requested option "${requestedValue}" does not exist. Available options: ${available}`
            : "A requested option does not exist",
        );
      }
      return match.value;
    }),
  );
  if (!element.multiple && requested.size > 1) {
    throw new PageControlError(
      "PERMISSION_DENIED",
      "The target select element does not allow multiple selections",
    );
  }
  for (const option of element.options) option.selected = requested.has(option.value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  const selectedOptions = [...element.selectedOptions];
  return {
    selected: selectedOptions.map((option) => option.value),
    selectedLabels: selectedOptions.map((option) => (option.text || option.value).trim()),
    multiple: element.multiple,
  };
}

export function hoverElement(element: Element): void {
  const target = requireHtmlElement(element);
  const bounds = target.getBoundingClientRect();
  dispatchMouseMoveSequence(
    target,
    bounds.left + bounds.width / 2,
    bounds.top + bounds.height / 2,
    [],
  );
}

export function checkElement(element: Element, checked?: boolean): boolean {
  const target = requireHtmlElement(element);
  const labelControl =
    target instanceof HTMLLabelElement
      ? target.control instanceof HTMLInputElement &&
        ["checkbox", "radio"].includes(target.control.type)
        ? target.control
        : (target.querySelector<HTMLInputElement>('input[type="checkbox"], input[type="radio"]') ??
          undefined)
      : undefined;
  const nativeInput =
    target instanceof HTMLInputElement && ["checkbox", "radio"].includes(target.type)
      ? target
      : labelControl;
  const native = nativeInput !== undefined;
  const role = target.getAttribute("role");
  if (!native && !["checkbox", "radio", "switch"].includes(role ?? "")) {
    throw new PageControlError("NOT_FOUND", "The target is not a checkbox or radio input");
  }
  if (
    (native && nativeInput.disabled) ||
    target.getAttribute("aria-disabled") === "true" ||
    nativeInput?.getAttribute("aria-disabled") === "true"
  ) {
    throw new PageControlError("PERMISSION_DENIED", "The target is disabled");
  }
  const current = native ? nativeInput.checked : target.getAttribute("aria-checked") === "true";
  const desired = checked ?? !current;
  if (current === desired) return desired;
  if (labelControl) {
    target.click();
    if (labelControl.checked !== desired) labelControl.click();
  } else if (native) {
    nativeInput.click();
  } else {
    clickElement(target);
  }
  const after = native ? nativeInput.checked : target.getAttribute("aria-checked") === "true";
  if (after !== desired) {
    if (native) {
      nativeInput.checked = desired;
      nativeInput.dispatchEvent(new Event("input", { bubbles: true }));
      nativeInput.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      target.setAttribute("aria-checked", String(desired));
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
  return desired;
}

function dispatchDragEvent(
  element: HTMLElement,
  type: string,
  dataTransfer: DataTransfer,
  init: MouseEventInit,
): DragEvent | MouseEvent {
  const view = element.ownerDocument.defaultView;
  const DragEventConstructor = view?.DragEvent;
  let event: DragEvent | MouseEvent;
  try {
    event =
      DragEventConstructor === undefined
        ? new MouseEvent(type, { ...init, view })
        : new DragEventConstructor(type, { ...init, view, dataTransfer });
  } catch (error) {
    if (!(error instanceof TypeError) || !String(error.message).includes("member view"))
      throw error;
    event =
      DragEventConstructor === undefined
        ? new MouseEvent(type, init)
        : new DragEventConstructor(type, { ...init, dataTransfer });
  }
  if (!("dataTransfer" in event)) {
    Object.defineProperty(event, "dataTransfer", { configurable: true, value: dataTransfer });
  }
  element.dispatchEvent(event);
  return event;
}

export function dragElement(
  source: Element,
  target: Element,
  mode: "html5" | "mouse" = "html5",
): void {
  const sourceElement = requireHtmlElement(source);
  const targetElement = requireHtmlElement(target);
  sourceElement.scrollIntoView?.({ block: "center", inline: "center" });
  const sourceBounds = sourceElement.getBoundingClientRect();
  const targetBounds = targetElement.getBoundingClientRect();
  const start = {
    clientX: sourceBounds.left + sourceBounds.width / 2,
    clientY: sourceBounds.top + sourceBounds.height / 2,
  };
  const end = {
    clientX: targetBounds.left + targetBounds.width / 2,
    clientY: targetBounds.top + targetBounds.height / 2,
  };

  if (mode === "mouse") {
    dispatchMouseEvent(
      sourceElement,
      "pointerdown",
      { ...start, bubbles: true, cancelable: true, button: 0, buttons: 1 },
      true,
    );
    dispatchMouseEvent(sourceElement, "mousedown", {
      ...start,
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 1,
    });
    for (let step = 1; step <= 8; step += 1) {
      const clientX = start.clientX + ((end.clientX - start.clientX) * step) / 8;
      const clientY = start.clientY + ((end.clientY - start.clientY) * step) / 8;
      const over =
        sourceElement.ownerDocument.elementFromPoint?.(clientX, clientY) ?? targetElement;
      const overElement = over instanceof HTMLElement ? over : targetElement;
      dispatchMouseEvent(
        overElement,
        "pointermove",
        { clientX, clientY, bubbles: true, cancelable: true, button: 0, buttons: 1 },
        true,
      );
      dispatchMouseEvent(overElement, "mousemove", {
        clientX,
        clientY,
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: 1,
      });
    }
    dispatchMouseEvent(
      targetElement,
      "pointerup",
      { ...end, bubbles: true, cancelable: true, button: 0, buttons: 0 },
      true,
    );
    dispatchMouseEvent(targetElement, "mouseup", {
      ...end,
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 0,
    });
    return;
  }

  if (typeof DataTransfer === "undefined") {
    throw new PageControlError("PERMISSION_DENIED", "HTML5 drag transfer is unavailable");
  }
  const dataTransfer = new DataTransfer();
  dispatchDragEvent(sourceElement, "dragstart", dataTransfer, {
    ...start,
    bubbles: true,
    cancelable: true,
  });
  dispatchDragEvent(targetElement, "dragenter", dataTransfer, {
    ...end,
    bubbles: true,
    cancelable: true,
  });
  let accepted = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const event = dispatchDragEvent(targetElement, "dragover", dataTransfer, {
      ...end,
      bubbles: true,
      cancelable: true,
    });
    accepted ||= event.defaultPrevented;
  }
  if (!accepted) {
    dispatchDragEvent(targetElement, "dragleave", dataTransfer, {
      ...end,
      bubbles: true,
      cancelable: true,
    });
    dispatchDragEvent(sourceElement, "dragend", dataTransfer, {
      ...start,
      bubbles: true,
      cancelable: true,
    });
    throw new PageControlError(
      "NOT_FOUND",
      'The target did not accept HTML5 drop; retry with mode "mouse"',
    );
  }
  dispatchDragEvent(targetElement, "drop", dataTransfer, {
    ...end,
    bubbles: true,
    cancelable: true,
  });
  dispatchDragEvent(sourceElement, "dragend", dataTransfer, {
    ...end,
    bubbles: true,
    cancelable: true,
  });
}

function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function uploadElementFiles(
  element: Element,
  files: Array<{ name: string; mimeType: string; base64: string }>,
): void {
  if (!(element instanceof HTMLInputElement) || element.type !== "file") {
    throw new PageControlError("NOT_FOUND", "The target is not a file input");
  }
  if (typeof DataTransfer === "undefined") {
    throw new PageControlError(
      "PERMISSION_DENIED",
      "File transfer is unavailable in this document",
    );
  }
  const transfer = new DataTransfer();
  for (const input of files) {
    transfer.items.add(
      new File([decodeBase64(input.base64)], input.name, { type: input.mimeType }),
    );
  }
  element.files = transfer.files;
  element.dispatchEvent(new Event("change", { bubbles: true }));
  element.dispatchEvent(new Event("input", { bubbles: true }));
}
