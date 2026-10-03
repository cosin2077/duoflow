import type { MonitorObservation } from "@web-assist/contracts";
import { isSensitiveField } from "./redaction";

export function observeMonitor(document: Document, selector: string): MonitorObservation {
  const url = document.location.href;
  const result: MonitorObservation = {
    at: Date.now(),
    url,
    valid: true,
    exists: false,
    visible: false,
    clickable: false,
  };
  try {
    const elements = [...document.querySelectorAll(selector)].filter(
      (element) =>
        !element.closest("[data-web-assist-root],#webassist-root,[data-web-assist-host],.wa-root"),
    );
    result.exists = elements.length > 0;
    if (elements.length !== 1)
      return {
        ...result,
        valid: elements.length === 0,
        ...(elements.length > 1 ? { error: "目标选择器匹配多个元素" } : {}),
      };
    const element = elements[0];
    if (!element) return result;
    if (isSensitiveField(element))
      return { ...result, valid: false, error: "禁止监控敏感输入内容" };
    const view = document.defaultView;
    let visible = element.getClientRects().length > 0;
    for (let parent: Element | null = element; parent; parent = parent.parentElement) {
      const style = view?.getComputedStyle(parent);
      if (
        parent.hasAttribute("hidden") ||
        style?.display === "none" ||
        style?.visibility === "hidden" ||
        style?.visibility === "collapse" ||
        style?.opacity === "0"
      )
        visible = false;
    }
    const copy = element.cloneNode(true) as Element;
    for (const owned of copy.querySelectorAll(
      '#webassist-root,#webassist-toasts,.wa-root,[data-wa-owned="web-assist"],[data-wa-annotation-ui="true"]',
    ))
      owned.remove();
    const text = (
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLSelectElement
        ? element.value
        : (copy.textContent ?? "")
    ).trim();
    const control = element.closest('a[href],button,input,select,textarea,[role="button"]');
    return {
      ...result,
      valid: text.length <= 4096,
      visible,
      clickable:
        visible &&
        Boolean(control) &&
        !control?.matches(':disabled,[aria-disabled="true"]') &&
        !element.closest("[inert]") &&
        view?.getComputedStyle(element).pointerEvents !== "none",
      ...(text.length <= 4096 ? { text } : { error: "目标文本超过4096字符" }),
    };
  } catch {
    return { ...result, valid: false, error: "选择器无效或目标不可读" };
  }
}
