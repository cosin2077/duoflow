import type { ExtractedPdfDocument } from "./extractor";

export type OffscreenPdfExtractRequest =
  | { readonly type: "duoflow.offscreen.pdf.attachment"; readonly base64: string }
  | {
      readonly type: "duoflow.offscreen.pdf.extract";
      readonly url: string;
      readonly tabTitle?: string;
    };

export type OffscreenPdfExtractResponse =
  | { readonly ok: true; readonly document: ExtractedPdfDocument }
  | { readonly ok: false; readonly code?: string; readonly error: string };

export function isOffscreenPdfMessage(value: unknown): value is OffscreenPdfExtractRequest {
  return (
    value !== null &&
    typeof value === "object" &&
    "type" in value &&
    ((value.type === "duoflow.offscreen.pdf.extract" &&
      "url" in value &&
      typeof value.url === "string") ||
      (value.type === "duoflow.offscreen.pdf.attachment" &&
        "base64" in value &&
        typeof value.base64 === "string"))
  );
}
