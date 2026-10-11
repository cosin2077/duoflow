import { isImageInputError, isUnsupportedVisionCapabilityError } from "@web-assist/agent-core";
import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  type ProviderProfile,
} from "@web-assist/contracts";

import type { ModelCapabilityRepository } from "./model-capabilities";

const DESCRIPTION_LIMIT = 20;
const DESCRIPTION_CONCURRENCY = 2;
const PLACEHOLDER = "[截图图片已移除：当前模型不支持图片输入]";
const DESCRIPTION_PREFIX = "[附件图片（已由视觉模型解读）：";

interface DescriptionResult {
  ok: true;
  text: string;
}

interface DescriptionFailure {
  ok: false;
  error: string;
}

interface MultimodalFallbackOptions {
  capabilities: ModelCapabilityRepository;
  getArtifact(
    id: CanonicalMessage["modelArtifactIds"][number],
  ): Promise<{ mimeType: string; blob: Blob; kind?: string } | undefined>;
  describeImage(input: {
    blob: Blob;
    question: string;
    signal: AbortSignal;
    profile: ProviderProfile;
    sessionId?: string;
  }): Promise<DescriptionResult | DescriptionFailure>;
  saveDescriptions(
    messageId: CanonicalMessage["id"],
    descriptions: Record<string, string>,
    signal: AbortSignal,
  ): Promise<void>;
}

interface PrepareContext {
  profile: ProviderProfile;
  sessionId?: string;
  signal: AbortSignal;
  currentMessageId?: CanonicalMessage["id"];
  estimateOnly?: boolean;
}

function abortError(): DOMException {
  return new DOMException("The multimodal fallback was aborted", "AbortError");
}

async function runLimited<T>(
  values: readonly T[],
  concurrency: number,
  worker: (value: T) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      if (signal.aborted) throw abortError();
      const value = values[cursor];
      cursor += 1;
      if (value !== undefined) await worker(value);
    }
  });
  await Promise.all(runners);
}

function appendFallbackText(message: CanonicalMessage, descriptions: Record<string, string>) {
  const additions = message.modelArtifactIds.map((id) => {
    const description = descriptions[id];
    return description ? `${DESCRIPTION_PREFIX}${description}]` : PLACEHOLDER;
  });
  return additions.length === 0 ? message.content : `${message.content}\n${additions.join("\n")}`;
}

export class MultimodalFallback {
  constructor(private readonly options: MultimodalFallbackOptions) {}

  async prepare(
    messages: readonly CanonicalMessage[],
    context: PrepareContext,
  ): Promise<CanonicalMessage[]> {
    if ((await this.options.capabilities.getVisionSupportFor(context.profile)) !== "unsupported") {
      return [...messages];
    }
    return this.stripAndDescribe(messages, context);
  }

  async recover(
    error: unknown,
    messages: readonly CanonicalMessage[],
    context: PrepareContext,
  ): Promise<{ messages: CanonicalMessage[]; describedArtifactIds: string[] } | undefined> {
    if (
      !isImageInputError(error) ||
      !messages.some(({ modelArtifactIds }) => modelArtifactIds.length)
    ) {
      return undefined;
    }
    if (isUnsupportedVisionCapabilityError(error)) {
      await this.options.capabilities.setVisionSupportFor(context.profile, "unsupported");
    }
    const before = new Set(
      messages.flatMap((message) => Object.keys(message.artifactDescriptions)),
    );
    const recovered = await this.stripAndDescribe(messages, context);
    return {
      messages: recovered,
      describedArtifactIds: recovered
        .flatMap((message) => Object.keys(message.artifactDescriptions))
        .filter((id) => !before.has(id)),
    };
  }

  private async stripAndDescribe(
    messages: readonly CanonicalMessage[],
    context: PrepareContext,
  ): Promise<CanonicalMessage[]> {
    if (context.signal.aborted) throw abortError();
    const current = context.currentMessageId
      ? messages.find(
          (message) => message.id === context.currentMessageId && message.role === "user",
        )
      : undefined;
    const imageIds = new Set<CanonicalMessage["modelArtifactIds"][number]>();
    const artifacts = new Map<
      CanonicalMessage["modelArtifactIds"][number],
      Awaited<ReturnType<MultimodalFallbackOptions["getArtifact"]>>
    >();
    for (const id of new Set(messages.flatMap((message) => message.modelArtifactIds))) {
      context.signal.throwIfAborted();
      const artifact = await this.options.getArtifact(id);
      artifacts.set(id, artifact);
      if (artifact?.mimeType.startsWith("image/")) imageIds.add(id);
    }
    const currentIndex = current ? messages.indexOf(current) : -1;
    const active = messages.filter(
      (message, index) =>
        message.id === current?.id ||
        (currentIndex >= 0 &&
          index > currentIndex &&
          message.role === "tool" &&
          message.modelArtifactIds.some((id) => artifacts.get(id)?.kind === "screenshot")),
    );
    const descriptions = Object.assign(
      {},
      ...active.map((message) => message.artifactDescriptions),
    ) as Record<string, string>;
    const pending = [...new Set(active.flatMap((message) => message.modelArtifactIds))]
      .filter((id) => imageIds.has(id) && descriptions[id] === undefined)
      .slice(0, DESCRIPTION_LIMIT);
    const created: Record<string, string> = {};

    await runLimited(
      context.estimateOnly ? [] : pending,
      DESCRIPTION_CONCURRENCY,
      async (id) => {
        const artifact = artifacts.get(id);
        if (!artifact?.mimeType.startsWith("image/")) return;
        const result = await this.options.describeImage({
          blob: artifact.blob,
          question: "请用两三句中文概括图片的主体、场景和可见关键文字，只描述真实可见内容。",
          signal: context.signal,
          profile: context.profile,
          ...(context.sessionId === undefined ? {} : { sessionId: context.sessionId }),
        });
        if (context.signal.aborted) throw abortError();
        if (!result.ok) return;
        const text = result.text.replace(/\s+/g, " ").trim().slice(0, 300);
        if (text) created[id] = text;
      },
      context.signal,
    );
    if (context.signal.aborted) throw abortError();
    for (const message of active) {
      const additions = Object.fromEntries(
        Object.entries(created).filter(([id]) =>
          message.modelArtifactIds.includes(id as CanonicalMessage["modelArtifactIds"][number]),
        ),
      );
      if (Object.keys(additions).length > 0)
        await this.options.saveDescriptions(message.id, additions, context.signal);
    }
    const activeIds = new Set(active.map((message) => message.id));
    const allDescriptions = { ...descriptions, ...created };

    return messages.map((message) =>
      message.modelArtifactIds.length === 0
        ? message
        : CanonicalMessageSchema.parse({
            ...message,
            content: appendFallbackText(
              {
                ...message,
                modelArtifactIds: message.modelArtifactIds.filter((id) => imageIds.has(id)),
              },
              activeIds.has(message.id)
                ? {
                    ...message.artifactDescriptions,
                    ...Object.fromEntries(
                      message.modelArtifactIds
                        .filter((id) => allDescriptions[id])
                        .map((id) => [id, allDescriptions[id]]),
                    ),
                  }
                : message.artifactDescriptions,
            ),
            modelArtifactIds: message.modelArtifactIds.filter((id) => !imageIds.has(id)),
            artifactDescriptions: activeIds.has(message.id)
              ? {
                  ...message.artifactDescriptions,
                  ...Object.fromEntries(
                    message.modelArtifactIds
                      .filter((id) => allDescriptions[id])
                      .map((id) => [id, allDescriptions[id]]),
                  ),
                }
              : message.artifactDescriptions,
            updatedAt: activeIds.has(message.id) ? Date.now() : message.updatedAt,
          }),
    );
  }
}
