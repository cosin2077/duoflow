import {
  createId,
  DomainErrorSchema,
  domainError,
  NativeBackupLoadParamsSchema,
  NativeBackupSaveParamsSchema,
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
  read(input: unknown, signal?: AbortSignal): Promise<unknown>;
  write(input: unknown, signal?: AbortSignal): Promise<unknown>;
  list(input: unknown, signal?: AbortSignal): Promise<unknown>;
}

interface TtsService {
  speak(input: unknown, signal?: AbortSignal): Promise<unknown>;
}

interface BackupService {
  save(input: unknown, signal?: AbortSignal): Promise<unknown>;
  load(input: unknown, signal?: AbortSignal): Promise<unknown>;
}

interface DynamicToolsService {
  list(): Promise<unknown> | unknown;
  call(input: unknown, signal?: AbortSignal): Promise<unknown>;
}

interface HttpService {
  fetch(input: unknown, signal?: AbortSignal): Promise<unknown>;
  fetchBatch(input: unknown, signal?: AbortSignal): Promise<unknown>;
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
  private readonly active = new Map<string, AbortController>();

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
    if (request.data.method === "cancel") {
      const controller = this.active.get(request.data.params.requestId);
      controller?.abort(new DOMException("Native Companion request cancelled", "AbortError"));
      return {
        version: 1,
        id: request.data.id,
        ok: true,
        value: { cancelled: Boolean(controller) },
      };
    }
    const controller = new AbortController();
    this.active.set(request.data.id, controller);
    try {
      const value = await this.invoke(request.data.method, request.data.params, controller.signal);
      return { version: 1, id: request.data.id, ok: true, value };
    } catch (error) {
      const typed = DomainErrorSchema.safeParse(error);
      const aborted = error instanceof DOMException && error.name === "AbortError";
      return {
        version: 1,
        id: request.data.id,
        ok: false,
        error: typed.success
          ? typed.data
          : aborted
            ? domainError("ABORTED", "Native Companion operation was cancelled", true)
            : domainError("INTERNAL", "Native Companion operation failed", true),
      };
    } finally {
      this.active.delete(request.data.id);
    }
  }

  cancelAll(): void {
    for (const controller of this.active.values()) {
      controller.abort(new DOMException("Native Companion disconnected", "AbortError"));
    }
  }

  private async invoke(method: string, params: unknown, signal: AbortSignal): Promise<unknown> {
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
        return this.requireFilesystem().read(
          NativeFilesystemReadParamsSchema.parse(params),
          signal,
        );
      case "filesystem.write":
        return this.requireFilesystem().write(
          NativeFilesystemWriteParamsSchema.parse(params),
          signal,
        );
      case "filesystem.list":
        return this.requireFilesystem().list(
          NativeFilesystemListParamsSchema.parse(params),
          signal,
        );
      case "tts.speak":
        if (!this.capabilities.tts) throw domainError("NOT_FOUND", "TTS is unavailable");
        return this.capabilities.tts.speak(NativeTtsSpeakParamsSchema.parse(params), signal);
      case "backup.save":
        if (!this.capabilities.backup) throw domainError("NOT_FOUND", "Backup is unavailable");
        return this.capabilities.backup.save(NativeBackupSaveParamsSchema.parse(params), signal);
      case "backup.load":
        if (!this.capabilities.backup) throw domainError("NOT_FOUND", "Backup is unavailable");
        return this.capabilities.backup.load(NativeBackupLoadParamsSchema.parse(params), signal);
      case "tools.list":
        if (!this.capabilities.tools)
          throw domainError("NOT_FOUND", "Dynamic tools are unavailable");
        return this.capabilities.tools.list();
      case "tools.call":
        if (!this.capabilities.tools)
          throw domainError("NOT_FOUND", "Dynamic tools are unavailable");
        return this.capabilities.tools.call(NativeToolsCallParamsSchema.parse(params), signal);
      case "http.fetch":
        if (!this.capabilities.http)
          throw domainError("NOT_FOUND", "HTTP capability is unavailable");
        return this.capabilities.http.fetch(NativeHttpFetchParamsSchema.parse(params), signal);
      case "http.fetch_batch":
        if (!this.capabilities.http)
          throw domainError("NOT_FOUND", "HTTP capability is unavailable");
        return this.capabilities.http.fetchBatch(
          NativeHttpFetchBatchParamsSchema.parse(params),
          signal,
        );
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
