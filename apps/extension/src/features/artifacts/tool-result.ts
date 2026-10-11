import { domainError } from "@web-assist/contracts";
import type { ToolExecutionContext, ToolExecutionResult } from "../tools/registry";
import type { ArtifactService } from "./service";

const MAX_ASSET_CHARS = 20 * 1024 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

function imageMimeType(bytes: Uint8Array): string | undefined {
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value))
    return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  const prefix = new TextDecoder().decode(bytes);
  if (/^GIF8[79]a/u.test(prefix)) return "image/gif";
  if (prefix.startsWith("RIFF") && prefix.slice(8, 12) === "WEBP") return "image/webp";
  if (prefix.startsWith("BM")) return "image/bmp";
  if (prefix.slice(4, 8) === "ftyp" && /avif|avis/u.test(prefix.slice(8, 32))) return "image/avif";
  if (/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/iu.test(prefix)) return "image/svg+xml";
  return undefined;
}

function imageSource(value: Record<string, unknown>): string {
  if (String(value.kind || "image").toLowerCase() !== "image")
    throw domainError("INVALID_MESSAGE", "资产只支持图片；其他内容请通过 create_file 交付");
  const dataUrl = typeof value.dataUrl === "string" ? value.dataUrl : "";
  if (dataUrl) {
    if (!/^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/iu.test(dataUrl))
      throw domainError("INVALID_MESSAGE", "资产 dataUrl 必须是图片 Data URL");
    return dataUrl;
  }
  if (typeof value.url !== "string" || !value.url)
    throw domainError("INVALID_MESSAGE", "图片资产缺少 dataUrl 或 HTTP(S) url");
  let url: URL;
  try {
    url = new URL(value.url);
  } catch {
    throw domainError("INVALID_MESSAGE", "图片资产地址不是有效的HTTP(S) URL");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw domainError("INVALID_MESSAGE", "图片资产地址必须是不含登录凭据的 HTTP(S) URL");
  return url.href;
}

async function imageBlob(response: Response, signal?: AbortSignal): Promise<Blob> {
  if (!response.ok) {
    await response.body?.cancel();
    throw domainError("INVALID_MESSAGE", "图片资产读取失败");
  }
  const mimeType =
    (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const declaredImage = /^image\/[a-z0-9.+-]+$/u.test(mimeType);
  if (
    !declaredImage &&
    !["", "application/octet-stream", "binary/octet-stream", "text/plain"].includes(mimeType)
  ) {
    await response.body?.cancel();
    throw domainError("INVALID_MESSAGE", "资产地址未返回图片类型");
  }
  if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) {
    await response.body?.cancel();
    throw domainError("QUOTA_EXCEEDED", "图片资产超过15MiB，请缩小图片后重试");
  }
  const reader = response.body?.getReader();
  if (!reader) throw domainError("INVALID_MESSAGE", "图片资产没有可读取内容");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  const abort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    for (;;) {
      const part = await reader.read();
      signal?.throwIfAborted();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (chunks.length >= 10_000)
        throw domainError("QUOTA_EXCEEDED", "图片响应分片过多，请提供完整图片Data URL");
      if (bytes > MAX_IMAGE_BYTES)
        throw domainError("QUOTA_EXCEEDED", "图片资产超过15MiB，请缩小图片后重试");
      chunks.push(new Uint8Array(part.value));
    }
    if (!bytes) throw domainError("INVALID_MESSAGE", "图片资产为空");
    const prefix = new Uint8Array(Math.min(bytes, 512));
    let offset = 0;
    for (const chunk of chunks) {
      const part = chunk.subarray(0, prefix.length - offset);
      prefix.set(part, offset);
      offset += part.length;
      if (offset === prefix.length) break;
    }
    const resolvedType = declaredImage ? mimeType : imageMimeType(prefix);
    if (!resolvedType) throw domainError("INVALID_MESSAGE", "资产地址没有返回可识别图片");
    return new Blob(chunks, { type: resolvedType });
  } finally {
    signal?.removeEventListener("abort", abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Converts the upstream asset protocol into durable, UI-only extension artifacts. */
export function createToolResultNormalizer(dependencies: {
  artifacts: Pick<ArtifactService, "create">;
  fetch: typeof fetch;
}) {
  return async (
    result: ToolExecutionResult,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> => {
    if (!/"resultType"\s*:\s*"asset"/u.test(result.observation)) return result;
    let value: unknown;
    try {
      value = JSON.parse(result.observation);
    } catch {
      return result;
    }
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      !("resultType" in value) ||
      value.resultType !== "asset"
    )
      return result;
    const asset = value as Record<string, unknown>;
    const failure = (code: string, error: string): ToolExecutionResult => ({
      observation: JSON.stringify({
        ok: false,
        resultType: "asset",
        kind: "image",
        toolReturned: true,
        code,
        error,
        retryRecommended: false,
      }),
      artifactIds: result.artifactIds ?? [],
      modelArtifactIds: [],
    });
    if (asset.ok === false)
      return failure("asset_generation_failed", "工具返回资产生成失败，请检查生成工具的结果");
    if (result.observation.length > MAX_ASSET_CHARS)
      return failure("asset_too_large", "资产超过20MiB序列化上限，请缩小图片后重试");
    try {
      context.signal?.throwIfAborted();
      const source = imageSource(asset);
      if (
        new URL(source).protocol !== "data:" &&
        context.assetConnectOrigins &&
        !context.assetConnectOrigins.includes(new URL(source).origin)
      )
        return failure(
          "asset_origin_not_allowed",
          "图片来源未在函数connectOrigins中声明；请声明来源或返回图片Data URL",
        );
      const blob = await imageBlob(
        await dependencies.fetch(source, {
          credentials: "omit",
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal: context.signal ?? null,
        }),
        context.signal,
      );
      context.signal?.throwIfAborted();
      const extension =
        blob.type === "image/svg+xml"
          ? "svg"
          : blob.type.split("/")[1]?.replace(/[^a-z0-9]/gu, "") || "png";
      const name =
        typeof asset.filename === "string" && asset.filename.trim()
          ? asset.filename
              .split("")
              .map((character) =>
                character.charCodeAt(0) < 32 ||
                character.charCodeAt(0) === 127 ||
                character === "/" ||
                character === "\\"
                  ? "_"
                  : character,
              )
              .join("")
              .trim()
              .slice(0, 255)
          : `generated-image.${extension}`;
      const stored = await dependencies.artifacts.create(
        { kind: "file", mimeType: blob.type, name, blob },
        context.signal,
      );
      return {
        ...result,
        observation: JSON.stringify({
          ok: true,
          resultType: "asset",
          kind: "image",
          filename: stored.name ?? name,
          bytes: stored.size,
          artifactId: stored.id,
          saved: true,
        }),
        artifactIds: [...new Set([...(result.artifactIds ?? []), stored.id])],
        modelArtifactIds: [],
      };
    } catch (error) {
      if (context.signal?.aborted) throw context.signal.reason;
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error.code === "INVALID_MESSAGE" || error.code === "QUOTA_EXCEEDED") &&
        "message" in error &&
        typeof error.message === "string"
      )
        return failure("invalid_asset", error.message);
      return failure(
        "asset_delivery_failed",
        "工具已返回图片资产，但读取或保存未完成；请检查原生成结果，勿自动重放生成操作",
      );
    }
  };
}
