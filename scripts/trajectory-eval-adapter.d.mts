export interface TrajectoryUserTurn {
  index: number;
  messageId?: string | null;
  runIndex?: number;
  content: string;
  createdAt: string | number | null;
  isSteering: boolean;
}

export interface TrajectoryToolCallRef {
  id: string | null;
  name: string;
  arguments: unknown;
}

export interface TrajectoryAssistantTurn {
  index: number;
  content: string;
  reasoning: string;
  toolCalls: TrajectoryToolCallRef[];
  createdAt: string | number | null;
}

export interface TrajectoryToolEvent {
  callId: string;
  name: string;
  arguments: unknown;
  result: unknown;
  status: string;
  durationMs: number | null;
  errors: unknown[];
}

export interface TrajectoryTelemetry {
  runStatus: string;
  taskOutcome: "pass" | "fail" | "unknown" | "not_evaluated" | string;
  durationMs: number | null;
  modelWorkMs: number | null;
  modelCalls: number;
  toolCalls: number;
  toolErrors: number;
  toolErrorRate: number;
  repeatedNoOpPairs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  totalTokens: number | null;
  promptCacheHitRate: number | null;
}

export interface NormalizedTrajectory {
  schemaVersion: 1;
  kind: "duoflow-normalized-trajectory";
  id: string;
  sourceFormat: "duoflow-trajectory-report" | "conversation-json" | "messages-array";
  title: string;
  origin: string | null;
  replayMode: "live" | "offline";
  extensionVersion: string | null;
  model: string | null;
  userTurns: TrajectoryUserTurn[];
  assistantTurns: TrajectoryAssistantTurn[];
  toolEvents: TrajectoryToolEvent[];
  telemetry: TrajectoryTelemetry;
  metadata: Record<string, unknown>;
}

export function redactTrajectoryText(text: string): string;
export function redactTrajectoryValue(value: unknown, depth?: number): unknown;
export function canonicalJson(value: unknown): string;
export function extractMessageText(content: unknown): string;
export function isToolResultError(result: unknown): boolean;
export function countRepeatedNoOpPairs(
  toolEvents: Array<{ name: string; arguments: unknown; result: unknown }>,
): number;
export function inferReplayMode(info: {
  origin: string | null;
  toolEvents: Array<{ name: string }>;
}): "live" | "offline";
export function normalizeTrajectoryData(
  raw: unknown,
  hints?: {
    id?: string;
    title?: string;
    origin?: string | null;
    replayMode?: "live" | "offline";
  },
): NormalizedTrajectory;
export function loadTrajectory(inputPath: string): Promise<NormalizedTrajectory>;
export function discoverTrajectories(dirPath: string): Promise<NormalizedTrajectory[]>;
