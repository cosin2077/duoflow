import { PRODUCT_NAME } from "@web-assist/brand";
import {
  type AgentStorageCatalogFile,
  AgentStorageCatalogSchema,
  AnnotationIdSchema,
  type CanonicalMessage,
  CanonicalMessageSchema,
  type Conversation,
  ConversationSchema,
  createId,
  domainError,
  type PageAnnotationRecord,
  PageAnnotationRecordSchema,
  type SettingsSnapshot,
} from "@web-assist/contracts";

import type { FileSystemOperationRecord, WebAssistDatabase } from "../../platform/storage/database";
import type {
  AgentStorageImportRollbackSnapshot,
  AgentStorageService,
} from "../agent/agent-storage";
import type { FileSystemArchive, FileSystemService } from "../agent/file-system";
import { LifecycleHookInputSchema } from "../agent/lifecycle-hooks-schema";
import { PageAutomationRuleInputSchema } from "../agent/page-automation-schema";
import {
  mergeLegacyMemoRows,
  parseSharedStoreSnapshot,
  SHARED_STORE_DATABASE_KEY,
} from "../agent/shared-store";
import { applyServerConfigPayloadReport, buildServerConfigPayload } from "../server/config";
import {
  ARCHIVE_CATALOG_MAX_BYTES,
  ARCHIVE_GLOBAL_MAX_BYTES,
  ARCHIVE_HISTORY_MAX_BYTES,
  ARCHIVE_HISTORY_MAX_CHUNKS,
  type ArchiveManifest,
  ArchiveManifestSchema,
  archiveHash,
  archiveSiteCounts,
  createArchiveHistoryIndex,
  createArchivePart,
  validateArchiveBundle,
} from "./archive";
import { createPortableBackup } from "./export";
import { claimRestoreSnapshot, restorePortableBackupUnlocked, withRestoreLock } from "./import";
import type { PortableBackup } from "./types";
import { PortableBackupSchema } from "./types";

const encoder = new TextEncoder();

async function runRollbackContinuation(error: unknown): Promise<void> {
  if (typeof error !== "object" || error === null || !("rollback" in error)) return;
  const rollback = (error as { rollback?: unknown }).rollback;
  if (typeof rollback === "function") await Promise.resolve(rollback());
}

export interface ExtensionArchiveBundle {
  manifest: ArchiveManifest;
  chunks: Map<string, string>;
}

export interface ArchiveRestoreResult {
  restored: true;
  skipped: string[];
}

export interface ArchiveDevice {
  id: string;
  name: string;
}

export interface ExtensionArchiveRuntimeState {
  loadPageAutomations?(): Promise<unknown[]>;
  savePageAutomations?(rules: unknown[]): Promise<void>;
  loadLifecycleHooks?(): Promise<unknown[]>;
}

export interface ExtensionArchiveFileSystemRollback {
  archive: FileSystemArchive;
  incomingWorkspaceIds: string[];
  operationWorkspaceIds: string[];
  operations: FileSystemOperationRecord[];
}

export interface ExtensionArchiveRollbackSnapshot {
  pageAutomations?: unknown[];
  fileSystem?: ExtensionArchiveFileSystemRollback;
  agentStorage?: AgentStorageImportRollbackSnapshot;
}

function normalizeArchiveRuntimeList(
  value: unknown,
  schema: typeof PageAutomationRuleInputSchema | typeof LifecycleHookInputSchema,
  label: string,
): unknown[] {
  if (!Array.isArray(value)) throw domainError("INVALID_CONFIGURATION", `${label} 存储格式无效`);
  try {
    return value.map((item) => schema.parse(item));
  } catch (error) {
    throw domainError(
      "INVALID_CONFIGURATION",
      `${label} 归档格式无效：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}

function originOf(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

interface ConversationGrouping {
  groups: Map<string, Array<{ conversation: Conversation; messages: CanonicalMessage[] }>>;
  unassignedConversationIds: string[];
  ambiguousConversationIds: string[];
}

function conversationByOrigin(backup: PortableBackup): ConversationGrouping {
  const originsByConversation = new Map<string, Set<string>>();
  const addOrigin = (conversationId: string, origin: string | undefined) => {
    if (!origin) return;
    const origins = originsByConversation.get(conversationId) ?? new Set<string>();
    origins.add(origin);
    originsByConversation.set(conversationId, origins);
  };
  for (const run of backup.records.runs) {
    addOrigin(run.conversationId, originOf(run.target?.url));
  }
  for (const anchor of backup.records.researchAnchors) {
    if (anchor.kind === "agent") {
      addOrigin(anchor.conversationId, originOf(anchor.pageKey));
    }
  }
  const messages = new Map<string, CanonicalMessage[]>();
  for (const message of backup.records.messages) {
    const group = messages.get(message.conversationId) ?? [];
    group.push(message);
    messages.set(message.conversationId, group);
  }
  const groups = new Map<
    string,
    Array<{ conversation: Conversation; messages: CanonicalMessage[] }>
  >();
  const unassignedConversationIds: string[] = [];
  const ambiguousConversationIds: string[] = [];
  for (const conversation of backup.records.conversations) {
    if (conversation.ephemeralTask === true) continue;
    const origins = originsByConversation.get(conversation.id);
    if (!origins || origins.size === 0) {
      unassignedConversationIds.push(conversation.id);
      continue;
    }
    if (origins.size > 1) {
      ambiguousConversationIds.push(conversation.id);
      continue;
    }
    const origin = origins.values().next().value as string;
    const group = groups.get(origin) ?? [];
    group.push({ conversation, messages: messages.get(conversation.id) ?? [] });
    groups.set(origin, group);
  }
  return { groups, unassignedConversationIds, ambiguousConversationIds };
}

function siteDataFor(
  origin: string,
  conversations: Array<{ conversation: Conversation; messages: CanonicalMessage[] }>,
  backup: PortableBackup,
  annotations: unknown[] = [],
  artifacts = new Map<
    string,
    {
      name: string | undefined;
      mimeType: string;
      size: number;
      kind: string;
      data: string | undefined;
    }
  >(),
): Record<string, unknown> {
  const conversationIds = new Set(conversations.map(({ conversation }) => conversation.id));
  return {
    origin,
    url: `${origin}/`,
    convData: {
      currentId: conversations.at(-1)?.conversation.id ?? null,
      conversations: Object.fromEntries(
        conversations.map(({ conversation, messages }) => [
          conversation.id,
          {
            ...conversation,
            messages: messages.map((message) => ({
              ...message,
              attachments: [...new Set([...message.artifactIds, ...message.modelArtifactIds])].map(
                (id) => {
                  const artifact = artifacts.get(id);
                  if (!artifact)
                    return { id, kind: "opaque", status: "missing", name: id, size: 0, type: "" };
                  const kind =
                    artifact.kind === "screenshot" || artifact.mimeType.startsWith("image/")
                      ? "image"
                      : artifact.mimeType.startsWith("text/") ||
                          artifact.mimeType === "application/json"
                        ? "text"
                        : "opaque";
                  return {
                    id,
                    kind,
                    status: "ready",
                    name: artifact.name ?? id,
                    size: artifact.size,
                    type: artifact.mimeType,
                    ...(kind === "text" && artifact.data !== undefined
                      ? { textContent: decodeArtifactText(artifact.data) }
                      : {}),
                    ...(artifact.data !== undefined
                      ? { originalDataUrl: `data:${artifact.mimeType};base64,${artifact.data}` }
                      : {}),
                  };
                },
              ),
            })),
          },
        ]),
      ),
    },
    anchorConversations: [],
    runtimeTasks: backup.records.runtimeTasks
      .filter(
        (task) => task.conversationId !== undefined && conversationIds.has(task.conversationId),
      )
      .map((task) => ({ taskId: task.id, host: origin })),
    annotationsV3: { schemaVersion: 3, annotations },
  };
}

function decodeArtifactText(data: string): string {
  try {
    const binary = atob(data);
    return new TextDecoder()
      .decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))
      .slice(0, 200_000);
  } catch {
    return "";
  }
}

function legacyArray(value: unknown, field: string): Array<Record<string, unknown>> {
  if (value === undefined || value === null) return [];
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      throw domainError("INVALID_CONFIGURATION", `旧归档 ${field} 不是有效 JSON`);
    }
  }
  if (!Array.isArray(parsed))
    throw domainError("INVALID_CONFIGURATION", `旧归档 ${field} 必须是数组`);
  return parsed.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw domainError("INVALID_CONFIGURATION", `旧归档 ${field} 含有无效记录`);
    }
    return item as Record<string, unknown>;
  });
}

async function stableLegacyAnnotationId(source: string, legacyId: string, index: number) {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(`${source}\0${legacyId}\0${index}`)),
  );
  const byte6 = digest[6];
  const byte8 = digest[8];
  if (byte6 === undefined || byte8 === undefined)
    throw domainError("INTERNAL", "旧归档标注 ID 摘要长度异常");
  digest[6] = (byte6 & 0x0f) | 0x40;
  digest[8] = (byte8 & 0x3f) | 0x80;
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return AnnotationIdSchema.parse(
    `annotation_${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`,
  );
}

function legacyPageKey(value: unknown, origin: string): string {
  const candidate = typeof value === "string" && value.trim() ? value : `${origin}/`;
  try {
    const url = new URL(candidate, `${origin}/`);
    url.hash = "";
    return url.href;
  } catch {
    throw domainError("INVALID_CONFIGURATION", "旧归档标注 pageKey 无效");
  }
}

function boundedTime(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

async function convertLegacySiteAnnotations(
  data: Record<string, unknown>,
  origin: string,
): Promise<PageAnnotationRecord[]> {
  const entries = [
    ...legacyArray(data.annotations, "annotations").map((value, index) => ({
      source: "wa_annotations",
      value,
      index,
    })),
    ...legacyArray(data.translations, "translations").map((value, index) => ({
      source: "wa_translations",
      value,
      index,
    })),
  ];
  const result: PageAnnotationRecord[] = [];
  for (const { source, value, index } of entries) {
    const legacyId = String(value.id ?? index);
    const exact = String(value.text ?? value.exact ?? "").trim();
    if (!exact) throw domainError("INVALID_CONFIGURATION", `旧归档标注缺少原文：${legacyId}`);
    const createdAt = boundedTime(value.createdAt ?? value.ts, Date.now());
    const updatedAt = boundedTime(value.updatedAt ?? value.ts, createdAt);
    const translation = source === "wa_translations";
    const note = typeof value.note === "string" ? value.note : "";
    const sections = translation
      ? [
          typeof value.translation === "string" || typeof value.result === "string"
            ? { title: "译文", markdown: String(value.translation ?? value.result) }
            : undefined,
          typeof value.explanation === "string"
            ? { title: "释义", markdown: value.explanation }
            : undefined,
        ].filter((item): item is { title: string; markdown: string } => item !== undefined)
      : note
        ? [{ title: "注释", markdown: note }]
        : [];
    const sources = Array.isArray(value.sources)
      ? value.sources
          .flatMap((item) => {
            if (!item || typeof item !== "object" || Array.isArray(item)) return [];
            const url = String((item as Record<string, unknown>).url ?? "");
            if (!/^https?:\/\//iu.test(url)) return [];
            return [
              {
                ...(typeof (item as Record<string, unknown>).title === "string"
                  ? { title: String((item as Record<string, unknown>).title).slice(0, 200) }
                  : {}),
                url,
              },
            ];
          })
          .slice(0, 5)
      : [];
    const content =
      sections.length || sources.length
        ? {
            ...(sections.length ? { sections } : {}),
            ...(sources.length ? { sources } : {}),
          }
        : undefined;
    const start = typeof value.startHint === "number" ? value.startHint : value.start;
    const end = typeof value.endHint === "number" ? value.endHint : value.end;
    const anchor = {
      exact,
      prefix: String(value.before ?? value.prefix ?? "").slice(-512),
      suffix: String(value.after ?? value.suffix ?? "").slice(0, 512),
      ...(typeof start === "number" && Number.isSafeInteger(start) && start >= 0
        ? { startHint: start }
        : {}),
      ...(typeof end === "number" && Number.isSafeInteger(end) && end > 0 ? { endHint: end } : {}),
    };
    const id = await stableLegacyAnnotationId(source, legacyId, index);
    result.push(
      PageAnnotationRecordSchema.parse({
        schemaVersion: 3,
        id,
        pageKey: legacyPageKey(value.url ?? value.pageKey, origin),
        target: { kind: "text", anchor },
        presentation: {
          style: translation || note ? "note" : "highlight",
          color:
            value.color === "green" || value.color === "blue" || value.color === "pink"
              ? value.color
              : value.color === "yellow"
                ? "yellow"
                : "auto",
        },
        ...(content === undefined ? {} : { content }),
        purpose: translation
          ? value.kind === "explanation"
            ? "explanation"
            : "translation"
          : note
            ? "note"
            : "highlight",
        revision: 1,
        createdAt,
        updatedAt,
        provenance: { source: "legacy", importedFrom: source, importedId: legacyId },
        tombstone: false,
      }),
    );
  }
  return result;
}

async function activeAnnotationsForSite(
  data: Record<string, unknown>,
  origin: string,
): Promise<PageAnnotationRecord[]> {
  if (data.annotationsV3 !== undefined) {
    if (
      !data.annotationsV3 ||
      typeof data.annotationsV3 !== "object" ||
      Array.isArray(data.annotationsV3)
    ) {
      throw domainError("INVALID_CONFIGURATION", "annotationsV3 格式无效");
    }
    const input = data.annotationsV3 as { schemaVersion?: unknown; annotations?: unknown };
    if (input.schemaVersion !== 3 || !Array.isArray(input.annotations)) {
      throw domainError("INVALID_CONFIGURATION", "annotationsV3 格式无效");
    }
    return input.annotations
      .map((annotation) => PageAnnotationRecordSchema.parse(annotation))
      .filter((annotation) => !annotation.tombstone)
      .filter((annotation) => originOf(annotation.pageKey) === origin);
  }
  return convertLegacySiteAnnotations(data, origin);
}

function parseAgentStorageCatalog(value: unknown): AgentStorageCatalogFile[] {
  const parsed = AgentStorageCatalogSchema.safeParse(value);
  if (!parsed.success || parsed.data.files.length > 10_000) {
    throw domainError("INVALID_CONFIGURATION", "Archive Agent Home catalog 版本或数量无效");
  }
  let totalBytes = 0;
  const seen = new Set<string>();
  return parsed.data.files.map((file) => {
    const { provider, path } = file;
    const identity = `${provider}:${path}`;
    if (seen.has(identity))
      throw domainError("REVISION_CONFLICT", `Archive Agent Home 路径重复：${path}`);
    seen.add(identity);
    const fileBytes = new TextEncoder().encode(file.content).byteLength;
    if (fileBytes > 30 * 1024 * 1024)
      throw domainError("QUOTA_EXCEEDED", `Archive Agent Home 文件超过 30 MiB：${path}`);
    totalBytes += fileBytes;
    if (totalBytes > 64 * 1024 * 1024)
      throw domainError("QUOTA_EXCEEDED", "Archive Agent Home 正文超过 64 MiB");
    if (file.contentType === "application/json") {
      try {
        JSON.parse(file.content);
      } catch {
        throw domainError("INVALID_CONFIGURATION", "Archive Agent Home JSON 正文无效");
      }
    }
    return file;
  });
}

async function restoreLocalAgentStorageCatalog(
  database: WebAssistDatabase,
  files: AgentStorageCatalogFile[],
): Promise<void> {
  await database.transaction("rw", database.globalState, async () => {
    for (const file of files) {
      const digest = await crypto.subtle.digest("SHA-256", encoder.encode(file.content));
      const etag = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      const updatedAt = Date.now();
      await database.globalState.put({
        key: `agent-home:${file.provider}:${file.path}`,
        value: {
          path: file.path,
          content: file.content,
          contentType: file.contentType,
          bytes: new TextEncoder().encode(file.content).byteLength,
          etag,
          updatedAt,
        },
        updatedAt,
      });
    }
  });
}

async function importSiteConversations(
  database: WebAssistDatabase,
  sites: Array<{
    data: {
      origin: string;
      convData: {
        conversations: Record<
          string,
          {
            id: string;
            title?: string;
            sharedTaskId?: string;
            messages: Array<Record<string, unknown>>;
          }
        >;
      };
    };
  }>,
): Promise<void> {
  const conversations: Conversation[] = [];
  const messages: CanonicalMessage[] = [];
  const now = Date.now();
  for (const site of sites) {
    for (const source of Object.values(site.data.convData.conversations)) {
      const conversationId = createId("conversation");
      const sourceMessages: CanonicalMessage[] = [];
      for (const raw of source.messages) {
        const role =
          raw.role === "assistant" || raw.role === "system" || raw.role === "tool"
            ? raw.role
            : "user";
        const message = CanonicalMessageSchema.parse({
          id: createId("message"),
          conversationId,
          role,
          content:
            typeof raw.content === "string" ? raw.content : JSON.stringify(raw.content ?? ""),
          createdAt: now,
          updatedAt: now,
        });
        sourceMessages.push(message);
      }
      const conversation = ConversationSchema.parse({
        id: conversationId,
        title:
          typeof source.title === "string" && source.title.trim()
            ? source.title.slice(0, 200)
            : "Imported conversation",
        ...(typeof source.sharedTaskId === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(source.sharedTaskId)
          ? { sharedTaskId: source.sharedTaskId }
          : {}),
        siteOrigin: site.data.origin,
        messageIds: sourceMessages.map((message) => message.id),
        createdAt: now,
        updatedAt: now,
        revision: 1,
      });
      conversations.push(conversation);
      messages.push(...sourceMessages);
    }
  }
  if (conversations.length === 0) return;
  await database.transaction("rw", database.conversations, database.messages, async () => {
    await database.conversations.bulkPut(conversations);
    await database.messages.bulkPut(messages);
  });
}

function plainRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

type ValidatedExtensionArchive = Awaited<ReturnType<typeof validateArchiveBundle>>;

function fileSystemWorkspaceIdsForOrigin(
  fileSystem: { catalog: unknown },
  origin: string,
): string[] {
  const catalog = plainRecord(fileSystem.catalog);
  if (!catalog || !Array.isArray(catalog.entries)) {
    throw domainError("INVALID_CONFIGURATION", "Archive FileSystem catalog 无效");
  }
  const prefix = `origin:${origin}:conversation:`;
  return catalog.entries.map((rawEntry) => {
    const workspaceId = plainRecord(rawEntry)?.workspaceId;
    if (
      typeof workspaceId !== "string" ||
      !workspaceId.startsWith(prefix) ||
      workspaceId.length > 512
    ) {
      throw domainError("INVALID_CONFIGURATION", "Archive FileSystem workspace 不属于其站点来源");
    }
    return workspaceId;
  });
}

async function captureFileSystemRollback(
  database: WebAssistDatabase,
  fileSystem: FileSystemService | undefined,
  validated: ValidatedExtensionArchive,
): Promise<ExtensionArchiveFileSystemRollback | undefined> {
  const sites = validated.sites.filter((site) => site.fileSystem !== undefined);
  if (sites.length === 0) return undefined;
  if (!fileSystem) return undefined;

  const incomingWorkspaceIds = [
    ...new Set(
      sites.flatMap((site) =>
        fileSystemWorkspaceIdsForOrigin(site.fileSystem as { catalog: unknown }, site.data.origin),
      ),
    ),
  ];
  const archive = await fileSystem.exportArchive({
    origins: [...new Set(sites.map((site) => site.data.origin))],
  });
  const operationWorkspaceIds = [
    ...new Set([
      ...incomingWorkspaceIds,
      ...archive.catalog.entries.map((entry) => entry.workspaceId),
    ]),
  ];
  const operations =
    operationWorkspaceIds.length === 0
      ? []
      : await database.fileSystemOperations
          .where("workspaceId")
          .anyOf(operationWorkspaceIds)
          .toArray();
  return { archive, incomingWorkspaceIds, operationWorkspaceIds, operations };
}

export async function restoreExtensionArchiveSideEffects(
  database: WebAssistDatabase,
  snapshotInput: unknown,
  options: {
    fileSystem?: FileSystemService;
    runtimeState?: ExtensionArchiveRuntimeState;
    agentStorage?: AgentStorageService | Promise<AgentStorageService | undefined>;
  } = {},
): Promise<void> {
  const snapshot = plainRecord(snapshotInput);
  if (!snapshot) {
    throw domainError("UNCERTAIN_SIDE_EFFECT", "Archive rollback snapshot is invalid");
  }

  const failures: unknown[] = [];
  if (snapshot.fileSystem !== undefined) {
    try {
      const state = plainRecord(snapshot.fileSystem);
      const archive = plainRecord(state?.archive) as unknown as FileSystemArchive | undefined;
      const incomingWorkspaceIds = state?.incomingWorkspaceIds;
      const operationWorkspaceIds = state?.operationWorkspaceIds;
      const operations = state?.operations;
      if (
        !archive?.catalog ||
        !Array.isArray(incomingWorkspaceIds) ||
        !incomingWorkspaceIds.every(
          (id) => typeof id === "string" && id.length > 0 && id.length <= 512,
        ) ||
        !Array.isArray(operationWorkspaceIds) ||
        !operationWorkspaceIds.every(
          (id) => typeof id === "string" && id.length > 0 && id.length <= 512,
        ) ||
        !Array.isArray(operations) ||
        !operations.every((operation) => {
          const record = plainRecord(operation);
          return typeof record?.workspaceId === "string" && typeof record.operationId === "string";
        })
      ) {
        throw domainError(
          "UNCERTAIN_SIDE_EFFECT",
          "Archive FileSystem rollback snapshot is invalid",
        );
      }
      if (!options.fileSystem) {
        throw domainError(
          "UNCERTAIN_SIDE_EFFECT",
          "FileSystem is required to recover the interrupted Archive restore",
        );
      }

      await options.fileSystem.importArchive(archive);
      const previousWorkspaceIds = new Set(
        archive.catalog.entries.map((entry) => entry.workspaceId),
      );
      for (const workspaceId of new Set(incomingWorkspaceIds as string[])) {
        if (!previousWorkspaceIds.has(workspaceId)) {
          await options.fileSystem.clearWorkspace({ workspaceId });
        }
      }
      await database.transaction("rw", database.fileSystemOperations, async () => {
        const scopedWorkspaceIds = [...new Set(operationWorkspaceIds as string[])];
        if (scopedWorkspaceIds.length > 0) {
          await database.fileSystemOperations
            .where("workspaceId")
            .anyOf(scopedWorkspaceIds)
            .delete();
        }
        if (operations.length > 0) {
          await database.fileSystemOperations.bulkPut(operations as FileSystemOperationRecord[]);
        }
      });
    } catch (error) {
      failures.push(error);
    }
  }

  if (snapshot.pageAutomations !== undefined) {
    try {
      if (!Array.isArray(snapshot.pageAutomations) || !options.runtimeState?.savePageAutomations) {
        throw domainError(
          "UNCERTAIN_SIDE_EFFECT",
          "Page automation storage is required to recover the interrupted Archive restore",
        );
      }
      await options.runtimeState.savePageAutomations(snapshot.pageAutomations);
    } catch (error) {
      failures.push(error);
    }
  }

  if (snapshot.agentStorage !== undefined) {
    try {
      const agentStorage = await options.agentStorage;
      if (!agentStorage) {
        throw domainError(
          "UNCERTAIN_SIDE_EFFECT",
          "Agent Home providers are required to recover the interrupted Archive restore",
        );
      }
      await agentStorage.rollbackImport(snapshot.agentStorage);
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length > 0) throw failures[0];
}

function agentStorageCatalogForArchive(validated: ValidatedExtensionArchive): unknown {
  if (validated.agentStorage !== undefined) return validated.agentStorage;
  const globalStore = plainRecord(validated.globals.globalStore);
  return globalStore?.agentStorageCatalog;
}

function parseUpstreamMemoRecords(
  value: unknown,
  now: number,
): Array<{
  key: string;
  value: { title: string; description: string; content: string; updatedAt: number };
  updatedAt: number;
}> {
  const source = plainRecord(value);
  if (!source) return [];
  return Object.entries(source).map(([title, raw]) => {
    const record = plainRecord(raw);
    const parsed = {
      title: typeof record?.title === "string" ? record.title : title,
      description: typeof record?.description === "string" ? record.description : "",
      content: typeof record?.content === "string" ? record.content : "",
      updatedAt:
        typeof record?.updatedAt === "number" && Number.isSafeInteger(record.updatedAt)
          ? record.updatedAt
          : now,
    };
    if (
      !parsed.title.trim() ||
      parsed.title.length > 160 ||
      parsed.description.length > 500 ||
      parsed.content.length > 20_000
    ) {
      throw domainError("INVALID_CONFIGURATION", `上游归档备忘录 ${title} 格式无效`);
    }
    return {
      key: `memo:${encodeURIComponent(parsed.title)}`,
      value: parsed,
      updatedAt: parsed.updatedAt,
    };
  });
}

async function restoreUpstreamArchiveGlobals(
  database: WebAssistDatabase,
  settings: {
    getSnapshot(): Promise<SettingsSnapshot>;
    replaceSnapshot(value: SettingsSnapshot): Promise<SettingsSnapshot>;
  },
  globals: Record<string, unknown>,
): Promise<string[]> {
  const chatSettings = plainRecord(globals.settings) ?? {};
  const siteData = plainRecord(globals.siteData) ?? {};
  const currentSettings = await settings.getSnapshot();
  const restored = applyServerConfigPayloadReport(currentSettings, {
    app: "web-assist",
    chatSettings,
    siteData,
  });
  const restoredSettings = restored.settings;
  const now = Date.now();
  const globalStore = plainRecord(globals.globalStore);
  const globalEntries = Object.entries(globalStore ?? {}).map(([key, value]) => {
    if (!/^[a-zA-Z0-9_.:-]{1,200}$/u.test(key) || key.startsWith("agent-home:")) {
      throw domainError("INVALID_CONFIGURATION", `上游归档全局键名无效：${key}`);
    }
    return { key, value, updatedAt: now };
  });
  const memoEntries = parseUpstreamMemoRecords(globals.memo, now);
  const archivedSharedStore =
    globals.sharedStore === undefined ? undefined : parseSharedStoreSnapshot(globals.sharedStore);
  const sharedStore =
    archivedSharedStore === undefined && memoEntries.length === 0
      ? undefined
      : mergeLegacyMemoRows(archivedSharedStore, memoEntries);
  await database.transaction("rw", database.globalState, async () => {
    const existing = await database.globalState.toArray();
    await database.globalState.bulkDelete(
      existing
        .filter(({ key }) => key.startsWith("memo:") || !key.startsWith("agent-home:"))
        .map(({ key }) => key),
    );
    await database.globalState.bulkPut([
      ...globalEntries,
      ...(sharedStore === undefined
        ? []
        : [{ key: SHARED_STORE_DATABASE_KEY, value: sharedStore, updatedAt: now }]),
    ]);
  });
  await settings.replaceSnapshot(restoredSettings);
  return restored.skipped;
}

export async function createExtensionArchive(
  database: WebAssistDatabase,
  settings: SettingsSnapshot,
  device: ArchiveDevice = { id: `device_${randomHex(16)}`, name: `${PRODUCT_NAME} Browser` },
  createdAt = Date.now(),
  options: {
    agentStorage?: AgentStorageService;
    fileSystem?: FileSystemService;
    runtimeState?: ExtensionArchiveRuntimeState;
  } = {},
): Promise<ExtensionArchiveBundle> {
  const backup = await createPortableBackup(database, settings, createdAt);
  const chunks = new Map<string, string>();
  const grouping = conversationByOrigin(backup);
  const groups = grouping.groups;
  const pageAnnotations = await database.pageAnnotations.toArray();
  for (const annotation of pageAnnotations) {
    const origin = originOf(annotation.pageKey);
    if (origin && !groups.has(origin)) groups.set(origin, []);
  }
  for (const anchor of backup.records.researchAnchors) {
    const origin = originOf(anchor.pageKey);
    if (origin && !groups.has(origin)) groups.set(origin, []);
  }
  for (const resource of backup.records.pageSourceResources) {
    const origin = originOf(resource.url);
    if (origin && !groups.has(origin)) groups.set(origin, []);
  }
  for (const memory of backup.records.memories) {
    const origin = memory.scope === "site" ? originOf(memory.site) : undefined;
    if (origin && !groups.has(origin)) groups.set(origin, []);
  }
  const fileSystem = options.fileSystem;
  if (fileSystem) {
    for (const origin of await fileSystem.archiveOrigins()) {
      if (!groups.has(origin)) groups.set(origin, []);
    }
  }
  const localStorageFiles = (await database.globalState.toArray())
    .filter((entry) => entry.key.startsWith("agent-home:default:"))
    .map((entry) => entry.value)
    .filter(
      (
        value,
      ): value is {
        path: string;
        content: string;
        contentType: "text/plain" | "application/json";
      } =>
        Boolean(
          value &&
            typeof value === "object" &&
            !Array.isArray(value) &&
            typeof (value as { path?: unknown }).path === "string" &&
            typeof (value as { content?: unknown }).content === "string" &&
            ((value as { contentType?: unknown }).contentType === "text/plain" ||
              (value as { contentType?: unknown }).contentType === "application/json"),
        ),
    );
  const storageFiles: AgentStorageCatalogFile[] = [];
  const storageLimitations: string[] = [];
  if (options.agentStorage) {
    for (const provider of ["default", "drive", "server"] as const) {
      try {
        storageFiles.push(...(await options.agentStorage.exportCatalog(provider)).files);
      } catch (error) {
        if (provider === "default") throw error;
        // A configured provider is part of the selected archive scope. Only a
        // typed/explicit unavailable or unsupported provider may be recorded as
        // a coverage limitation; auth, corruption, quota and transport errors
        // must fail the backup instead of silently producing a partial archive.
        if (!isUnavailableProviderError(error)) throw error;
        storageLimitations.push(
          `Agent Home provider ${provider} 未能导出：${error instanceof Error ? error.message : "provider unavailable"}`,
        );
      }
    }
  } else {
    storageFiles.push(
      ...localStorageFiles.map((file) => ({ provider: "default" as const, ...file })),
    );
  }
  const blobsByHash = new Map(backup.records.artifactBlobs.map((blob) => [blob.sha256, blob.data]));
  const artifacts = new Map(
    backup.records.artifacts.map((artifact) => [
      artifact.id,
      {
        name: artifact.name,
        mimeType: artifact.mimeType,
        size: artifact.size,
        kind: artifact.kind,
        data: blobsByHash.get(artifact.sha256),
      },
    ]),
  );
  const pageAutomations = options.runtimeState?.loadPageAutomations
    ? normalizeArchiveRuntimeList(
        await options.runtimeState.loadPageAutomations(),
        PageAutomationRuleInputSchema,
        "页面自动化规则",
      )
    : undefined;
  const lifecycleHooks = options.runtimeState?.loadLifecycleHooks
    ? normalizeArchiveRuntimeList(
        await options.runtimeState.loadLifecycleHooks(),
        LifecycleHookInputSchema,
        "生命周期 Hook",
      )
    : undefined;
  const upstreamConfig = buildServerConfigPayload(backup.settings);
  const sharedStoreRow = await database.globalState.get(SHARED_STORE_DATABASE_KEY);
  const sharedStore = parseSharedStoreSnapshot(sharedStoreRow?.value);
  const privateGlobalStore = {
    portableBackup: backup,
    ...(storageFiles.length > 0
      ? { agentStorageCatalog: { version: 1, files: storageFiles } }
      : {}),
  };
  const globals = await createArchivePart(
    {
      // Archive v5 uses the userscript's flat settings/siteData contract. Keep
      // the complete extension backup in a private nested field so an
      // extension-to-extension restore remains lossless.
      settings: upstreamConfig.chatSettings,
      siteData: upstreamConfig.siteData,
      sharedStore,
      globalStore: privateGlobalStore,
      ...(pageAutomations === undefined ? {} : { pageAutomations }),
      ...(lifecycleHooks === undefined ? {} : { lifecycleHooks }),
    },
    chunks,
    { maxBytes: ARCHIVE_GLOBAL_MAX_BYTES, maxChunks: ARCHIVE_HISTORY_MAX_CHUNKS },
  );
  const sites: ArchiveManifest["sites"] = [];
  for (const [origin, conversations] of groups) {
    const siteData = siteDataFor(
      origin,
      conversations,
      backup,
      pageAnnotations
        .filter((annotation) => !annotation.tombstone)
        .filter((annotation) => originOf(annotation.pageKey) === origin),
      artifacts,
    );
    const allCounts = archiveSiteCounts(siteData as Parameters<typeof archiveSiteCounts>[0]);
    const { translations: _translations, ...counts } = allCounts;
    const data = await createArchivePart(siteData, chunks, {
      maxBytes: ARCHIVE_HISTORY_MAX_BYTES,
      maxChunks: ARCHIVE_HISTORY_MAX_CHUNKS,
    });
    const revision = (await archiveHash(JSON.stringify({ origin, data }))).slice(0, 32);
    sites.push({
      origin,
      revision,
      updatedAt: createdAt,
      data,
      counts,
      history: createArchiveHistoryIndex(
        origin,
        siteData as Parameters<typeof createArchiveHistoryIndex>[1],
      ),
      ...(fileSystem === undefined
        ? {}
        : await (async () => {
            const archive = await fileSystem.exportArchive({ origins: [origin] });
            if (archive.catalog.entries.length === 0) return {};
            return {
              fileSystem: {
                catalog: await createArchivePart(archive.catalog, chunks, {
                  maxBytes: ARCHIVE_CATALOG_MAX_BYTES,
                  maxChunks: ARCHIVE_HISTORY_MAX_CHUNKS,
                }),
                contents: await Promise.all(
                  archive.contents.map((payload) =>
                    createArchivePart(payload, chunks, {
                      maxBytes: 2 * 1024 * 1024,
                      maxChunks: ARCHIVE_HISTORY_MAX_CHUNKS,
                    }),
                  ),
                ),
              },
            };
          })()),
    });
  }
  const coverageLimitations = [
    ...storageLimitations,
    "扩展导出不会写入 Provider、Search、Server 或 OAuth 凭据；恢复后需重新配置或显式导入受保护凭据",
  ];
  if (grouping.unassignedConversationIds.length > 0) {
    coverageLimitations.push(
      `${grouping.unassignedConversationIds.length} 个会话没有可识别页面来源，未归入站点归档`,
    );
  }
  if (grouping.ambiguousConversationIds.length > 0) {
    coverageLimitations.push(
      `${grouping.ambiguousConversationIds.length} 个会话关联多个页面来源，未归入站点归档`,
    );
  }
  const knownOrigins = [...groups.keys()].sort();
  const manifest = ArchiveManifestSchema.parse({
    app: "web-assist-archive",
    version: 5,
    id: `snapshot_${randomHex(16)}`,
    createdAt,
    device,
    globals,
    sites,
    coverage: { knownOrigins, missingOrigins: [], limitations: coverageLimitations },
  });
  return { manifest, chunks };
}

function isUnavailableProviderError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; message?: unknown };
  const code = typeof record.code === "string" ? record.code : "";
  const message = typeof record.message === "string" ? record.message : "";
  return (
    /(?:^|_)(?:UNAVAILABLE|UNSUPPORTED)(?:$|_)/u.test(code) ||
    /STORAGE_PROVIDER_(?:UNAVAILABLE|UNSUPPORTED)/iu.test(message) ||
    (code === "INVALID_CONFIGURATION" &&
      /^(?:Google Client ID is not configured|Google Drive is not connected|Agent Storage Drive provider is unavailable)$/u.test(
        message,
      )) ||
    message === "Server 地址未配置"
  );
}

async function restoreExtensionArchiveUnlocked(
  database: WebAssistDatabase,
  settings: {
    getSnapshot(): Promise<SettingsSnapshot>;
    replaceSnapshot(value: SettingsSnapshot): Promise<SettingsSnapshot>;
  },
  validated: ValidatedExtensionArchive,
  options: {
    agentStorage?: AgentStorageService;
    fileSystem?: FileSystemService;
    runtimeState?: ExtensionArchiveRuntimeState;
  } = {},
  agentStorageRollback?: AgentStorageImportRollbackSnapshot,
): Promise<ArchiveRestoreResult> {
  const skipped: string[] = [];
  const runtimeState = options.runtimeState;
  const restoredPageAutomations =
    validated.globals.pageAutomations === undefined
      ? undefined
      : normalizeArchiveRuntimeList(
          validated.globals.pageAutomations,
          PageAutomationRuleInputSchema,
          "页面自动化规则",
        );
  // Archives are untrusted data. Hooks contain executable source, including callable
  // scripts; overwrite confirmation must never grant permission to install that code.
  if (validated.globals.lifecycleHooks !== undefined) skipped.push("lifecycleHooks");
  const globalStore = validated.globals.globalStore;
  const portable =
    globalStore && typeof globalStore === "object" && !Array.isArray(globalStore)
      ? (globalStore as Record<string, unknown>).portableBackup
      : undefined;
  let agentStorageCatalog = validated.agentStorage;
  if (portable) {
    const restored = PortableBackupSchema.parse(portable);
    const current = await settings.getSnapshot();
    const report = applyServerConfigPayloadReport(
      current,
      buildServerConfigPayload(restored.settings),
    );
    skipped.push(...report.skipped);
    // 内嵌原生备份也属于不可信归档；不能借另一条格式恢复可执行脚本。
    if (restored.records.skills.length > 0) skipped.push("skills");
    restored.records.skills = await database.skills.toArray();
    restored.settings = {
      ...restored.settings,
      providers: report.settings.providers,
      extensions: {
        ...restored.settings.extensions,
        globalToolsRaw: current.extensions.globalToolsRaw,
        siteToolsRaw: current.extensions.siteToolsRaw,
      },
      agent: {
        ...restored.settings.agent,
        executionMode: current.agent.executionMode,
        fullAccessEnabled: current.agent.fullAccessEnabled,
      },
    };
    await restorePortableBackupUnlocked(database, restored);
    await settings.replaceSnapshot(restored.settings);
    if (agentStorageCatalog === undefined) {
      const embedded = plainRecord(globalStore)?.agentStorageCatalog;
      if (embedded !== undefined) agentStorageCatalog = embedded;
    }
  } else {
    skipped.push(
      ...(await restoreUpstreamArchiveGlobals(
        database,
        settings,
        validated.globals as unknown as Record<string, unknown>,
      )),
    );
    await importSiteConversations(database, validated.sites);
  }
  if (restoredPageAutomations !== undefined && runtimeState?.savePageAutomations) {
    await runtimeState.savePageAutomations(restoredPageAutomations);
  }
  const fileSystemSites = validated.sites.filter((site) => site.fileSystem !== undefined);
  if (fileSystemSites.length > 0 && !options.fileSystem) {
    throw domainError(
      "INVALID_CONFIGURATION",
      "此归档包含 FileSystem 文件，需要初始化扩展 FileSystem 后恢复",
    );
  }
  if (options.fileSystem) {
    for (const site of fileSystemSites) {
      await options.fileSystem.importArchive({
        catalog: site.fileSystem?.catalog,
        contents: site.fileSystem?.contents,
      } as FileSystemArchive);
    }
  }
  if (agentStorageCatalog !== undefined) {
    if (options.agentStorage) {
      await options.agentStorage.importCatalog(agentStorageCatalog, agentStorageRollback);
    } else {
      const files = parseAgentStorageCatalog(agentStorageCatalog);
      if (files.some((file) => file.provider !== "default")) {
        throw domainError(
          "INVALID_CONFIGURATION",
          "此归档包含远端 Agent Home 文件，需要连接对应 provider 后恢复",
        );
      }
      await restoreLocalAgentStorageCatalog(database, files);
    }
  }
  const restoredAnnotations = (
    await Promise.all(
      validated.sites.map(async ({ data }) =>
        activeAnnotationsForSite(data as unknown as Record<string, unknown>, data.origin),
      ),
    )
  ).flat();
  if (validated.manifest.version >= 2 || restoredAnnotations.length > 0) {
    await database.transaction(
      "rw",
      database.annotations,
      database.pageAnnotations,
      database.annotationOperations,
      async () => {
        await database.annotations.clear();
        await database.pageAnnotations.clear();
        await database.annotationOperations.clear();
        await database.pageAnnotations.bulkPut(restoredAnnotations);
      },
    );
  }
  return { restored: true, skipped };
}

export function restoreExtensionArchive(
  database: WebAssistDatabase,
  settings: {
    getSnapshot(): Promise<SettingsSnapshot>;
    replaceSnapshot(value: SettingsSnapshot): Promise<SettingsSnapshot>;
  },
  bundle: ExtensionArchiveBundle,
  options: {
    agentStorage?: AgentStorageService;
    fileSystem?: FileSystemService;
    runtimeState?: ExtensionArchiveRuntimeState;
  } = {},
): Promise<ArchiveRestoreResult> {
  return withRestoreLock(database, async () => {
    const validated = await validateArchiveBundle(bundle.manifest, async (hash) =>
      bundle.chunks.get(hash),
    );
    const previousSettings = await settings.getSnapshot();
    const previousDatabase = await createPortableBackup(database, previousSettings);
    const previousPageAutomations = options.runtimeState?.loadPageAutomations
      ? await options.runtimeState.loadPageAutomations()
      : undefined;
    const previousFileSystem = await captureFileSystemRollback(
      database,
      options.fileSystem,
      validated,
    );
    const incomingAgentStorage = agentStorageCatalogForArchive(validated);
    const previousAgentStorage =
      incomingAgentStorage === undefined || options.agentStorage === undefined
        ? undefined
        : await options.agentStorage.captureImportRollback(incomingAgentStorage);
    const archiveRollback: ExtensionArchiveRollbackSnapshot = {
      ...(previousPageAutomations === undefined
        ? {}
        : { pageAutomations: previousPageAutomations }),
      ...(previousFileSystem === undefined ? {} : { fileSystem: previousFileSystem }),
      ...(previousAgentStorage === undefined ? {} : { agentStorage: previousAgentStorage }),
    };
    await claimRestoreSnapshot(database, {
      settings: previousSettings,
      backup: previousDatabase,
      kind: "archive",
      ...(Object.keys(archiveRollback).length === 0 ? {} : { archiveRollback }),
    });
    try {
      await database.restoreSnapshots.update("pending", { phase: "applying" });
      const result = await restoreExtensionArchiveUnlocked(
        database,
        settings,
        validated,
        options,
        previousAgentStorage,
      );
      await database.restoreSnapshots.delete("pending");
      return result;
    } catch (error) {
      try {
        await restorePortableBackupUnlocked(database, previousDatabase, { allowActiveRuns: true });
        await settings.replaceSnapshot(previousSettings);
        if (Object.keys(archiveRollback).length > 0) {
          await restoreExtensionArchiveSideEffects(database, archiveRollback, options);
        }
        await runRollbackContinuation(error);
        await database.restoreSnapshots.delete("pending");
      } catch {
        await database.restoreSnapshots
          .update("pending", { phase: "rollback_pending" })
          .catch(() => undefined);
        throw domainError("UNCERTAIN_SIDE_EFFECT", "归档恢复失败且回滚未确认，恢复锁已保留");
      }
      throw error;
    }
  });
}

export function archiveBytes(bundle: ExtensionArchiveBundle): number {
  return [...bundle.chunks.values()].reduce(
    (total, chunk) => total + encoder.encode(chunk).byteLength,
    0,
  );
}
