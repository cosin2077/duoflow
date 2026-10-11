import { domainError } from "@web-assist/contracts";
import type { ProcessingContext } from "./model-processing";
import type { PageCommandSender } from "./page-tools";

/** Reads the complete authorized page resource; no first-page-only model input. */
export async function readModelPageResource(
  send: PageCommandSender,
  ref: string,
  context: ProcessingContext,
): Promise<string> {
  if (!context.target) throw domainError("STALE_TARGET", "页面资源引用已失效");
  const parts: string[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let bytes = 0;
  for (let page = 0; page < 2048; page++) {
    context.signal?.throwIfAborted();
    const response = await send(
      context.target,
      {
        type: "getPageText",
        scope: "main",
        segment: "paragraph",
        ...(cursor === undefined
          ? {
              maxChars: 32000,
              ...(ref.startsWith("element_")
                ? { elementRef: ref }
                : ref.startsWith("text_")
                  ? { textRef: ref }
                  : { snapshotRef: ref }),
            }
          : { cursor }),
        ownerConvId: context.ownerConvId ?? "",
        ...(context.pageKey === undefined ? {} : { pageKey: context.pageKey }),
        authorizedResourceRefs: [ref],
      },
      context.signal,
    );
    context.signal?.throwIfAborted();
    if (
      !response ||
      typeof response !== "object" ||
      !("text" in response) ||
      typeof response.text !== "string" ||
      ("ok" in response && response.ok === false)
    )
      throw domainError("STALE_TARGET", "页面资源返回错误或缺少文本");
    bytes += new TextEncoder().encode(response.text).byteLength;
    if (bytes > 30 * 1024 * 1024) throw domainError("QUOTA_EXCEEDED", "模型页面输入超过30MiB");
    parts.push(response.text);
    const next = "nextCursor" in response ? response.nextCursor : undefined;
    if (typeof next !== "string" || !next) {
      if (!("complete" in response) || response.complete !== true)
        throw domainError("INVALID_MESSAGE", "页面资源未读完整");
      return parts.join("");
    }
    if (seen.has(next)) throw domainError("INVALID_MESSAGE", "页面资源分页游标重复");
    seen.add(next);
    cursor = next;
  }
  throw domainError("TOOL_TIMEOUT", "模型页面输入超过分页上限");
}
