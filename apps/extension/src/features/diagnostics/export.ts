import type { SettingsSnapshot } from "@web-assist/contracts";

const REDACTED = "[REDACTED]";
const TRUNCATED = "[TRUNCATED]";
const MAX_STRING_LENGTH = 4_096;
const SECRET_KEY = /(api[-_]?key|authorization|cookie|password|secret|token|stack)/i;
const LOCAL_PATH_KEY = /^(?:cwd|home|path|root|directory|filePath)$/i;
const LOCAL_PATH =
  /(?:\/(?:Users|home|private|var|tmp|opt|etc)\/[^\s"'<>]+|[A-Za-z]:\\[^\s"'<>]+)/g;

export interface DiagnosticInput {
  settings: SettingsSnapshot;
  extensionVersion: string;
  platform: string;
  runtime: Record<string, unknown>;
}

export interface DiagnosticReport {
  format: "web-assist-diagnostics";
  version: 1;
  createdAt: number;
  extensionVersion: string;
  platform: string;
  settings: Omit<SettingsSnapshot, "providers"> & {
    providers: Omit<SettingsSnapshot["providers"], "profiles"> & {
      profiles: Array<
        Omit<SettingsSnapshot["providers"]["profiles"][number], "apiKey" | "customHeaders">
      >;
    };
  };
  runtime: Record<string, unknown>;
}

function collectSecrets(settings: SettingsSnapshot): string[] {
  return [
    ...settings.providers.profiles.flatMap((profile) => [
      ...(profile.apiKey ? [profile.apiKey] : []),
      ...Object.values(profile.customHeaders ?? {}),
    ]),
    ...(settings.services.search.apiKey ? [settings.services.search.apiKey] : []),
  ];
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
  const profiles = input.settings.providers.profiles.map(
    ({ apiKey: _, customHeaders: __, ...profile }) => profile,
  );
  return {
    format: "web-assist-diagnostics",
    version: 1,
    createdAt: Date.now(),
    extensionVersion: input.extensionVersion,
    platform: input.platform,
    settings: {
      ...input.settings,
      providers: { ...input.settings.providers, profiles },
      services: {
        ...input.settings.services,
        search: { apiKey: "" },
      },
    },
    runtime: redact(input.runtime, secrets) as Record<string, unknown>,
  };
}
