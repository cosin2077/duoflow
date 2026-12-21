import { domainError } from "@duoflow/contracts";

import { readBlobBytes } from "../artifacts/blob-bytes";
import { bytesToBase64 } from "../backup/types";
import { createPdfReader } from "./attachment";
import type { ExtractedPdfDocument } from "./extractor";
import type { OffscreenPdfExtractRequest, OffscreenPdfExtractResponse } from "./offscreen-messages";
import { createCachedPdfLoader, type PdfDocumentLoader } from "./page-adapter";

interface OffscreenPdfDependencies {
  readonly coordinator: { acquire(): Promise<() => Promise<void>> };
  readonly runtime: {
    sendMessage(message: OffscreenPdfExtractRequest): Promise<unknown>;
  };
}

function isPdfExtractResponse(value: unknown): value is OffscreenPdfExtractResponse {
  return (
    value !== null &&
    typeof value === "object" &&
    "ok" in value &&
    typeof (value as { ok?: unknown }).ok === "boolean"
  );
}

export function createOffscreenPdfLoader(
  dependencies: OffscreenPdfDependencies,
): PdfDocumentLoader {
  return createCachedPdfLoader(async (url, options): Promise<ExtractedPdfDocument> => {
    return sendPdfRequest(
      dependencies,
      {
        type: "duoflow.offscreen.pdf.extract",
        url,
        ...(options?.tabTitle === undefined ? {} : { tabTitle: options.tabTitle }),
      },
      options?.signal,
    );
  });
}

export function createOffscreenAttachmentReader(dependencies: OffscreenPdfDependencies) {
  return createPdfReader(async (blob) =>
    sendPdfRequest(dependencies, {
      type: "duoflow.offscreen.pdf.attachment",
      base64: bytesToBase64(new Uint8Array(await readBlobBytes(blob))),
    }),
  );
}

async function sendPdfRequest(
  dependencies: OffscreenPdfDependencies,
  message: OffscreenPdfExtractRequest,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const release = await dependencies.coordinator.acquire();
  try {
    signal?.throwIfAborted();
    const raw = await dependencies.runtime.sendMessage(message);
    if (!isPdfExtractResponse(raw)) {
      throw domainError("INTERNAL", "PDF 解析服务未返回有效响应");
    }
    if (!raw.ok) {
      const code =
        raw.code === "PERMISSION_DENIED" ||
        raw.code === "INVALID_MESSAGE" ||
        raw.code === "QUOTA_EXCEEDED"
          ? raw.code
          : "INTERNAL";
      throw domainError(code, raw.error);
    }
    return raw.document;
  } finally {
    await release();
  }
}
