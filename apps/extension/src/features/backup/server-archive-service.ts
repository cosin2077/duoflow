import { domainError, type SettingsSnapshot } from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import type { SettingsStore } from "../../platform/storage/settings";
import type { AgentStorageService } from "../agent/agent-storage";
import type { ServerClient } from "../server/client";
import { type ArchiveSummary, summarizeArchive } from "./archive";
import { downloadArchive, listArchiveSnapshots, uploadArchive } from "./archive-transfer";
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
  client: Pick<ServerClient, "json" | "getJson">,
  device?: ArchiveDevice,
  agentStorage?: AgentStorageService,
  runtimeState?: ExtensionArchiveRuntimeState,
): ServerArchiveService {
  const requireSettings = async (): Promise<SettingsSnapshot["services"]["server"]> => {
    const configured = (await settings.getSnapshot()).services.server;
    if (!configured.url.trim()) throw domainError("INVALID_CONFIGURATION", "Server 地址未配置");
    return configured;
  };
  return {
    async backup() {
      const serverSettings = await requireSettings();
      const bundle = await createExtensionArchive(
        database,
        await settings.getSnapshot(),
        device,
        Date.now(),
        {
          ...(agentStorage === undefined ? {} : { agentStorage }),
          ...(runtimeState === undefined ? {} : { runtimeState }),
        },
      );
      const adapter = createServerArchiveAdapter(client, serverSettings);
      const manifest = await uploadArchive(adapter, bundle.manifest, async (hash) =>
        bundle.chunks.get(hash),
      );
      return {
        id: manifest.id,
        sites: manifest.sites.length,
        bytes: [...bundle.chunks.values()].reduce(
          (total, chunk) => total + new TextEncoder().encode(chunk).byteLength,
          0,
        ),
      };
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
      const bundle = await downloadArchive(createServerArchiveAdapter(client, serverSettings), id);
      await restoreExtensionArchive(database, settings, bundle, {
        ...(agentStorage === undefined ? {} : { agentStorage }),
        ...(runtimeState === undefined ? {} : { runtimeState }),
      });
      return { restored: true };
    },
  };
}
