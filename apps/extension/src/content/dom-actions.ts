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
