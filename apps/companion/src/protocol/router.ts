import {
  createId,
  DomainErrorSchema,
  domainError,
  NativeFilesystemListParamsSchema,
  NativeFilesystemReadParamsSchema,
  NativeFilesystemWriteParamsSchema,
  NativeHttpFetchBatchParamsSchema,
  NativeHttpFetchParamsSchema,
  NativeRequestSchema,
  type NativeResponse,
  NativeToolsCallParamsSchema,
  NativeTtsSpeakParamsSchema,
} from "@web-assist/contracts";

interface FilesystemService {
  read(input: unknown): Promise<unknown>;
  write(input: unknown): Promise<unknown>;
  list(input: unknown): Promise<unknown>;
}

interface TtsService {
  speak(input: unknown): Promise<unknown>;
}

interface BackupService {
  save(input: unknown): Promise<unknown>;
  load(input: unknown): Promise<unknown>;
}

interface DynamicToolsService {
  list(): Promise<unknown> | unknown;
  call(input: unknown): Promise<unknown>;
}

interface HttpService {
  fetch(input: unknown): Promise<unknown>;
  fetchBatch(input: unknown): Promise<unknown>;
}

export interface CompanionCapabilities {
  filesystem?: FilesystemService;
  tts?: TtsService;
  backup?: BackupService;
  tools?: DynamicToolsService;
  http?: HttpService;
}

function responseId(message: unknown): string {
  if (typeof message === "object" && message !== null && "id" in message) {
    const id = message.id;
    if (typeof id === "string" && id.length > 0 && id.length <= 128) return id;
  }
  return createId("request");
}

export class CompanionRouter {
  constructor(
    private readonly capabilities: CompanionCapabilities,
    private readonly hostVersion = "0.1.0",
  ) {}

  async dispatch(message: unknown): Promise<NativeResponse> {
    const request = NativeRequestSchema.safeParse(message);
    const id = responseId(message);
    if (!request.success) {
      return {
        version: 1,
        id,
        ok: false,
        error: domainError("INVALID_MESSAGE", "Invalid Native Companion request"),
      };
    }
    try {
      const value = await this.invoke(request.data.method, request.data.params);
      return { version: 1, id: request.data.id, ok: true, value };
    } catch (error) {
      const typed = DomainErrorSchema.safeParse(error);
      return {
        version: 1,
        id: request.data.id,
        ok: false,
        error: typed.success
          ? typed.data
          : domainError("INTERNAL", "Native Companion operation failed", true),
      };
    }
  }

  private async invoke(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "health":
        return {
          protocolVersion: 1 as const,
          hostVersion: this.hostVersion,
          capabilities: {
            ...(this.capabilities.filesystem ? { filesystem: 1 } : {}),
            ...(this.capabilities.tts ? { tts: 1 } : {}),
            ...(this.capabilities.backup ? { backup: 1 } : {}),
            ...(this.capabilities.tools ? { tools: 1 } : {}),
            ...(this.capabilities.http ? { http: 1 } : {}),
          },
        };
      case "filesystem.read":
        return this.requireFilesystem().read(NativeFilesystemReadParamsSchema.parse(params));
      case "filesystem.write":
        return this.requireFilesystem().write(NativeFilesystemWriteParamsSchema.parse(params));
      case "filesystem.list":
        return this.requireFilesystem().list(NativeFilesystemListParamsSchema.parse(params));
      case "tts.speak":
        if (!this.capabilities.tts) throw domainError("NOT_FOUND", "TTS is unavailable");
        return this.capabilities.tts.speak(NativeTtsSpeakParamsSchema.parse(params));
      case "backup.save":
        if (!this.capabilities.backup) throw domainError("NOT_FOUND", "Backup is unavailable");
        return this.capabilities.backup.save(params);
      case "backup.load":
        if (!this.capabilities.backup) throw domainError("NOT_FOUND", "Backup is unavailable");
        return this.capabilities.backup.load(params);
      case "tools.list":
        if (!this.capabilities.tools)
          throw domainError("NOT_FOUND", "Dynamic tools are unavailable");
        return this.capabilities.tools.list();
      case "tools.call":
        if (!this.capabilities.tools)
          throw domainError("NOT_FOUND", "Dynamic tools are unavailable");
        return this.capabilities.tools.call(NativeToolsCallParamsSchema.parse(params));
      case "http.fetch":
        if (!this.capabilities.http)
          throw domainError("NOT_FOUND", "HTTP capability is unavailable");
        return this.capabilities.http.fetch(NativeHttpFetchParamsSchema.parse(params));
      case "http.fetch_batch":
        if (!this.capabilities.http)
          throw domainError("NOT_FOUND", "HTTP capability is unavailable");
        return this.capabilities.http.fetchBatch(NativeHttpFetchBatchParamsSchema.parse(params));
      default:
        throw domainError("NOT_FOUND", "Native Companion method is not available");
    }
  }

  private requireFilesystem(): FilesystemService {
    if (!this.capabilities.filesystem) {
      throw domainError("NOT_FOUND", "Filesystem capability is unavailable");
    }
    return this.capabilities.filesystem;
  }
}
