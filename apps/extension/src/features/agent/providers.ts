import {
  AnthropicProvider,
  GeminiProvider,
  type ModelMessage,
  type ModelProvider,
  OpenAiCompatibleProvider,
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

function encodeBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768));
  }
  return btoa(binary);
}

function blobBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Vision image cannot be read"));
    reader.onload = () => {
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
  loadProfile(): Promise<ProviderProfile>;
  createProvider(profile: ProviderProfile): ModelProvider;
}) {
  return async ({
    blob,
    question,
    signal,
  }: {
    blob: Blob;
    question: string;
    signal: AbortSignal;
  }): Promise<string | undefined> => {
    const profile = await loadProfile();
    const visionModel = profile.visionModel.trim();
    if (!visionModel) return undefined;
    if (!blob.type.startsWith("image/")) {
      throw domainError("INVALID_MESSAGE", "Vision input must be an image");
    }
    const provider = createProvider(
      ProviderProfileSchema.parse({ ...profile, model: visionModel }),
    );
    let text = "";
    for await (const event of provider.stream(
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: question },
              { type: "image", mediaType: blob.type, data: encodeBase64(await blobBytes(blob)) },
            ],
          },
        ],
        tools: [],
      },
      signal,
    )) {
      if (event.type === "text") text += event.delta;
    }
    const result = text.trim();
    if (!result) throw domainError("PROVIDER_ERROR", "Vision model returned no description", true);
    return result;
  };
}

function toModelMessage(message: CanonicalMessage): ModelMessage {
  return {
    role: message.role,
    content: message.content,
    ...(message.reasoning === undefined ? {} : { reasoning: message.reasoning }),
    ...(message.toolCalls === undefined ? {} : { toolCalls: message.toolCalls }),
    ...(message.toolResult === undefined ? {} : { toolResult: message.toolResult }),
  };
}

export function createModelMessagePreparer({
  getArtifact,
}: {
  getArtifact(
    id: CanonicalMessage["modelArtifactIds"][number],
  ): Promise<{ mimeType: string; blob: Blob } | undefined>;
}) {
  return async (messages: CanonicalMessage[]): Promise<ModelMessage[]> => {
    const prepared: ModelMessage[] = [];
    for (const message of messages) {
      const modelMessage = toModelMessage(message);
      const images = (
        await Promise.all(message.modelArtifactIds.map((id) => getArtifact(id)))
      ).filter(
        (artifact): artifact is { mimeType: string; blob: Blob } =>
          artifact?.mimeType.startsWith("image/") === true,
      );
      if (images.length === 0) {
        prepared.push(modelMessage);
        continue;
      }
      const imageParts = await Promise.all(
        images.map(async ({ mimeType, blob }) => ({
          type: "image" as const,
          mediaType: mimeType,
          data: encodeBase64(await blobBytes(blob)),
        })),
      );
      if (message.role === "user") {
        prepared.push({
          ...modelMessage,
          content: [{ type: "text", text: message.content }, ...imageParts],
        });
      } else {
        prepared.push(modelMessage, {
          role: "user",
          content: [{ type: "text", text: "查看上一条消息关联的页面截图。" }, ...imageParts],
        });
      }
    }
    return prepared;
  };
}
