import {
  AnthropicProvider,
  GeminiProvider,
  isNormalModelCompletion,
  type ModelMessage,
  type ModelProvider,
  OpenAiCompatibleProvider,
  projectToolOutput,
} from "@web-assist/agent-core";
import {
  type CanonicalMessage,
  domainError,
  type ProviderProfile,
  ProviderProfileSchema,
  type ProviderSettings,
  ProviderSettingsSchema,
} from "@web-assist/contracts";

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
const MAX_MODEL_IMAGE_ATTACHMENTS = 4;
const MAX_MODEL_IMAGE_BYTES = 12 * 1024 * 1024;
const TEXT_ATTACHMENT_NAME =
  /\.(?:txt|md|markdown|json|csv|tsv|js|mjs|cjs|ts|tsx|jsx|css|scss|less|py|sh|bash|zsh|ya?ml|xml|toml|ini|log|sql|go|rs|java|c|cpp|h|vue|svelte|html?)$/iu;

interface ModelArtifact {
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

async function attachmentNote(
  id: string,
  artifact: ModelArtifact,
  maxCharacters: number,
  signal?: AbortSignal,
): Promise<{ note?: string; used: number }> {
  if (artifact.mimeType.startsWith("image/")) return { used: 0 };
  const label = artifactLabel(id, artifact);
  const tool = `attachment:${artifact.name ?? id}`;
  if (!isTextArtifact(artifact)) {
    const note = projectToolOutput({
      tool,
      trust: "local-file",
      observation: `附件文件 ${label}：二进制文件，仅提供元数据`,
    });
    return { note, used: 0 };
  }
  if (maxCharacters <= 0) {
    const note = projectToolOutput({
      tool,
      trust: "local-file",
      observation: `附件文件 ${label}：本轮文本附件预算已用完，正文未发送`,
    });
    return { note, used: 0 };
  }
  try {
    const readable = artifact.blob.slice(0, Math.min(artifact.blob.size, maxCharacters * 4));
    const decoded = new TextDecoder().decode(await blobBytes(readable, signal));
    const content = textPrefixWithoutSplitSurrogate(decoded, maxCharacters);
    const truncated = readable.size < artifact.blob.size || decoded.length > maxCharacters;
    const note = projectToolOutput({
      tool,
      trust: "local-file",
      observation: content
        ? `附件文件 ${label}，内容如下${truncated ? "（正文已截断，未提供完整原文）" : ""}：\n${content}`
        : `附件文件 ${label}：空文本文件${truncated ? "（正文已截断，未提供完整原文）" : ""}`,
    });
    return { note, used: content.length };
  } catch {
    signal?.throwIfAborted();
    const note = projectToolOutput({
      tool,
      trust: "local-file",
      observation: `附件文件 ${label}：文本读取失败，仅提供元数据`,
    });
    return { note, used: 0 };
  }
}

export function createModelMessagePreparer({
  getArtifact,
}: {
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
    let remainingImageCount = MAX_MODEL_IMAGE_ATTACHMENTS;
    let remainingImageBytes = MAX_MODEL_IMAGE_BYTES;
    const currentMessageIndex =
      context?.currentMessageId === undefined
        ? -1
        : messages.findIndex((message) => message.id === context.currentMessageId);
    const currentUserIndex =
      currentMessageIndex < 0
        ? messages.findLastIndex((message) => message.role === "user")
        : currentMessageIndex;
    // 在单轮长任务中，历史截图超过 12 条消息（约 6 轮工具调用）或已有更新截图时自动省略，避免每轮重复携带数十 KB base64。
    const MAX_TOOL_SCREENSHOT_AGE_MESSAGES = 12;
    let latestToolScreenshotIndex = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const candidate = messages[index];
      if (candidate?.role === "tool" && candidate.modelArtifactIds.length > 0) {
        latestToolScreenshotIndex = index;
        break;
      }
    }
    for (const [messageIndex, message] of messages.entries()) {
      signal?.throwIfAborted();
      const modelMessage = toModelMessage(message);
      const artifacts: Array<{
        id: CanonicalMessage["modelArtifactIds"][number];
        artifact: ModelArtifact;
      }> = [];
      for (const id of message.modelArtifactIds) {
        const artifact = await abortable(getArtifact(id), signal);
        signal?.throwIfAborted();
        if (artifact !== undefined) artifacts.push({ id, artifact });
      }
      const images: typeof artifacts = [];
      const notes: string[] = [];
      let skippedImages = 0;
      let historicalScreenshots = 0;
      for (const entry of artifacts) {
        const { artifact, id } = entry;
        if (artifact.mimeType.startsWith("image/")) {
          if (
            message.role === "tool" &&
            artifact.kind === "screenshot" &&
            (messageIndex < currentUserIndex ||
              (latestToolScreenshotIndex >= 0 && messageIndex < latestToolScreenshotIndex) ||
              messages.length - 1 - messageIndex > MAX_TOOL_SCREENSHOT_AGE_MESSAGES)
          ) {
            historicalScreenshots += 1;
            continue;
          }
          const size = artifact.size ?? artifact.blob.size;
          if (remainingImageCount <= 0 || size > remainingImageBytes) skippedImages += 1;
          else {
            images.push(entry);
            remainingImageCount -= 1;
            remainingImageBytes -= size;
          }
          continue;
        }
        const result = await attachmentNote(id, artifact, remainingTextCharacters, signal);
        remainingTextCharacters -= result.used;
        if (result.note !== undefined) notes.push(result.note);
      }
      if (skippedImages > 0) {
        notes.push(`已省略 ${skippedImages} 个超出模型附件预算的图片。`);
      }
      if (historicalScreenshots > 0)
        notes.push("历史截图图片已省略；页面可能已变化，需要时重新截图。");
      const text =
        notes.length === 0 ? message.content : `${message.content}\n\n${notes.join("\n\n")}`;
      if (images.length === 0) {
        prepared.push({ ...modelMessage, content: text });
        continue;
      }
      const imageParts = [];
      for (const { artifact } of images) {
        const data = encodeBase64(await blobBytes(artifact.blob, signal), signal);
        imageParts.push({ type: "image" as const, mediaType: artifact.mimeType, data });
      }
      if (message.role === "user") {
        prepared.push({
          ...modelMessage,
          content: [{ type: "text", text }, ...imageParts],
        });
      } else {
        prepared.push(modelMessage, {
          role: "user",
          content: [{ type: "text", text: "查看上一条消息关联的页面截图。" }, ...imageParts],
          sourceMessageId: message.id,
        });
      }
    }
    return prepared;
  };
}
