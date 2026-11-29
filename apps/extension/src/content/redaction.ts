const SENSITIVE_FIELD =
  /(?:pass(?:word|code)?|secret|token|api[-_ ]?key|authorization|cookie|session[-_ ]?(?:id|key))/i;

function isEditableControl(element: Element): boolean {
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  ) {
    return true;
  }
  return (
    element instanceof HTMLElement &&
    (element.isContentEditable ||
      (element.hasAttribute("contenteditable") &&
        element.getAttribute("contenteditable")?.toLowerCase() !== "false"))
  );
}

export function isSensitiveField(element: Element): boolean {
  if (element.hasAttribute("data-wa-protected-filled")) return true;
  if (element instanceof HTMLInputElement && element.type.toLowerCase() === "password") return true;
  if (!isEditableControl(element)) return false;
  return SENSITIVE_FIELD.test(
    [
      element.id,
      element.getAttribute("name"),
      element.getAttribute("aria-label"),
      element.getAttribute("autocomplete"),
      element.getAttribute("placeholder"),
    ]
      .filter(Boolean)
      .join(" "),
  );
}

export function fieldValue(element: Element): string | undefined {
  if (
    !(element instanceof HTMLInputElement) &&
    !(element instanceof HTMLTextAreaElement) &&
    !(element instanceof HTMLSelectElement)
  ) {
    return undefined;
  }
  return isSensitiveField(element) ? "[redacted]" : element.value;
}
