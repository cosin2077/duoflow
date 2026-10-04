import { domainError } from "@web-assist/contracts";

export async function waitForDocumentReady(document: Document, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (document.readyState !== "loading") return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      document.removeEventListener("DOMContentLoaded", ready);
      signal.removeEventListener("abort", aborted);
    };
    const ready = () => {
      cleanup();
      resolve();
    };
    const aborted = () => {
      cleanup();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(domainError("TOOL_TIMEOUT", "页面仍在解析，请等待后重新获取快照"));
    }, 10000);
    document.addEventListener("DOMContentLoaded", ready, { once: true });
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted();
    else if (document.readyState !== "loading") ready();
  });
}
