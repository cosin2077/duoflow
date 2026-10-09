export function resolveUserPasswordTarget(document: Document, selector: string): HTMLInputElement {
  let matches: NodeListOf<Element>;
  try {
    matches = document.querySelectorAll(selector);
  } catch {
    throw new Error("密码选择器无效");
  }
  const input = matches.length === 1 ? matches[0] : undefined;
  const win = document.defaultView;
  if (
    !win ||
    !(input instanceof win.HTMLInputElement) ||
    input.type !== "password" ||
    input.disabled ||
    input.readOnly ||
    !input.isConnected ||
    input.closest("[data-web-assist-owned],[data-web-assist-root]") ||
    input.getRootNode() !== document ||
    !input.getClientRects().length ||
    win.getComputedStyle(input).visibility === "hidden"
  )
    throw new Error("密码目标需唯一匹配当前网页可见、可填写的密码输入框");
  return input;
}
