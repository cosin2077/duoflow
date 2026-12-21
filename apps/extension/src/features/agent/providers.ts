import {
  AnthropicProvider,
  GeminiProvider,
  isNormalModelCompletion,
  type ModelMessage,
  type ModelProvider,
  OpenAiCompatibleProvider,
  OpenAiResponsesProvider,
  stringifyUntrustedEnvelope,
} from "@duoflow/agent-core";
import {
  type CanonicalMessage,
  domainError,
  type ProviderProfile,
  ProviderProfileSchema,
  type ProviderSettings,
  ProviderSettingsSchema,
} from "@duoflow/contracts";

import { isPdfAttachment, type PdfReader, pdfSummary, pdfText } from "../pdf/attachment";
export function requireActiveProviderProfile(input: ProviderSettings): ProviderProfile {
  const settings = ProviderSettingsSchema.parse(input);
  if (!settings.activeProfileId) {
    throw domainError("INVALID_CONFIGURATION", "No active provider is configured");
  }
  const profile = settings.profiles.find(({ id }) => id === settings.activeProfileId);
  if (!profile) throw domainError("INVALID_CONFIGURATION", "The active provider does not exist");
  return profile;
}

export function createModelProvider(input: ProviderProfile): ModelProvider {
  const profile = ProviderProfileSchema.parse(input);
  switch (profile.kind) {
    case "openai-compatible":
      return new OpenAiCompatibleProvider(profile);
    case "openai-responses":
      return new OpenAiResponsesProvider(profile);
    case "anthropic":
      return new AnthropicProvider(profile);
    case "gemini":
      return new GeminiProvider(profile);
  }
}

function encodeBase64(buffer: ArrayBuffer, signal?: AbortSignal): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    signal?.throwIfAborted();
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768));
  }
  return btoa(binary);
}

function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return operation;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () =>
      reject(signal.reason ?? new DOMException("Operation aborted", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

function blobBytes(blob: Blob, signal?: AbortSignal): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return abortable(blob.arrayBuffer(), signal);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abort, { once: true });
    const cleanup = () => signal?.removeEventListener("abort", abort);
    reader.onerror = () => {
      cleanup();
      reject(reader.error ?? new Error("Vision image cannot be read"));
    };
    reader.onabort = () => {
      cleanup();
      reject(signal?.reason ?? new DOMException("Blob read aborted", "AbortError"));
    };
    reader.onload = () => {
      cleanup();
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error("Vision image did not produce binary data"));
    };
    reader.readAsArrayBuffer(blob);
  });
}

export function createVisionInterpreter({
  loadProfile,
  createProvider,
}: {
  loadProfile(site?: string): Promise<ProviderProfile>;
  createProvider(profile: ProviderProfile): ModelProvider;
}) {
  return async ({
    blob,
    question,
    signal,
    site,
    sessionId,
    profile: providedProfile,
  }: VisionInterpretationInput): Promise<string | undefined> => {
    const profile = providedProfile ?? (await loadProfile(site));
    const visionModel = profile.visionModel.trim();
    if (!visionModel) return undefined;
    if (!blob.type.startsWith("image/")) {
      throw domainError("INVALID_MESSAGE", "Vision input must be an image");
    }
    const provider = createProvider(
      ProviderProfileSchema.parse({ ...profile, model: visionModel }),
    );
    let text = "";
    let finished = false;
    for await (const event of provider.stream(
      {
        ...(sessionId ? { sessionId } : {}),
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: question },
              {
                type: "image",
                mediaType: blob.type,
                data: encodeBase64(await blobBytes(blob, signal), signal),
              },
            ],
          },
        ],
        tools: [],
      },
      signal,
    )) {
      if (event.type === "text") text += event.delta;
      if (event.type === "finish") finished = isNormalModelCompletion(event.reason);
    }
    const result = text.trim();
    if (!finished || !result) {
      throw domainError("PROVIDER_ERROR", "Vision model returned no complete description", true);
    }
    return result;
  };
}

export interface VisionInterpretationInput {
  blob: Blob;
  question: string;
  signal: AbortSignal;
  site?: string;
  sessionId?: string;
  profile?: ProviderProfile;
}

function toModelMessage(message: CanonicalMessage): ModelMessage {
  return {
    sourceMessageId: message.id,
    role: message.role,
    content: message.content,
    ...(message.reasoning === undefined ? {} : { reasoning: message.reasoning }),
    ...(message.toolCalls === undefined ? {} : { toolCalls: message.toolCalls }),
    ...(message.toolResult === undefined ? {} : { toolResult: message.toolResult }),
  };
}

const MAX_TEXT_ATTACHMENT_CHARACTERS = 200_000;
export const MAX_MODEL_IMAGE_ATTACHMENTS = 12;
export const MODEL_IMAGE_EPOCH_STRIDE = 6;
const MAX_MODEL_IMAGE_BYTES = 12 * 1024 * 1024;

/**
 * Epoch-based image retention for KV Prompt Cache stability:
 * - While count <= highWater (12), retain every image append-only (0 prefix mutations).
 * - Once count > highWater, advance the cutoff in fixed `stride` (6) chunks rather than
 *   sliding by 1 every turn: e.g., counts 13..18 all share cutoff=6 (retaining indices 6..N-1),
 *   counts 19..24 all share cutoff=12, etc. This keeps the serialized message prefix byte-identical
 *   for 6 consecutive screenshot turns instead of busting the KV cache on every single turn.
 * - Finally enforce `maxBytes` newest-first within the active epoch window.
 */
export function selectEpochRetainedImageIndices(
  sizes: readonly number[],
  options?: { highWater?: number; stride?: number; maxBytes?: number },
): Set<number> {
  const highWater = options?.highWater ?? MAX_MODEL_IMAGE_ATTACHMENTS;
  const stride = Math.max(1, Math.min(highWater, options?.stride ?? MODEL_IMAGE_EPOCH_STRIDE));
  const maxBytes = options?.maxBytes ?? MAX_MODEL_IMAGE_BYTES;
  const count = sizes.length;
  const epochStart =
    count <= highWater ? 0 : Math.floor((count - 1 - (highWater - stride)) / stride) * stride;
  const retained = new Set<number>();
  let remainingBytes = maxBytes;
  for (let idx = count - 1; idx >= epochStart; idx -= 1) {
    const size = sizes[idx] ?? 0;
    if (size > remainingBytes) continue;
    retained.add(idx);
    remainingBytes -= size;
  }
  return retained;
}
const TEXT_ATTACHMENT_NAME =
  /\.(?:txt|md|markdown|json|csv|tsv|js|mjs|cjs|ts|tsx|jsx|css|scss|less|py|sh|bash|zsh|ya?ml|xml|toml|ini|log|sql|go|rs|java|c|cpp|h|vue|svelte|html?)$/iu;

interface ModelArtifact {
  sha256?: string | undefined;
  kind?: string;
  mimeType: string;
  blob: Blob;
  name?: string | undefined;
  size?: number | undefined;
}

function isTextArtifact(artifact: ModelArtifact): boolean {
  return (
    artifact.mimeType.startsWith("text/") ||
    /^(?:application\/(?:json|ld\+json|xml|javascript|x-javascript|yaml|x-yaml|toml|sql))$/iu.test(
      artifact.mimeType,
    ) ||
    (artifact.name !== undefined && TEXT_ATTACHMENT_NAME.test(artifact.name))
  );
}

function artifactLabel(id: string, artifact: ModelArtifact): string {
  return `${artifact.name ?? "未命名文件"}（${artifact.size ?? artifact.blob.size} B，${artifact.mimeType}，Artifact ${id}）`;
}

function textPrefixWithoutSplitSurrogate(text: string, maxCharacters: number): string {
  let end = Math.min(text.length, maxCharacters);
  const previous = text.charCodeAt(end - 1);
  const next = text.charCodeAt(end);
  if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
    end -= 1;
  }
  return text.slice(0, end);
}

export async function attachmentNote(
  id: string,
  artifact: ModelArtifact,
  maxCharacters: number,
  signal?: AbortSignal,
  readPdf?: PdfReader,
): Promise<{ note?: string; used: number }> {
  if (artifact.mimeType.startsWith("image/")) return { used: 0 };
  const label = artifactLabel(id, artifact);
  const tool = `attachment:${artifact.name ?? id}`;
  if (readPdf && isPdfAttachment(artifact)) {
    const result = await readPdf(artifact, signal);
    const text = result.document && result.status.readable ? pdfText(result.document) : "";
    const content = textPrefixWithoutSplitSurrogate(
      text,
      Math.max(0, Math.min(maxCharacters, 24000)),
    );
    const info = text
      ? `需要按页续读、搜索或查看图表/排版/扫描页（mode="image"）时用 search_tools 查找 read_pdf_attachment，再以 fileRef=${id} 调用。`
      : result.status.state === "empty" && result.status.total > 0
        ? `未提取到文字层（可能是扫描件或纯图 PDF）。可用 search_tools 查找 read_pdf_attachment，以 fileRef=${id}、page=1、mode="image" 按页渲染为图片查看；无法查看时不要猜测内容。`
        : "正文不可用，不要猜测内容或改读同名网页文件。";
    const truncated = content.length < text.length ? "（正文已截断）" : "";
    return {
      note: stringifyUntrustedEnvelope(
        "local-file",
        `PDF 附件 ${label}：${pdfSummary(result)}${truncated}。${info}\n${content}`,
        { tool },
      ),
      used: content.length,
    };
  }
  if (!isTextArtifact(artifact)) {
    const note = stringifyUntrustedEnvelope(
      "local-file",
      `附件文件 ${label}：二进制文件，仅提供元数据`,
      { tool },
    );
    return { note, used: 0 };
  }
  if (maxCharacters <= 0) {
    const note = stringifyUntrustedEnvelope(
      "local-file",
      `附件文件 ${label}：本轮文本附件预算已用完，正文未发送`,
      { tool },
    );
    return { note, used: 0 };
  }
  try {
    const readable = artifact.blob.slice(0, Math.min(artifact.blob.size, maxCharacters * 4));
    const decoded = new TextDecoder().decode(await blobBytes(readable, signal));
    const content = textPrefixWithoutSplitSurrogate(decoded, maxCharacters);
    const truncated = readable.size < artifact.blob.size || decoded.length > maxCharacters;
    const note = stringifyUntrustedEnvelope(
      "local-file",
      content
        ? `附件文件 ${label}，内容如下${truncated ? "（正文已截断，未提供完整原文）" : ""}：\n${content}`
        : `附件文件 ${label}：空文本文件${truncated ? "（正文已截断，未提供完整原文）" : ""}`,
      { tool },
    );
    return { note, used: content.length };
  } catch {
    signal?.throwIfAborted();
    const note = stringifyUntrustedEnvelope(
      "local-file",
      `附件文件 ${label}：文本读取失败，仅提供元数据`,
      { tool },
    );
    return { note, used: 0 };
  }
}

export function createModelMessagePreparer({
  getArtifact,
  readPdf,
}: {
  readPdf?: PdfReader;
  getArtifact(id: CanonicalMessage["modelArtifactIds"][number]): Promise<ModelArtifact | undefined>;
}) {
  return async (
    messages: CanonicalMessage[],
    context?: {
      signal: AbortSignal;
      profile?: ProviderProfile;
      currentMessageId?: CanonicalMessage["id"];
    },
  ): Promise<ModelMessage[]> => {
    const prepared: ModelMessage[] = [];
    const signal = context?.signal;
    let remainingTextCharacters = Math.min(
      MAX_TEXT_ATTACHMENT_CHARACTERS,
      context?.profile === undefined
        ? MAX_TEXT_ATTACHMENT_CHARACTERS
        : context.profile.contextWindow,
    );
    const currentMessageIndex =
      context?.currentMessageId === undefined
        ? -1
        : messages.findIndex((message) => message.id === context.currentMessageId);
    const currentUserIndex =
      currentMessageIndex < 0
        ? messages.findLastIndex((message) => message.role === "user")
        : currentMessageIndex;

    // Pass 1: Load artifacts and allocate image budget via epoch pruning so that:
    // - Within budget (<= 12 images and <= 12 MiB in the active turn), every image is
    //   retained append-only with zero retroactive mutations (100% KV Prompt Cache prefix).
    // - Once count exceeds 12, oldest images are pruned in fixed 6-image epochs instead of
    //   1-by-1 sliding eviction, preserving KV Prompt Cache across 6 consecutive screenshot turns.
    const loadedPerMessage: Array<
      Array<{
        id: CanonicalMessage["modelArtifactIds"][number];
        artifact: ModelArtifact;
      }>
    > = [];
    const eligibleImages: Array<{
      messageIndex: number;
      entryIndex: number;
      size: number;
    }> = [];

    for (const [messageIndex, message] of messages.entries()) {
      signal?.throwIfAborted();
      const artifacts: Array<{
        id: CanonicalMessage["modelArtifactIds"][number];
        artifact: ModelArtifact;
      }> = [];
      for (const id of message.modelArtifactIds) {
        const artifact = await abortable(getArtifact(id), signal);
        signal?.throwIfAborted();
        if (artifact !== undefined) artifacts.push({ id, artifact });
      }
      loadedPerMessage.push(artifacts);
      for (const [entryIndex, { artifact }] of artifacts.entries()) {
        if (!artifact.mimeType.startsWith("image/")) continue;
        if (
          message.role === "tool" &&
          artifact.kind === "screenshot" &&
          messageIndex < currentUserIndex
        ) {
          continue;
        }
        eligibleImages.push({
          messageIndex,
          entryIndex,
          size: artifact.size ?? artifact.blob.size,
        });
      }
    }

    const retainedEligibleIndices = selectEpochRetainedImageIndices(
      eligibleImages.map((item) => item.size),
    );
    const retainedImageKeys = new Set<string>();
    for (const idx of retainedEligibleIndices) {
      const candidate = eligibleImages[idx];
      if (!candidate) continue;
      retainedImageKeys.add(`${candidate.messageIndex}:${candidate.entryIndex}`);
    }

    // Pass 2: Materialize model messages in chronological order.
    // OpenAI/Anthropic require all `role: "tool"` results for a parallel `tool_calls`
    // batch to remain strictly contiguous after the assistant message. Buffer synthetic
    // user image messages generated from tool artifacts and flush them only once the
    // contiguous `role: "tool"` run ends.
    const deferredToolImages: ModelMessage[] = [];
    const flushDeferredToolImages = () => {
      if (deferredToolImages.length === 0) return;
      prepared.push(...deferredToolImages);
      deferredToolImages.length = 0;
    };

    for (const [messageIndex, message] of messages.entries()) {
      signal?.throwIfAborted();
      if (message.role !== "tool") {
        flushDeferredToolImages();
      }
      const modelMessage = toModelMessage(message);
      const artifacts = loadedPerMessage[messageIndex] ?? [];
      const images: typeof artifacts = [];
      const notes: string[] = [];
      let skippedImages = 0;
      let historicalScreenshots = 0;
      for (const [entryIndex, entry] of artifacts.entries()) {
        const { artifact, id } = entry;
        if (artifact.mimeType.startsWith("image/")) {
          if (
            message.role === "tool" &&
            artifact.kind === "screenshot" &&
            messageIndex < currentUserIndex
          ) {
            historicalScreenshots += 1;
            continue;
          }
          if (retainedImageKeys.has(`${messageIndex}:${entryIndex}`)) {
            images.push(entry);
          } else {
            skippedImages += 1;
          }
          continue;
        }
        const result = await attachmentNote(
          id,
          artifact,
          remainingTextCharacters,
          signal,
          message.role === "user" ? readPdf : undefined,
        );
        remainingTextCharacters -= result.used;
        if (result.note !== undefined) notes.push(result.note);
      }
      if (skippedImages > 0) {
        notes.push(`已省略 ${skippedImages} 个超出模型附件预算的图片。`);
      }
      if (historicalScreenshots > 0)
        notes.push("历史截图图片已省略；页面可能已变化，需要时重新截图。");
      const joinedNotes = notes.join("\n\n");
      const text = notes.length === 0 ? message.content : `${message.content}\n\n${joinedNotes}`;
      const withNotes: ModelMessage =
        notes.length === 0
          ? modelMessage
          : {
              ...modelMessage,
              content: text,
              ...(modelMessage.toolResult === undefined
                ? {}
                : {
                    toolResult: {
                      ...modelMessage.toolResult,
                      result: `${modelMessage.toolResult.result}\n\n${joinedNotes}`,
                    },
                  }),
            };
      if (images.length === 0) {
        prepared.push(withNotes);
        continue;
      }
      const imageParts = [];
      for (const { artifact } of images) {
        const data = encodeBase64(await blobBytes(artifact.blob, signal), signal);
        imageParts.push({ type: "image" as const, mediaType: artifact.mimeType, data });
      }
      if (message.role === "user") {
        prepared.push({
          ...withNotes,
          content: [{ type: "text", text }, ...imageParts],
        });
      } else if (message.role === "tool") {
        prepared.push(withNotes);
        deferredToolImages.push({
          role: "user",
          content: [{ type: "text", text: "查看上一条消息关联的页面截图。" }, ...imageParts],
          sourceMessageId: message.id,
        });
      } else {
        prepared.push(withNotes, {
          role: "user",
          content: [{ type: "text", text: "查看上一条消息关联的页面截图。" }, ...imageParts],
          sourceMessageId: message.id,
        });
      }
    }
    flushDeferredToolImages();
    return prepared;
  };
}
