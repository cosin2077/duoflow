import { domainError } from "@web-assist/contracts";
import { z } from "zod";

const API_ROOT = "https://www.googleapis.com";
const BACKUP_NAME = "web-assist-backup.webassist";

const DriveFileSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    modifiedTime: z.string().optional(),
    size: z.string().optional(),
    mimeType: z.string().optional(),
    description: z.string().optional(),
    md5Checksum: z.string().optional(),
    etag: z.string().optional(),
    version: z.string().optional(),
  })
  .passthrough();
const DriveFileListSchema = z.object({ files: z.array(DriveFileSchema).default([]) }).passthrough();

export interface DriveAccessTokenSource {
  accessToken(clientId: string): Promise<string>;
}

export interface DriveFileResult {
  id: string;
  name: string;
  bytes: number;
  etag?: string;
}

export interface DriveMutationOptions {
  ifMatch?: string;
}

export interface DriveDownloadOptions {
  maxBytes?: number;
}

export class DriveClient {
  constructor(
    private readonly auth: DriveAccessTokenSource,
    private readonly request: typeof fetch = fetch,
  ) {}

  async status(clientId: string): Promise<{ state: "connected" }> {
    await this.auth.accessToken(clientId);
    return { state: "connected" };
  }

  async testConnection(clientId: string): Promise<{ account?: string }> {
    const response = await this.authorized(
      clientId,
      `${API_ROOT}/drive/v3/about?fields=user(emailAddress)`,
    );
    const value = z
      .object({ user: z.object({ emailAddress: z.string().optional() }).optional() })
      .passthrough()
      .parse(await response.json());
    return value.user?.emailAddress ? { account: value.user.emailAddress } : {};
  }

  async upload(clientId: string, data: Uint8Array): Promise<DriveFileResult> {
    return this.uploadNamed(clientId, BACKUP_NAME, data);
  }

  async uploadNamed(
    clientId: string,
    name: string,
    data: Uint8Array,
    options: DriveMutationOptions = {},
  ): Promise<DriveFileResult> {
    const payload = new Uint8Array(new ArrayBuffer(data.byteLength));
    payload.set(data);
    const matches = await this.listNamed(clientId, name);
    if (matches.length > 1) throw domainError("REVISION_CONFLICT", "Google Drive 路径存在重复资源");
    const existing = matches[0] ? await this.metadata(clientId, matches[0].id) : undefined;
    if (existing && !existing.etag)
      throw domainError(
        "UNCERTAIN_SIDE_EFFECT",
        "Google Drive 未返回可验证的ETag，拒绝覆盖已有文件",
      );
    if (options.ifMatch !== undefined && (!existing || existing.etag !== options.ifMatch))
      throw domainError("REVISION_CONFLICT", "Google Drive 资源版本不匹配");
    const url = existing
      ? `${API_ROOT}/upload/drive/v3/files/${encodeURIComponent(existing.id)}?uploadType=media`
      : `${API_ROOT}/upload/drive/v3/files?uploadType=multipart`;
    const response = existing
      ? await this.authorized(clientId, url, {
          method: "PATCH",
          headers: (() => {
            const headers = new Headers({ "Content-Type": "application/octet-stream" });
            const ifMatch = options.ifMatch ?? existing.etag;
            if (ifMatch) headers.set("If-Match", ifMatch);
            return headers;
          })(),
          body: payload.buffer,
        })
      : await this.create(clientId, url, payload, name);
    const file = DriveFileSchema.parse(await response.json());
    const etag = response.headers.get("etag") ?? file.etag;
    return {
      id: file.id,
      name: file.name,
      bytes: data.byteLength,
      ...(etag ? { etag } : {}),
    };
  }

  async download(clientId: string, options?: DriveDownloadOptions): Promise<Uint8Array> {
    return this.downloadNamed(clientId, BACKUP_NAME, options);
  }

  async downloadNamed(
    clientId: string,
    name: string,
    options?: DriveDownloadOptions,
  ): Promise<Uint8Array> {
    const files = await this.listNamed(clientId, name);
    if (files.length > 1) throw domainError("REVISION_CONFLICT", "Google Drive 路径存在重复资源");
    const file = files[0];
    if (!file) throw domainError("NOT_FOUND", "Google Drive backup does not exist");
    return this.downloadFileId(clientId, file.id, options);
  }

  /** Download an exact Drive object selected from a prior listing. */
  async downloadFileId(
    clientId: string,
    fileId: string,
    options: DriveDownloadOptions = {},
  ): Promise<Uint8Array> {
    if (!fileId.trim() || fileId.length > 1024)
      throw domainError("INVALID_MESSAGE", "Google Drive file ID 无效");
    const response = await this.authorized(
      clientId,
      `${API_ROOT}/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    );
    const maxBytes = options.maxBytes;
    if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 1))
      throw domainError("INVALID_MESSAGE", "Google Drive 响应大小上限无效");
    const declared = Number(response.headers.get("content-length"));
    if (maxBytes !== undefined && Number.isFinite(declared) && declared > maxBytes) {
      void response.body?.cancel().catch(() => undefined);
      throw domainError("PROVIDER_ERROR", "Google Drive 响应超过允许大小", false);
    }
    if (maxBytes === undefined || response.body === null)
      return new Uint8Array(await response.arrayBuffer());
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        total += next.value.byteLength;
        if (total > maxBytes)
          throw domainError("PROVIDER_ERROR", "Google Drive 响应超过允许大小", false);
        chunks.push(next.value);
      }
    } catch (error) {
      void reader.cancel(error).catch(() => undefined);
      throw error;
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  async deleteNamed(
    clientId: string,
    name: string,
    options: DriveMutationOptions = {},
  ): Promise<void> {
    const files = await this.listNamed(clientId, name);
    if (files.length > 1) throw domainError("REVISION_CONFLICT", "Google Drive 路径存在重复资源");
    for (const file of files) {
      const observed = await this.metadata(clientId, file.id);
      if (!observed.etag)
        throw domainError(
          "UNCERTAIN_SIDE_EFFECT",
          "Google Drive 未返回可验证的ETag，拒绝删除已有文件",
        );
      if (options.ifMatch !== undefined && observed.etag !== options.ifMatch)
        throw domainError("REVISION_CONFLICT", "Google Drive 资源版本不匹配");
      await this.authorized(clientId, `${API_ROOT}/drive/v3/files/${encodeURIComponent(file.id)}`, {
        method: "DELETE",
        headers: { "If-Match": options.ifMatch ?? observed.etag },
      });
    }
  }

  async listNamed(clientId: string, name: string): Promise<z.infer<typeof DriveFileSchema>[]> {
    return this.listQuery(
      clientId,
      `name = '${name.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}' and trashed = false`,
      name,
    );
  }

  async listPrefix(clientId: string, prefix: string): Promise<z.infer<typeof DriveFileSchema>[]> {
    return this.listQuery(
      clientId,
      `name contains '${prefix.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}' and trashed = false`,
    );
  }

  private async listQuery(
    clientId: string,
    query: string,
    exactName?: string,
  ): Promise<z.infer<typeof DriveFileSchema>[]> {
    const files: z.infer<typeof DriveFileSchema>[] = [];
    let pageToken: string | undefined;
    const seenTokens = new Set<string>();
    do {
      const url = new URL(`${API_ROOT}/drive/v3/files`);
      url.searchParams.set("q", query);
      url.searchParams.set("orderBy", "modifiedTime desc");
      url.searchParams.set("pageSize", "1000");
      url.searchParams.set(
        "fields",
        "nextPageToken,incompleteSearch,files(id,name,version,modifiedTime,size,mimeType,description,md5Checksum)",
      );
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const response = await this.authorized(clientId, url.href);
      const value = DriveFileListSchema.extend({
        nextPageToken: z.string().optional(),
        incompleteSearch: z.boolean().optional(),
      }).parse(await response.json());
      files.push(...value.files);
      pageToken = value.nextPageToken;
      if (
        value.incompleteSearch ||
        (pageToken && seenTokens.has(pageToken)) ||
        files.length > 100000
      )
        throw domainError(
          "UNCERTAIN_SIDE_EFFECT",
          "Google Drive 文件列表不完整，拒绝据此选择或写入资源",
        );
      if (pageToken) seenTokens.add(pageToken);
    } while (pageToken);
    return files.filter((file) => exactName === undefined || file.name === exactName);
  }

  private async metadata(
    clientId: string,
    fileId: string,
  ): Promise<z.infer<typeof DriveFileSchema>> {
    const response = await this.authorized(
      clientId,
      `${API_ROOT}/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,version`,
    );
    const file = DriveFileSchema.parse(await response.json());
    if (file.id !== fileId) throw domainError("STALE_TARGET", "Google Drive 文件身份已变化");
    const etag = response.headers.get("etag");
    return { ...file, ...(etag ? { etag } : {}) };
  }

  private async create(
    clientId: string,
    url: string,
    data: Uint8Array,
    name: string,
  ): Promise<Response> {
    const boundary = `web-assist-${crypto.randomUUID()}`;
    const prefix = new TextEncoder().encode(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name })}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
    );
    const suffix = new TextEncoder().encode(`\r\n--${boundary}--`);
    const body = new Uint8Array(prefix.byteLength + data.byteLength + suffix.byteLength);
    body.set(prefix);
    body.set(data, prefix.byteLength);
    body.set(suffix, prefix.byteLength + data.byteLength);
    return this.authorized(clientId, url, {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body: body.buffer,
    });
  }

  private async authorized(
    clientId: string,
    input: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const accessToken = await this.auth.accessToken(clientId);
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${accessToken}`);
    const response = await this.request(input, { ...init, headers });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      if ([409, 412].includes(response.status))
        throw domainError("REVISION_CONFLICT", "Google Drive 资源版本冲突");
      throw domainError("PROVIDER_ERROR", "Google Drive request failed", response.status >= 500, {
        status: response.status,
      });
    }
    return response;
  }
}
