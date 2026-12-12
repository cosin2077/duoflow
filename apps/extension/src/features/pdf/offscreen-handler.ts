import { fetchAndExtractPdfDocument } from "./extractor";
import { isOffscreenPdfMessage, type OffscreenPdfExtractResponse } from "./offscreen-messages";

export async function handleOffscreenPdfMessage(
  message: unknown,
): Promise<OffscreenPdfExtractResponse | undefined> {
  if (!isOffscreenPdfMessage(message)) return undefined;
  try {
    const document = await fetchAndExtractPdfDocument(message.url, {
      ...(message.tabTitle === undefined ? {} : { tabTitle: message.tabTitle }),
    });
    return { ok: true, document };
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error && typeof error.code === "string"
        ? error.code
        : undefined;
    const messageText =
      error && typeof error === "object" && "message" in error && typeof error.message === "string"
        ? error.message
        : "PDF 解析失败";
    return {
      ok: false,
      ...(code === undefined ? {} : { code }),
      error: messageText,
    };
  }
}
