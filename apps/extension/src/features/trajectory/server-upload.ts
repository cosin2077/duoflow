import type { SettingsSnapshot } from "@duoflow/contracts";
import { DUOFLOW_VERSION } from "../../version";
import type { ServerClient } from "../server/client";
import { buildTrajectoryReport, type TrajectoryReport } from "./analysis";
import {
  isServerTrajectoryUploadActive,
  type TrajectoryRecorder,
  type TrajectoryRunFinalizedEvent,
  type TrajectorySnapshot,
} from "./recorder";

export const TRAJECTORY_SERVER_UPLOAD_TIMEOUT_MS = 20_000;
export const MAX_INLINE_DATA_URI_CHARS = 1024;
const DATA_URI_PATTERN =
  /data:([a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+);base64,([A-Za-z0-9+/=\s]{256,})/gu;

export interface ServerTrajectoryUploadPayload extends TrajectoryReport {
  meta: {
    runId: string;
    traceId: string;
    conversationId: string;
    title: string;
    origin: string;
    extensionVersion: string;
    clientName?: string;
  };
}

export type ServerTrajectoryUploadResult =
  | { uploaded: true; response: unknown }
  | { uploaded: false; reason: "disabled" | "empty" | "error"; error?: unknown };

function collectSettingsSecrets(settings: SettingsSnapshot): string[] {
  const candidates: string[] = [];
  for (const profile of settings.providers.profiles) {
    if (profile.apiKey?.trim()) candidates.push(profile.apiKey.trim());
    for (const headerValue of Object.values(profile.customHeaders ?? {})) {
      if (headerValue.trim()) candidates.push(headerValue.trim());
    }
  }
  if (settings.services.server.token.trim()) candidates.push(settings.services.server.token.trim());
  if (settings.services.server.password.trim()) {
    candidates.push(settings.services.server.password.trim());
  }
  if (settings.services.search.apiKey.trim()) {
    candidates.push(settings.services.search.apiKey.trim());
  }
  return [...new Set(candidates)].filter((value) => value.length >= 6);
}

function sanitizeString(value: string, secrets: readonly string[]): string {
  let result = value;
  if (result.length > MAX_INLINE_DATA_URI_CHARS && result.includes("data:")) {
    result = result.replace(DATA_URI_PATTERN, (match, mime: string, base64: string) => {
      if (match.length <= MAX_INLINE_DATA_URI_CHARS) return match;
      const approxKb = Math.max(1, Math.round((base64.length * 3) / 4 / 1024));
      return `[omitted data URI: ${mime}, ~${approxKb} KB]`;
    });
  }
  for (const secret of secrets) {
    if (result.includes(secret)) {
      result = result.split(secret).join("[REDACTED]");
    }
  }
  return result;
}

export function sanitizeTrajectoryForServerUpload<T>(
  value: T,
  secrets: readonly string[] = [],
  depth = 0,
): T {
  if (depth > 32 || value === null || value === undefined) return value;
  if (typeof value === "string") return sanitizeString(value, secrets) as T;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeTrajectoryForServerUpload(item, secrets, depth + 1)) as T;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      out[key] = sanitizeTrajectoryForServerUpload(child, secrets, depth + 1);
    }
    return out as T;
  }
  return value;
}

export function buildServerTrajectoryPayload(input: {
  snapshot: TrajectorySnapshot;
  event: TrajectoryRunFinalizedEvent;
  settings: SettingsSnapshot;
  extensionVersion?: string;
}): ServerTrajectoryUploadPayload | null {
  const report = buildTrajectoryReport(input.snapshot);
  const matchedRuns = report.runs.filter((run) => run.runId === input.event.runId);
  const runs = matchedRuns.length > 0 ? matchedRuns : report.runs;
  if (runs.length === 0) return null;

  const taskOutcome = matchedRuns[0]?.taskOutcome ?? report.taskOutcome;
  const secrets = collectSettingsSecrets(input.settings);
  const sanitizedReport = sanitizeTrajectoryForServerUpload<TrajectoryReport>(
    {
      format: report.format,
      version: report.version,
      taskOutcome,
      runs,
    },
    secrets,
  );
  const clientName = input.settings.permissions.remoteControl.clientName.trim();
  const title = sanitizeString(input.snapshot.manifest.title || "", secrets).slice(0, 300);

  return {
    ...sanitizedReport,
    meta: {
      runId: input.event.runId,
      traceId: input.event.traceId,
      conversationId: input.event.conversationId,
      title,
      origin: input.event.origin,
      extensionVersion: input.extensionVersion ?? DUOFLOW_VERSION,
      ...(clientName ? { clientName } : {}),
    },
  };
}

export async function uploadFinalizedTrajectoryToServer(input: {
  event: TrajectoryRunFinalizedEvent;
  recorder: Pick<TrajectoryRecorder, "snapshot">;
  getSettings: () => Promise<SettingsSnapshot>;
  serverClient: Pick<ServerClient, "json">;
  extensionVersion?: string;
  logger?: Pick<Console, "warn">;
}): Promise<ServerTrajectoryUploadResult> {
  try {
    const currentSettings = await input.getSettings();
    if (!isServerTrajectoryUploadActive(currentSettings)) {
      return { uploaded: false, reason: "disabled" };
    }
    const snapshot = await input.recorder.snapshot(input.event.traceRecordId);
    const payload = buildServerTrajectoryPayload({
      snapshot,
      event: input.event,
      settings: currentSettings,
      ...(input.extensionVersion === undefined ? {} : { extensionVersion: input.extensionVersion }),
    });
    if (!payload) {
      return { uploaded: false, reason: "empty" };
    }
    const response = await input.serverClient.json(
      currentSettings.services.server,
      "/trajectories",
      payload,
      undefined,
      { timeoutMs: TRAJECTORY_SERVER_UPLOAD_TIMEOUT_MS },
    );
    return { uploaded: true, response };
  } catch (error) {
    (input.logger ?? console).warn("[duoflow] Trajectory server upload failed", {
      runId: input.event.runId,
      traceId: input.event.traceId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { uploaded: false, reason: "error", error };
  }
}
