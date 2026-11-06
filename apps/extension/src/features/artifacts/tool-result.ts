import {
  domainError,
  getToolImageResult,
  MAX_IMAGE_OBSERVATION_BYTES,
  ScreenshotToolMetadataSchema,
} from "@web-assist/contracts";
import type { ToolExecutionContext, ToolExecutionResult } from "../tools/registry";
import { assetOriginAllowed } from "../tools/registry";
import type { ArtifactService } from "./service";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

function asciiEquals(bytes: Uint8Array, offset: number, value: string): boolean {
  return Array.from(value).every(
    (character, index) => bytes[offset + index] === character.charCodeAt(0),
  );
}

function asciiRange(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function imageMimeType(bytes: Uint8Array): string | undefined {
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value))
    return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (/^GIF8[79]a$/u.test(asciiRange(bytes, 0, 6))) return "image/gif";
  if (asciiEquals(bytes, 0, "RIFF") && asciiEquals(bytes, 8, "WEBP")) return "image/webp";
  if (asciiEquals(bytes, 0, "BM")) return "image/bmp";
  if (asciiEquals(bytes, 4, "ftyp") && /avif|avis/u.test(asciiRange(bytes, 8, 24)))
    return "image/avif";
  const prefix = new TextDecoder().decode(bytes);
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
    const resolvedType = imageMimeType(prefix);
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
  artifacts: Pick<ArtifactService, "create" | "discard">;
  fetch: typeof fetch;
  shouldInterpretScreenshot?: (site: string) => Promise<boolean>;
  interpretScreenshot?: (input: {
    blob: Blob;
    question: string;
    signal: AbortSignal;
    site: string;
    sessionId?: string;
  }) => Promise<string | undefined>;
}) {
  return async (
    result: ToolExecutionResult,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> => {
    if (!/"resultType"\s*:\s*"(?:asset|screenshot)"/u.test(result.observation)) return result;
    let value: unknown;
    try {
      value = JSON.parse(result.observation);
    } catch {
      return result;
    }
    const asset = getToolImageResult(value);
    if (!asset) return result;
    const screenshot = asset.resultType === "screenshot";
    const receipt = value as Record<string, unknown>;
    const observation = (image: Record<string, unknown>) =>
      JSON.stringify(
        asset === value
          ? image
          : {
              ok: receipt.ok !== false && image.ok !== false,
              id: receipt.id,
              revision: receipt.revision,
              result: image,
            },
      );
    const failure = (code: string, error: string): ToolExecutionResult => ({
      observation: observation({
        ok: false,
        resultType: screenshot ? "screenshot" : "asset",
        kind: "image",
        toolReturned: true,
        code,
        error,
        retryRecommended: false,
      }),
      artifactIds: result.artifactIds ?? [],
      modelArtifactIds: [],
    });
    if (asset.ok === false || receipt.ok === false)
      return failure("asset_generation_failed", "工具返回资产生成失败，请检查生成工具的结果");
    if (new TextEncoder().encode(result.observation).byteLength > MAX_IMAGE_OBSERVATION_BYTES)
      return failure("asset_too_large", "资产超过20MiB序列化上限，请缩小图片后重试");
    const storedImages: Awaited<ReturnType<ArtifactService["create"]>>[] = [];
    try {
      context.signal?.throwIfAborted();
      const metadata = screenshot ? ScreenshotToolMetadataSchema.parse(asset) : {};
      const load = async (image: Record<string, unknown>) => {
        const source = imageSource(image);
        const url = new URL(source);
        // 三态：来源列表逐项校验，"all" 是显式全授权；undefined 表示未声明，一律拒绝。
        // 缺省拒绝而不是跳过：未声明来源时后台 Worker 会去 fetch 回执里的任意地址。
        const origins = result.assetConnectOrigins ?? context.assetConnectOrigins;
        if (url.protocol !== "data:" && !assetOriginAllowed(origins, url.origin))
          throw domainError(
            "PERMISSION_DENIED",
            "图片来源未在connectOrigins中声明；请为该工具声明 connectOrigins，或改用 data: URL 返回图片",
          );
        return imageBlob(
          await dependencies.fetch(source, {
            credentials: "omit",
            redirect: "error",
            referrerPolicy: "no-referrer",
            signal: context.signal ?? null,
          }),
          context.signal,
        );
      };
      const blob = await load(asset);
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
          : `${screenshot ? "screenshot" : "generated-image"}.${extension}`;
      const stored = await dependencies.artifacts.create(
        { kind: screenshot ? "screenshot" : "file", mimeType: blob.type, name, blob },
        context.signal,
      );
      storedImages.push(stored);
      let display = stored;
      if (
        screenshot &&
        typeof asset.hdUrl === "string" &&
        asset.hdUrl &&
        asset.hdUrl !== asset.dataUrl &&
        asset.hdUrl !== asset.url
      ) {
        const hd = await load(
          /^data:/iu.test(asset.hdUrl) ? { dataUrl: asset.hdUrl } : { url: asset.hdUrl },
        );
        display = await dependencies.artifacts.create(
          { kind: "screenshot", mimeType: hd.type, name: `hd-${name}`, blob: hd },
          context.signal,
        );
        storedImages.push(display);
      }
      let interpretation = "visionSummary" in metadata ? metadata.visionSummary : undefined;
      let visionError = "visionError" in metadata ? metadata.visionError : undefined;
      let shouldInterpret = false;
      if (screenshot && !interpretation && dependencies.shouldInterpretScreenshot) {
        try {
          shouldInterpret = await dependencies.shouldInterpretScreenshot(context.site);
        } catch (error) {
          context.signal?.throwIfAborted();
          const detail = error instanceof Error ? error.message : String(error);
          visionError = `辅助视觉解读失败；截图已保留供用户查看（${detail.slice(0, 500)}）`;
        }
      }
      if (screenshot && !interpretation && shouldInterpret) {
        try {
          interpretation = await dependencies.interpretScreenshot?.({
            blob,
            question:
              "question" in metadata
                ? (metadata.question ?? "请描述截图的可见内容和关键文字")
                : "请描述截图的可见内容和关键文字",
            signal: context.signal ?? new AbortController().signal,
            site: context.site,
            ...(context.sessionId === undefined ? {} : { sessionId: context.sessionId }),
          });
          if (!interpretation) visionError = "当前模型不支持图片，且未配置可用视觉模型";
        } catch (error) {
          context.signal?.throwIfAborted();
          const detail = error instanceof Error ? error.message : String(error);
          visionError = `辅助视觉解读失败；截图已保留供用户查看（${detail.slice(0, 500)}）`;
        }
      }
      if (screenshot && display.id !== stored.id && interpretation) {
        await dependencies.artifacts.discard(stored.id).catch(() => false);
      }
      context.signal?.throwIfAborted();
      return {
        ...result,
        observation: observation({
          ok: true,
          resultType: screenshot ? "screenshot" : "asset",
          ...metadata,
          ...(interpretation ? { visionSummary: interpretation.slice(0, 20000) } : {}),
          ...(visionError ? { visionError } : {}),
          kind: "image",
          filename: display.name ?? name,
          bytes: display.size,
          artifactId: display.id,
          saved: true,
        }),
        artifactIds: [...new Set([...(result.artifactIds ?? []), display.id])],
        modelArtifactIds: screenshot && !interpretation ? [stored.id] : [],
      };
    } catch (error) {
      await Promise.all(
        storedImages.map((image) => dependencies.artifacts.discard(image.id).catch(() => false)),
      );
      if (context.signal?.aborted) throw context.signal.reason;
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "PERMISSION_DENIED"
      )
        return failure(
          "asset_origin_not_allowed",
          "图片来源未在connectOrigins中声明；请为该工具声明 connectOrigins，或改用 data: URL 返回图片",
        );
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
