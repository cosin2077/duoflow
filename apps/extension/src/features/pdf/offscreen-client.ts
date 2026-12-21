import { domainError } from "@duoflow/contracts";

import { awaitSignal } from "../../platform/async/await-signal";
import { readBlobBytes } from "../artifacts/blob-bytes";
import { bytesToBase64 } from "../backup/types";
import { createPdfReader } from "./attachment";
import {
  DEFAULT_PDF_RENDER_MAX_WIDTH,
  type ExtractedPdfDocument,
  type RenderedPdfPageImage,
} from "./extractor";
import type {
  OffscreenPdfExtractRequest,
  OffscreenPdfExtractResponse,
  OffscreenPdfRenderPageResponse,
} from "./offscreen-messages";
import { createCachedPdfLoader, type PdfDocumentLoader } from "./page-adapter";

interface OffscreenPdfDependencies {
  readonly coordinator: { acquire(): Promise<() => Promise<void>> };
  readonly runtime: {
    sendMessage(message: OffscreenPdfExtractRequest): Promise<unknown>;
  };
}

export type PdfPageImageRenderer = (
  file: { blob: Blob; sha256?: string | undefined },
  options: { page: number; maxWidth?: number | undefined },
  signal?: AbortSignal,
) => Promise<RenderedPdfPageImage>;

function isPdfExtractResponse(value: unknown): value is OffscreenPdfExtractResponse {
  return (
    value !== null &&
    typeof value === "object" &&
    "ok" in value &&
    typeof (value as { ok?: unknown }).ok === "boolean" &&
    ((value as { ok: boolean }).ok === false || "document" in value)
  );
}

function isPdfRenderPageResponse(value: unknown): value is OffscreenPdfRenderPageResponse {
  return (
    value !== null &&
    typeof value === "object" &&
    "ok" in value &&
    typeof (value as { ok?: unknown }).ok === "boolean" &&
    ((value as { ok: boolean }).ok === false || "image" in value)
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

export function createOffscreenPdfPageRenderer(
  dependencies: OffscreenPdfDependencies,
): PdfPageImageRenderer {
  const cache = new Map<string, Promise<RenderedPdfPageImage>>();
  return async ({ blob, sha256 }, { page, maxWidth }, signal) => {
    signal?.throwIfAborted();
    const effectiveMaxWidth = maxWidth ?? DEFAULT_PDF_RENDER_MAX_WIDTH;
    const key = sha256 ? `${sha256}:${page}:${effectiveMaxWidth}` : undefined;
    let task = key ? cache.get(key) : undefined;
    if (!task) {
      task = (async () => {
        const base64 = bytesToBase64(new Uint8Array(await readBlobBytes(blob)));
        return sendPdfRenderRequest(dependencies, {
          type: "duoflow.offscreen.pdf.render-page",
          base64,
          page,
          maxWidth: effectiveMaxWidth,
        });
      })().catch((error) => {
        if (key && cache.get(key) === task) cache.delete(key);
        throw error;
      });
      if (key) {
        cache.set(key, task);
        if (cache.size > 8) cache.delete(cache.keys().next().value ?? "");
      }
    }
    return signal ? awaitSignal(task, signal) : task;
  };
}

function normalizeOffscreenError(code: string | undefined, error: string) {
  const normalized =
    code === "PERMISSION_DENIED" || code === "INVALID_MESSAGE" || code === "QUOTA_EXCEEDED"
      ? code
      : "INTERNAL";
  return domainError(normalized, error);
}

async function sendPdfRequest(
  dependencies: OffscreenPdfDependencies,
  message: Extract<
    OffscreenPdfExtractRequest,
    { type: "duoflow.offscreen.pdf.extract" | "duoflow.offscreen.pdf.attachment" }
  >,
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
      throw normalizeOffscreenError(raw.code, raw.error);
    }
    return raw.document;
  } finally {
    await release();
  }
}

async function sendPdfRenderRequest(
  dependencies: OffscreenPdfDependencies,
  message: Extract<OffscreenPdfExtractRequest, { type: "duoflow.offscreen.pdf.render-page" }>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const release = await dependencies.coordinator.acquire();
  try {
    signal?.throwIfAborted();
    const raw = await dependencies.runtime.sendMessage(message);
    if (!isPdfRenderPageResponse(raw)) {
      throw domainError("INTERNAL", "PDF 页面渲染服务未返回有效响应");
    }
    if (!raw.ok) {
      throw normalizeOffscreenError(raw.code, raw.error);
    }
    return raw.image;
  } finally {
    await release();
  }
}
