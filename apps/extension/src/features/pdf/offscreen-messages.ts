import type { ExtractedPdfDocument } from "./extractor";

export interface OffscreenPdfExtractRequest {
  readonly type: "duoflow.offscreen.pdf.extract";
  readonly url: string;
  readonly tabTitle?: string;
}

export type OffscreenPdfExtractResponse =
  | { readonly ok: true; readonly document: ExtractedPdfDocument }
  | { readonly ok: false; readonly code?: string; readonly error: string };

export function isOffscreenPdfMessage(value: unknown): value is OffscreenPdfExtractRequest {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as { type?: unknown }).type === "duoflow.offscreen.pdf.extract" &&
    typeof (value as { url?: unknown }).url === "string"
  );
}
