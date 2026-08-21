import { PageControlError } from "../features/page-control/types";
import { isSensitiveField } from "./redaction";

export function clickElement(element: Element): void {
  if (!(element instanceof HTMLElement)) {
    throw new PageControlError("NOT_FOUND", "The target cannot be clicked");
  }
  if (
    ("disabled" in element && Boolean((element as HTMLButtonElement).disabled)) ||
    element.getAttribute("aria-disabled") === "true"
  ) {
    throw new PageControlError("PERMISSION_DENIED", "The target is disabled");
  }
  element.click();
}

export function inputElement(element: Element, value: string): void {
  if (isSensitiveField(element)) {
    throw new PageControlError("PERMISSION_DENIED", "Sensitive fields require direct user input");
  }
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    element.value = value;
  } else if (element instanceof HTMLSelectElement) {
    element.value = value;
  } else if (element instanceof HTMLElement && element.isContentEditable) {
    element.textContent = value;
  } else {
    throw new PageControlError("NOT_FOUND", "The target does not accept text input");
  }
  element.dispatchEvent(
    new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }),
  );
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function requireHtmlElement(element: Element): HTMLElement {
  if (!(element instanceof HTMLElement)) {
    throw new PageControlError("NOT_FOUND", "The target is not an HTML element");
  }
  return element;
}

export function pressElementKey(element: Element, key: string): void {
  const target = requireHtmlElement(element);
  target.focus();
  const init = { key, bubbles: true, cancelable: true };
  target.dispatchEvent(new KeyboardEvent("keydown", init));
  target.dispatchEvent(new KeyboardEvent("keypress", init));
  target.dispatchEvent(new KeyboardEvent("keyup", init));
}

export function selectElementOptions(element: Element, values: string[]): void {
  if (!(element instanceof HTMLSelectElement)) {
    throw new PageControlError("NOT_FOUND", "The target is not a select element");
  }
  const requested = new Set(values);
  const available = new Set([...element.options].map(({ value }) => value));
  if (values.some((value) => !available.has(value))) {
    throw new PageControlError("NOT_FOUND", "A requested option does not exist");
  }
  for (const option of element.options) option.selected = requested.has(option.value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

export function hoverElement(element: Element): void {
  const target = requireHtmlElement(element);
  target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  target.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
  target.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
}

export function checkElement(element: Element, checked: boolean): void {
  if (!(element instanceof HTMLInputElement) || !["checkbox", "radio"].includes(element.type)) {
    throw new PageControlError("NOT_FOUND", "The target is not a checkbox or radio input");
  }
  if (element.disabled) throw new PageControlError("PERMISSION_DENIED", "The target is disabled");
  element.checked = checked;
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

export function dragElement(source: Element, target: Element): void {
  const sourceElement = requireHtmlElement(source);
  const targetElement = requireHtmlElement(target);
  sourceElement.dispatchEvent(new MouseEvent("dragstart", { bubbles: true }));
  targetElement.dispatchEvent(new MouseEvent("dragenter", { bubbles: true }));
  targetElement.dispatchEvent(new MouseEvent("dragover", { bubbles: true, cancelable: true }));
  targetElement.dispatchEvent(new MouseEvent("drop", { bubbles: true, cancelable: true }));
  sourceElement.dispatchEvent(new MouseEvent("dragend", { bubbles: true }));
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
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}
