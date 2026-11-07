import type { DocumentBinding } from "../supervisor/document-registry";
import { normalizePageKey } from "./text-quote";

export interface AnnotationChangeMessage {
  type: "web-assist.annotations.changed";
  documentId: string;
  pageKey: string;
}

/** Notify only registered top-level documents showing the changed page. */
export async function notifyAnnotationChange(
  pageUrl: string,
  bindings: readonly DocumentBinding[],
  send: (binding: DocumentBinding, message: AnnotationChangeMessage) => Promise<unknown>,
  excludeDocumentId?: string,
): Promise<void> {
  const pageKey = normalizePageKey(pageUrl);
  const matching = bindings.filter(
    (binding) =>
      binding.frameId === 0 &&
      binding.documentId !== excludeDocumentId &&
      normalizePageKey(binding.url) === pageKey,
  );
  const results = await Promise.allSettled(
    matching.map(async (binding) =>
      send(binding, {
        type: "web-assist.annotations.changed",
        documentId: binding.documentId,
        pageKey,
      }),
    ),
  );
  // A closed or navigating tab must not turn an already committed mutation into a failed save.
  if (results.some((result) => result.status === "rejected")) {
    console.warn("[web-assist] 标注已保存，但部分页面未能同步显示");
  }
}

export function createAnnotationChangeHandler(
  documentId: string,
  currentPageUrl: () => string,
  reconcile: (pageUrl: string) => Promise<unknown>,
): (message: unknown) => undefined {
  return (message) => {
    if (
      !message ||
      typeof message !== "object" ||
      !("type" in message) ||
      message.type !== "web-assist.annotations.changed" ||
      !("documentId" in message) ||
      message.documentId !== documentId ||
      !("pageKey" in message) ||
      typeof message.pageKey !== "string"
    )
      return;
    const pageUrl = currentPageUrl();
    if (message.pageKey !== normalizePageKey(pageUrl)) return;
    void reconcile(pageUrl).catch(() => {
      console.warn("[web-assist] 标注已保存，但当前页面同步失败，请刷新页面");
    });
    return undefined;
  };
}
