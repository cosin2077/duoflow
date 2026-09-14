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

  async uploadNamed(clientId: string, name: string, data: Uint8Array): Promise<DriveFileResult> {
    const payload = new Uint8Array(new ArrayBuffer(data.byteLength));
    payload.set(data);
    const existing = (await this.listNamed(clientId, name))[0];
    const url = existing
      ? `${API_ROOT}/upload/drive/v3/files/${encodeURIComponent(existing.id)}?uploadType=media`
      : `${API_ROOT}/upload/drive/v3/files?uploadType=multipart`;
    const response = existing
      ? await this.authorized(clientId, url, {
          method: "PATCH",
          headers: { "Content-Type": "application/octet-stream" },
          body: payload.buffer,
        })
      : await this.create(clientId, url, payload, name);
    const file = DriveFileSchema.parse(await response.json());
    return { id: file.id, name: file.name, bytes: data.byteLength };
  }

  async download(clientId: string): Promise<Uint8Array> {
    return this.downloadNamed(clientId, BACKUP_NAME);
  }

  async downloadNamed(clientId: string, name: string): Promise<Uint8Array> {
    const file = (await this.listNamed(clientId, name))[0];
    if (!file) throw domainError("NOT_FOUND", "Google Drive backup does not exist");
    const response = await this.authorized(
      clientId,
      `${API_ROOT}/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`,
    );
    return new Uint8Array(await response.arrayBuffer());
  }

  async deleteNamed(clientId: string, name: string): Promise<void> {
    const files = await this.listNamed(clientId, name);
    for (const file of files) {
      await this.authorized(clientId, `${API_ROOT}/drive/v3/files/${encodeURIComponent(file.id)}`, {
        method: "DELETE",
      });
    }
  }

  async listNamed(clientId: string, name: string): Promise<z.infer<typeof DriveFileSchema>[]> {
    return this.listQuery(
      clientId,
      `name = '${name.replaceAll("'", "\\'")}' and trashed = false`,
      name,
    );
  }

  async listPrefix(clientId: string, prefix: string): Promise<z.infer<typeof DriveFileSchema>[]> {
    return this.listQuery(
      clientId,
      `name contains '${prefix.replaceAll("'", "\\'")}' and trashed = false`,
    );
  }

  private async listQuery(
    clientId: string,
    query: string,
    exactName?: string,
  ): Promise<z.infer<typeof DriveFileSchema>[]> {
    const files: z.infer<typeof DriveFileSchema>[] = [];
    let pageToken: string | undefined;
    do {
      const url = new URL(`${API_ROOT}/drive/v3/files`);
      url.searchParams.set("q", query);
      url.searchParams.set("orderBy", "modifiedTime desc");
      url.searchParams.set("pageSize", "1000");
      url.searchParams.set(
        "fields",
        "nextPageToken,files(id,name,modifiedTime,size,mimeType,description,md5Checksum)",
      );
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const response = await this.authorized(clientId, url.href);
      const value = DriveFileListSchema.extend({ nextPageToken: z.string().optional() }).parse(
        await response.json(),
      );
      files.push(...value.files);
      pageToken = value.nextPageToken;
    } while (pageToken);
    return files.filter((file) => exactName === undefined || file.name === exactName);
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
      throw domainError("PROVIDER_ERROR", "Google Drive request failed", response.status >= 500, {
        status: response.status,
      });
    }
    return response;
  }
}
