import type { AppsConnectionStore } from "./connections";
import type { AppsConnector } from "./registry";

const emptyObject = {
  type: "object" as const,
  properties: {},
  required: [],
  additionalProperties: false as const,
};

/** Built-in connector operations. Credentials are resolved only in the background. */
export function createGoogleDriveConnector(connections: AppsConnectionStore): AppsConnector {
  return {
    appId: "google-drive",
    operations: [
      {
        id: "google-drive.connection.info",
        toolName: "google_drive_connection_info",
        title: "读取 Drive 连接信息",
        description: "读取当前 Drive 连接的公开账号信息",
        inputSchema: emptyObject,
        outputSchema: {
          type: "object",
          properties: {
            accountId: { type: "string" },
            accountLabel: { type: "string" },
          },
          required: ["accountId"],
          additionalProperties: false,
        },
        requiredCapabilities: [],
        effect: "read",
        replay: "safe_read",
        timeoutMs: 30_000,
        prepare: async (args, context) => ({
          args,
          targets: [],
          expected: null,
          summary: `读取 ${context.connection.label} 连接信息`,
        }),
        execute: async (_change, context) => ({
          data: {
            accountId: context.connection.accountId ?? "",
            ...(context.connection.accountLabel === null
              ? {}
              : { accountLabel: context.connection.accountLabel }),
          },
          resources: [],
          verification: "observed" as const,
        }),
        reconcile: async () => ({ state: "inconclusive" as const, reason: "read operation" }),
      },
      {
        id: "google-drive.files.list",
        toolName: "google_drive_files_list",
        title: "列出 Drive 文件",
        description: "通过已授权连接读取 Drive 文件列表",
        inputSchema: {
          type: "object",
          properties: {
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
            q: { type: "string", maxLength: 500 },
          },
          required: [],
          additionalProperties: false,
        },
        outputSchema: {
          type: "object",
          properties: {
            files: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  name: { type: "string" },
                  mimeType: { type: "string" },
                },
                required: ["id", "name"],
                additionalProperties: false,
              },
            },
          },
          required: ["files"],
          additionalProperties: false,
        },
        requiredCapabilities: ["drive.app_files"],
        effect: "read",
        replay: "safe_read",
        timeoutMs: 60_000,
        prepare: async (args) => ({
          args,
          targets: [],
          expected: null,
          summary: "列出 Drive 文件",
        }),
        execute: async (change, context) => {
          const args = change.args as { pageSize?: number; q?: string };
          const result = await connections.withConnectionToken(
            context.connection.id,
            async (token) => {
              const query = new URLSearchParams({
                fields: "files(id,name,mimeType),nextPageToken",
                pageSize: String(args.pageSize ?? 50),
                ...(args.q ? { q: args.q } : {}),
              });
              return fetch(`https://www.googleapis.com/drive/v3/files?${query.toString()}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: context.signal,
              });
            },
          );
          if (!result.ok) throw new Error(`Drive files.list failed: ${result.status}`);
          const body = (await result.json()) as { files?: unknown };
          return {
            data: { files: Array.isArray(body.files) ? body.files : [] },
            resources: [],
            verification: "provider_response" as const,
          };
        },
        reconcile: async () => ({ state: "inconclusive" as const, reason: "read operation" }),
      },
    ],
  };
}
