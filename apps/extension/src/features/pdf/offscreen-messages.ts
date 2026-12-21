import type { ExtractedPdfDocument, RenderedPdfPageImage } from "./extractor";

export type OffscreenPdfExtractRequest =
  | { readonly type: "duoflow.offscreen.pdf.attachment"; readonly base64: string }
  | {
      readonly type: "duoflow.offscreen.pdf.extract";
      readonly url: string;
      readonly tabTitle?: string;
    }
  | {
      readonly type: "duoflow.offscreen.pdf.render-page";
      readonly base64: string;
      readonly page: number;
      readonly maxWidth?: number;
    };

export type OffscreenPdfExtractResponse =
  | { readonly ok: true; readonly document: ExtractedPdfDocument }
  | { readonly ok: false; readonly code?: string; readonly error: string };

export type OffscreenPdfRenderPageResponse =
  | { readonly ok: true; readonly image: RenderedPdfPageImage }
  | { readonly ok: false; readonly code?: string; readonly error: string };

export type OffscreenPdfResponse = OffscreenPdfExtractResponse | OffscreenPdfRenderPageResponse;

export function isOffscreenPdfMessage(value: unknown): value is OffscreenPdfExtractRequest {
  if (value === null || typeof value !== "object" || !("type" in value)) return false;
  if (value.type === "duoflow.offscreen.pdf.extract") {
    return "url" in value && typeof value.url === "string";
  }
  if (value.type === "duoflow.offscreen.pdf.attachment") {
    return "base64" in value && typeof value.base64 === "string";
  }
  if (value.type === "duoflow.offscreen.pdf.render-page") {
    return (
      "base64" in value &&
      typeof value.base64 === "string" &&
      "page" in value &&
      typeof value.page === "number" &&
      Number.isInteger(value.page) &&
      value.page >= 1 &&
      (!("maxWidth" in value) ||
        value.maxWidth === undefined ||
        (typeof value.maxWidth === "number" && Number.isFinite(value.maxWidth)))
    );
  }
  return false;
}
