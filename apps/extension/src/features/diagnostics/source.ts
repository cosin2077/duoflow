import { type WebAssistDatabase, withTransientDatabase } from "../../platform/storage/database";
import { SettingsStore } from "../../platform/storage/settings";
import { createDiagnosticExport, type DiagnosticInput } from "./export";

export interface DiagnosticSource {
  exportDiagnostics(): Promise<{ fileName: string; bytes: number }>;
}

interface DiagnosticSourceDependencies {
  loadSettings(): Promise<DiagnosticInput["settings"]>;
  loadRuntime(): Promise<Record<string, unknown>>;
  getExtensionVersion(): string;
  getPlatform(): Promise<string>;
  getBuild?(): Promise<Record<string, unknown> | undefined>;
  download(data: Uint8Array<ArrayBuffer>, fileName: string): void;
}

export function createDiagnosticSource(
  dependencies: DiagnosticSourceDependencies,
): DiagnosticSource {
  return {
    async exportDiagnostics() {
      const [settings, runtime, platform, build] = await Promise.all([
        dependencies.loadSettings(),
        dependencies.loadRuntime(),
        dependencies.getPlatform(),
        dependencies.getBuild?.() ?? Promise.resolve(undefined),
      ]);
      const report = createDiagnosticExport({
        settings,
        runtime,
        platform,
        extensionVersion: dependencies.getExtensionVersion(),
        ...(build ? { build } : {}),
      });
      const data = new TextEncoder().encode(JSON.stringify(report, null, 2));
      const fileName = "web-assist-diagnostics.json";
      dependencies.download(data, fileName);
      return { fileName, bytes: data.byteLength };
    },
  };
}

export function createChromeDiagnosticSource(
  database?: WebAssistDatabase,
  settings = new SettingsStore(),
): DiagnosticSource {
  const readCounts = async (db: WebAssistDatabase) => {
    const [runs, runEvents, conversations, messages, toolCalls, artifacts] = await Promise.all([
      db.runs.count(),
      db.runEvents.count(),
      db.conversations.count(),
      db.messages.count(),
      db.toolCalls.count(),
      db.artifacts.count(),
    ]);
    return { counts: { runs, runEvents, conversations, messages, toolCalls, artifacts } };
  };
  return createDiagnosticSource({
    loadSettings: () => settings.getSnapshot(),
    loadRuntime: () =>
      database ? readCounts(database) : withTransientDatabase((db) => readCounts(db)),
    getExtensionVersion: () => chrome.runtime.getManifest().version,
    async getPlatform() {
      const platform = await chrome.runtime.getPlatformInfo();
      return `${platform.os}/${platform.arch}`;
    },
    async getBuild() {
      try {
        const response = await fetch(chrome.runtime.getURL("build-info.json"));
        return response.ok ? ((await response.json()) as Record<string, unknown>) : undefined;
      } catch {
        return undefined;
      }
    },
    download(data, fileName) {
      const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      anchor.click();
      // click() 只是派发事件，同步 revoke 会让部分环境取消下载；延后一拍再释放。
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    },
  });
}
