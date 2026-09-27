import { domainError, type SettingsSnapshot } from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import type { SettingsStore } from "../../platform/storage/settings";
import type { AgentStorageService } from "../agent/agent-storage";
import type { FileSystemService } from "../agent/file-system";
import { requireServerCapabilities, type ServerClient } from "../server/client";
import { type ArchiveSummary, summarizeArchive } from "./archive";
import {
  downloadArchive,
  listArchiveSnapshots,
  serializeArchiveUpload,
  uploadArchiveAgainstLatest,
} from "./archive-transfer";
import {
  type ArchiveDevice,
  createExtensionArchive,
  type ExtensionArchiveRuntimeState,
  restoreExtensionArchive,
} from "./extension-archive";
import { createServerArchiveAdapter } from "./server-archive";

export interface ServerArchiveService {
  backup(): Promise<{ id: string; sites: number; bytes: number }>;
  list(): Promise<ArchiveSummary[]>;
  restore(id: string): Promise<{ restored: true }>;
}

export function createServerArchiveService(
  database: WebAssistDatabase,
  settings: Pick<SettingsStore, "getSnapshot" | "replaceSnapshot">,
  client: Pick<ServerClient, "json" | "getJson" | "health">,
  device?: ArchiveDevice,
  agentStorage?: AgentStorageService,
  fileSystem?: FileSystemService | (() => FileSystemService | undefined),
  runtimeState?: ExtensionArchiveRuntimeState,
): ServerArchiveService {
  const requireSettings = async (): Promise<SettingsSnapshot["services"]["server"]> => {
    const configured = (await settings.getSnapshot()).services.server;
    if (!configured.url.trim()) throw domainError("INVALID_CONFIGURATION", "Server 地址未配置");
    await requireServerCapabilities(client, configured, ["archive_v5"]);
    return configured;
  };
  const resolveFileSystem = () => (typeof fileSystem === "function" ? fileSystem() : fileSystem);
  return {
    async backup() {
      const serverSettings = await requireSettings();
      const adapter = createServerArchiveAdapter(client, serverSettings);
      return serializeArchiveUpload(`server:${serverSettings.url}`, async () => {
        const { bundle, manifest } = await uploadArchiveAgainstLatest(adapter, async () => {
          const activeFileSystem = resolveFileSystem();
          return createExtensionArchive(
            database,
            await settings.getSnapshot(),
            device,
            Date.now(),
            {
              ...(agentStorage === undefined ? {} : { agentStorage }),
              ...(activeFileSystem === undefined ? {} : { fileSystem: activeFileSystem }),
              ...(runtimeState === undefined ? {} : { runtimeState }),
            },
          );
        });
        return {
          id: manifest.id,
          sites: manifest.sites.length,
          bytes: [...bundle.chunks.values()].reduce(
            (total, chunk) => total + new TextEncoder().encode(chunk).byteLength,
            0,
          ),
        };
      });
    },
    async list() {
      const serverSettings = await requireSettings();
      const manifests = await listArchiveSnapshots(
        createServerArchiveAdapter(client, serverSettings),
      );
      return manifests.map(summarizeArchive);
    },
    async restore(id) {
      const serverSettings = await requireSettings();
      const activeFileSystem = resolveFileSystem();
      const bundle = await downloadArchive(createServerArchiveAdapter(client, serverSettings), id);
      await restoreExtensionArchive(database, settings, bundle, {
        ...(agentStorage === undefined ? {} : { agentStorage }),
        ...(activeFileSystem === undefined ? {} : { fileSystem: activeFileSystem }),
        ...(runtimeState === undefined ? {} : { runtimeState }),
      });
      return { restored: true };
    },
  };
}
