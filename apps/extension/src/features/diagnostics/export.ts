import type { SettingsSnapshot } from "@duoflow/contracts";
import { parseAnySearchKeys } from "../search/anysearch";
import { searchEndpoint, searchKey } from "../search/config";

const REDACTED = "[REDACTED]";
const TRUNCATED = "[TRUNCATED]";
const MAX_STRING_LENGTH = 4_096;
const SECRET_KEY = /(api[-_]?key|authorization|cookie|password|secret|token|stack)/i;
const LOCAL_PATH_KEY = /^(?:cwd|home|path|root|directory|filePath)$/i;
// 旧版只列了 /Users|/home|/private|/var|/tmp|/opt|/etc，/root、/srv、/mnt、/data、~/... 会原样外泄。
// 仍按「已知根前缀」放行而不吞掉任意 /a/b：否则 https://host/path 这类 URL 也会被截断。
const LOCAL_PATH =
  /(?:~\/[^\s"'<>]+|\/(?:Users|home|root|srv|mnt|media|data|private|var|tmp|opt|etc|usr|proc|snap)\/[^\s"'<>]+|[A-Za-z]:\\[^\s"'<>]+)/g;

export interface DiagnosticInput {
  settings: SettingsSnapshot;
  extensionVersion: string;
  platform: string;
  runtime: Record<string, unknown>;
  build?: Record<string, unknown>;
}

export interface DiagnosticReport {
  format: "duoflow-diagnostics";
  version: 1;
  createdAt: number;
  extensionVersion: string;
  platform: string;
  settings: DiagnosticSettings;
  runtime: Record<string, unknown>;
  build?: Record<string, unknown>;
}

interface DiagnosticSettings {
  providers: {
    activeProfileId?: string;
    profiles: Array<
      Pick<
        SettingsSnapshot["providers"]["profiles"][number],
        | "id"
        | "name"
        | "kind"
        | "model"
        | "translationModel"
        | "visionModel"
        | "contextWindow"
        | "maxTurns"
      > & { endpointConfigured: boolean }
    >;
  };
  permissions: Record<keyof SettingsSnapshot["permissions"], { enabled: boolean }>;
  capabilities: SettingsSnapshot["capabilities"];
  shortcuts: Pick<
    SettingsSnapshot["shortcuts"],
    | "panel"
    | "translate"
    | "highlight"
    | "note"
    | "screenshot"
    | "screenshotMode"
    | "highlightEngine"
    | "highlightColor"
    | "noteColor"
  >;
  extensions: {
    systemPromptConfigured: boolean;
    sitePromptCount: number;
    globalToolsConfigured: boolean;
    siteToolsCount: number;
    globalMemoryConfigured: boolean;
    siteMemoryCount: number;
  };
  services: {
    search: { configured: boolean };
    server: { configured: boolean; authMode: SettingsSnapshot["services"]["server"]["authMode"] };
    companion: { hostName: string };
    drive: { configured: boolean; autoBackup: boolean };
  };
  pageLayout: SettingsSnapshot["pageLayout"];
  agent: SettingsSnapshot["agent"];
}

function collectSecrets(settings: SettingsSnapshot): string[] {
  const { server } = settings.services;
  return [
    ...settings.providers.profiles.flatMap((profile) => [
      ...(profile.apiKey ? [profile.apiKey] : []),
      ...Object.values(profile.customHeaders ?? {}),
    ]),
    ...Object.values(settings.providers.siteOverrides).flatMap((override) =>
      override.apiKey ? [override.apiKey] : [],
    ),
    ...(settings.services.search.apiKey ? [settings.services.search.apiKey] : []),
    ...parseAnySearchKeys(settings.services.search.apiKeys?.anysearch).keys,
    ...(settings.services.search.provider === "anysearch"
      ? parseAnySearchKeys(settings.services.search.apiKey).keys
      : []),
    ...Object.values(settings.services.search.apiKeys ?? {}).filter((value): value is string =>
      Boolean(value),
    ),
    ...(settings.capabilities.visionStream?.duplexModel?.apiKey
      ? [settings.capabilities.visionStream.duplexModel.apiKey]
      : []),
    ...(server.username ? [server.username] : []),
    ...(server.password ? [server.password] : []),
    ...(server.token ? [server.token] : []),
  ];
}

function diagnosticSettings(settings: SettingsSnapshot): DiagnosticSettings {
  const profiles = settings.providers.profiles.map(
    ({
      id,
      name,
      kind,
      baseUrl,
      model,
      translationModel,
      visionModel,
      contextWindow,
      maxTurns,
    }) => ({
      id,
      name,
      kind,
      model,
      translationModel,
      visionModel,
      contextWindow,
      maxTurns,
      endpointConfigured: baseUrl.length > 0,
    }),
  );
  const permission = ({ enabled }: { enabled: boolean }) => ({ enabled });
  const { shortcuts, extensions, services } = settings;
  const sanitizedCapabilities: SettingsSnapshot["capabilities"] = settings.capabilities.visionStream
    ?.duplexModel
    ? {
        ...settings.capabilities,
        visionStream: {
          ...settings.capabilities.visionStream,
          duplexModel: {
            ...settings.capabilities.visionStream.duplexModel,
            apiKey: settings.capabilities.visionStream.duplexModel.apiKey ? REDACTED : "",
            baseUrl: settings.capabilities.visionStream.duplexModel.baseUrl ? REDACTED : "",
          },
        },
      }
    : settings.capabilities;
  return {
    providers: {
      profiles,
      ...(settings.providers.activeProfileId === undefined
        ? {}
        : { activeProfileId: settings.providers.activeProfileId }),
    },
    permissions: {
      remoteControl: permission(settings.permissions.remoteControl),
      browserControl: permission(settings.permissions.browserControl),
      pageSource: permission(settings.permissions.pageSource),
      enhancedControl: permission(settings.permissions.enhancedControl),
      pageExtensions: permission(settings.permissions.pageExtensions),
      companion: permission(settings.permissions.companion),
    },
    capabilities: sanitizedCapabilities,
    shortcuts: {
      panel: shortcuts.panel,
      translate: shortcuts.translate,
      highlight: shortcuts.highlight,
      note: shortcuts.note,
      screenshot: shortcuts.screenshot,
      screenshotMode: shortcuts.screenshotMode,
      highlightEngine: shortcuts.highlightEngine,
      highlightColor: shortcuts.highlightColor,
      noteColor: shortcuts.noteColor,
    },
    extensions: {
      systemPromptConfigured: extensions.systemPrompt.length > 0,
      sitePromptCount: Object.keys(extensions.sitePrompts).length,
      globalToolsConfigured: extensions.globalToolsRaw.length > 0,
      siteToolsCount: Object.keys(extensions.siteToolsRaw).length,
      globalMemoryConfigured: extensions.globalMemory.length > 0,
      siteMemoryCount: Object.keys(extensions.siteMemory).length,
    },
    services: {
      search: {
        configured:
          services.search.provider === "searxng"
            ? !!searchEndpoint(services.search)
            : !!searchKey(services.search).trim(),
      },
      server: {
        configured: services.server.url.length > 0,
        authMode: services.server.authMode,
      },
      // 原生消息主机名是用户环境的标识符，诊断包会公开贴到 issue。
      companion: { hostName: REDACTED },
      drive: {
        configured: services.drive.clientId.length > 0,
        autoBackup: services.drive.autoBackup,
      },
    },
    pageLayout: settings.pageLayout,
    agent: settings.agent,
  };
}

function redactString(value: string, secrets: string[]): string {
  let redacted = value;
  for (const secret of secrets) {
    if (secret.length > 0) redacted = redacted.replaceAll(secret, REDACTED);
  }
  redacted = redacted.replace(LOCAL_PATH, REDACTED);
  if (redacted.length > MAX_STRING_LENGTH) {
    return `${redacted.slice(0, MAX_STRING_LENGTH - TRUNCATED.length)}${TRUNCATED}`;
  }
  return redacted;
}

function redact(value: unknown, secrets: string[]): unknown {
  if (typeof value === "string") return redactString(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redact(item, secrets));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      SECRET_KEY.test(key) || LOCAL_PATH_KEY.test(key) ? REDACTED : redact(item, secrets),
    ]),
  );
}

export function createDiagnosticExport(input: DiagnosticInput): DiagnosticReport {
  const secrets = collectSecrets(input.settings);
  return {
    format: "duoflow-diagnostics",
    version: 1,
    createdAt: Date.now(),
    extensionVersion: input.extensionVersion,
    platform: input.platform,
    settings: diagnosticSettings(input.settings),
    runtime: redact(input.runtime, secrets) as Record<string, unknown>,
    ...(input.build ? { build: redact(input.build, secrets) as Record<string, unknown> } : {}),
  };
}
