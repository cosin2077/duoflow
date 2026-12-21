import { base64ToBytes } from "../backup/types";
import {
  extractPdfDocumentFromBytes,
  fetchAndExtractPdfDocument,
  renderPdfPageFromBytes,
} from "./extractor";
import { isOffscreenPdfMessage, type OffscreenPdfResponse } from "./offscreen-messages";

export async function handleOffscreenPdfMessage(
  message: unknown,
): Promise<OffscreenPdfResponse | undefined> {
  if (!isOffscreenPdfMessage(message)) return undefined;
  try {
    if (message.type === "duoflow.offscreen.pdf.render-page") {
      const image = await renderPdfPageFromBytes(base64ToBytes(message.base64), {
        page: message.page,
        ...(message.maxWidth === undefined ? {} : { maxWidth: message.maxWidth }),
      });
      return { ok: true, image };
    }
    const document =
      message.type === "duoflow.offscreen.pdf.attachment"
        ? await extractPdfDocumentFromBytes(base64ToBytes(message.base64), { layout: true })
        : await fetchAndExtractPdfDocument(message.url, {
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
