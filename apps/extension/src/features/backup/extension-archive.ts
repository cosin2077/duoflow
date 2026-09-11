import {
  type CanonicalMessage,
  type Conversation,
  domainError,
  type SettingsSnapshot,
} from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import {
  type ArchiveManifest,
  ArchiveManifestSchema,
  archiveHash,
  archiveSiteCounts,
  createArchivePart,
  validateArchiveBundle,
} from "./archive";
import { createPortableBackup } from "./export";
import { restorePortableBackupAndSettings } from "./import";
import type { PortableBackup } from "./types";
import { PortableBackupSchema } from "./types";

const encoder = new TextEncoder();

export interface ExtensionArchiveBundle {
  manifest: ArchiveManifest;
  chunks: Map<string, string>;
}

export interface ArchiveDevice {
  id: string;
  name: string;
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

function conversationByOrigin(
  backup: PortableBackup,
): Map<string, Array<{ conversation: Conversation; messages: CanonicalMessage[] }>> {
  const originByConversation = new Map<string, string>();
  for (const run of backup.records.runs) {
    const origin = originOf(run.target?.url);
    if (origin) originByConversation.set(run.conversationId, origin);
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
  for (const conversation of backup.records.conversations) {
    const origin = originByConversation.get(conversation.id);
    if (!origin) continue;
    const group = groups.get(origin) ?? [];
    group.push({ conversation, messages: messages.get(conversation.id) ?? [] });
    groups.set(origin, group);
  }
  return groups;
}

function siteDataFor(
  origin: string,
  conversations: Array<{ conversation: Conversation; messages: CanonicalMessage[] }>,
  backup: PortableBackup,
): Record<string, unknown> {
  const conversationIds = new Set(conversations.map(({ conversation }) => conversation.id));
  return {
    origin,
    convData: {
      currentId: conversations.at(-1)?.conversation.id ?? null,
      conversations: Object.fromEntries(
        conversations.map(({ conversation, messages }) => [
          conversation.id,
          {
            ...conversation,
            messages: messages.map((message) => ({
              ...message,
              attachments: [...new Set([...message.artifactIds, ...message.modelArtifactIds])],
            })),
          },
        ]),
      ),
    },
    inlineConversations: [],
    runtimeTasks: backup.records.runtimeTasks
      .filter(
        (task) => task.conversationId !== undefined && conversationIds.has(task.conversationId),
      )
      .map((task) => ({ taskId: task.id, host: origin })),
    annotations: JSON.stringify(
      backup.records.annotations.filter((annotation) => originOf(annotation.pageKey) === origin),
    ),
  };
}

export async function createExtensionArchive(
  database: WebAssistDatabase,
  settings: SettingsSnapshot,
  device: ArchiveDevice = { id: `device_${randomHex(16)}`, name: "Web Assist Browser" },
  createdAt = Date.now(),
): Promise<ExtensionArchiveBundle> {
  const backup = await createPortableBackup(database, settings, createdAt);
  const chunks = new Map<string, string>();
  const groups = conversationByOrigin(backup);
  const globals = await createArchivePart(
    {
      settings: backup.settings,
      siteData: Object.fromEntries([...groups.keys()].map((origin) => [origin, { origin }])),
      globalStore: { portableBackup: backup },
    },
    chunks,
  );
  const sites: ArchiveManifest["sites"] = [];
  for (const [origin, conversations] of groups) {
    const siteData = siteDataFor(origin, conversations, backup);
    const counts = archiveSiteCounts(siteData as Parameters<typeof archiveSiteCounts>[0]);
    const data = await createArchivePart(siteData, chunks);
    const revision = (await archiveHash(JSON.stringify({ origin, data }))).slice(0, 32);
    sites.push({
      origin,
      revision,
      updatedAt: createdAt,
      data,
      counts,
    });
  }
  const knownOrigins = [...groups.keys()].sort();
  const manifest = ArchiveManifestSchema.parse({
    app: "web-assist-archive",
    version: 1,
    id: `snapshot_${randomHex(16)}`,
    createdAt,
    device,
    globals,
    sites,
    coverage: { knownOrigins, missingOrigins: [], limitations: [] },
  });
  return { manifest, chunks };
}

export async function restoreExtensionArchive(
  database: WebAssistDatabase,
  settings: {
    getSnapshot(): Promise<SettingsSnapshot>;
    replaceSnapshot(value: SettingsSnapshot): Promise<SettingsSnapshot>;
  },
  bundle: ExtensionArchiveBundle,
): Promise<void> {
  const validated = await validateArchiveBundle(bundle.manifest, async (hash) =>
    bundle.chunks.get(hash),
  );
  const globalStore = validated.globals.globalStore;
  const portable =
    globalStore && typeof globalStore === "object" && !Array.isArray(globalStore)
      ? (globalStore as Record<string, unknown>).portableBackup
      : undefined;
  if (!portable)
    throw domainError("INVALID_CONFIGURATION", "Archive does not contain extension records");
  await restorePortableBackupAndSettings(database, settings, PortableBackupSchema.parse(portable));
}

export function archiveBytes(bundle: ExtensionArchiveBundle): number {
  return [...bundle.chunks.values()].reduce(
    (total, chunk) => total + encoder.encode(chunk).byteLength,
    0,
  );
}
