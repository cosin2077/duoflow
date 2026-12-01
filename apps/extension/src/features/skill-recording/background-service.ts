import { sanitizeSkillRecordingUrl } from "../../content/skill-recording";
import { compactRecordingEpisode, type DemonstrationEpisode } from "./compactor";
import type { OpfsRecordingStore, RecordingBundleManifest } from "./opfs-store";
import { buildSkillSynthesisPromptV2 } from "./synthesis-prompt";
import {
  type DomSetSnapshot,
  type PointerTraceEvent,
  type RecordingVideoSegment,
  SKILL_RECORDING_STORAGE_SESSION_KEY,
  type SkillRecordingArtifact,
  type SkillRecordingFinishMode,
  type SkillRecordingIntentRefinement,
  type SkillRecordingKeyframe,
  type SkillRecordingPageContext,
  type SkillRecordingRpcResult,
  type SkillRecordingSession,
  SkillRecordingSessionSchema,
  type SkillRecordingStep,
} from "./types";

const MAX_STEPS = 100;
const MAX_KEYFRAMES = 8;

export interface SkillRecordingSessionStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface SkillRecordingArtifactWriter {
  saveRecording(session: SkillRecordingSession): Promise<SkillRecordingArtifact | undefined>;
  saveEpisode?(
    session: SkillRecordingSession,
    episode: DemonstrationEpisode,
  ): Promise<SkillRecordingArtifact | undefined>;
  saveKeyframe?(
    session: SkillRecordingSession,
    keyframeId: string,
    dataUrl: string,
  ): Promise<SkillRecordingArtifact | undefined>;
}

export interface SkillRecordingBackgroundDependencies {
  storage?: SkillRecordingSessionStorage;
  opfsStore?: OpfsRecordingStore;
  artifactWriter?: SkillRecordingArtifactWriter;
  onBroadcast?: (state: SkillRecordingSession | null) => void;
  onFinished?: (
    session: SkillRecordingSession,
    synthesisPrompt: string,
    mode: SkillRecordingFinishMode,
  ) => void;
  now?: () => number;
  makeId?: (prefix: string) => string;
}

function normalizedOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function sanitizeGoal(goal: string | undefined): string {
  return String(goal ?? "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 500);
}

function sameTarget(
  a: SkillRecordingStep["target"] | undefined,
  b: SkillRecordingStep["target"] | undefined,
): boolean {
  if (!a || !b) return false;
  if (a.selector && b.selector && a.selector === b.selector) return true;
  return (
    a.tag === b.tag &&
    a.role === b.role &&
    a.name === b.name &&
    a.label === b.label &&
    a.placeholder === b.placeholder &&
    a.type === b.type
  );
}

export function buildSkillSynthesisPrompt(
  session: SkillRecordingSession,
  options?: {
    mode?: SkillRecordingFinishMode | undefined;
    refinement?: SkillRecordingIntentRefinement | undefined;
    episode?: DemonstrationEpisode | undefined;
  },
): string {
  return buildSkillSynthesisPromptV2(session, options);
}

export function createChromeSessionStorageAdapter(): SkillRecordingSessionStorage {
  const memory = new Map<string, unknown>();
  const sessionArea =
    typeof chrome !== "undefined" && chrome.storage?.session ? chrome.storage.session : undefined;
  return {
    async get(key) {
      if (sessionArea) {
        try {
          const result = await sessionArea.get(key);
          return result[key];
        } catch {
          return memory.get(key);
        }
      }
      return memory.get(key);
    },
    async set(key, value) {
      memory.set(key, value);
      if (sessionArea) {
        try {
          await sessionArea.set({ [key]: value });
        } catch {
          // Keep in-memory fallback when session storage is unavailable.
        }
      }
    },
    async remove(key) {
      memory.delete(key);
      if (sessionArea) {
        try {
          await sessionArea.remove(key);
        } catch {
          // Keep in-memory fallback when session storage is unavailable.
        }
      }
    },
  };
}

export class SkillRecordingBackgroundService {
  private readonly storage: SkillRecordingSessionStorage;
  private readonly opfsStore: OpfsRecordingStore | undefined;
  private readonly artifactWriter: SkillRecordingArtifactWriter | undefined;
  private readonly onBroadcast: ((state: SkillRecordingSession | null) => void) | undefined;
  private readonly onFinished:
    | ((
        session: SkillRecordingSession,
        synthesisPrompt: string,
        mode: "skill" | "continue",
      ) => void)
    | undefined;
  private readonly now: () => number;
  private readonly makeId: (prefix: string) => string;

  private loaded = false;
  private current: SkillRecordingSession | null = null;
  private lastCoalesceKey = "";
  private fallbackFrames: Array<{ t: number; fileName: string; width?: number; height?: number }> =
    [];

  constructor(dependencies: SkillRecordingBackgroundDependencies = {}) {
    this.storage = dependencies.storage ?? createChromeSessionStorageAdapter();
    this.opfsStore = dependencies.opfsStore;
    this.artifactWriter = dependencies.artifactWriter;
    this.onBroadcast = dependencies.onBroadcast;
    this.onFinished = dependencies.onFinished;
    this.now = dependencies.now ?? Date.now;
    this.makeId =
      dependencies.makeId ??
      ((prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/gu, "").slice(0, 12)}`);
  }

  private async ensureLoaded(): Promise<SkillRecordingSession | null> {
    if (this.loaded) return this.current;
    this.loaded = true;
    try {
      const raw = await this.storage.get(SKILL_RECORDING_STORAGE_SESSION_KEY);
      if (!raw) return null;
      const parsed = SkillRecordingSessionSchema.safeParse(raw);
      if (parsed.success) {
        this.current = parsed.data;
      }
    } catch {
      this.current = null;
    }
    return this.current;
  }

  private async persistAndBroadcast(): Promise<void> {
    if (this.current) {
      await this.storage.set(SKILL_RECORDING_STORAGE_SESSION_KEY, this.current);
    } else {
      await this.storage.remove(SKILL_RECORDING_STORAGE_SESSION_KEY);
    }
    this.onBroadcast?.(this.current ? structuredClone(this.current) : null);
  }

  async getState(filter?: {
    conversationId?: string;
    tabId?: number;
  }): Promise<SkillRecordingSession | null> {
    const state = await this.ensureLoaded();
    if (!state) return null;
    if (filter?.conversationId && state.conversationId !== filter.conversationId) {
      return null;
    }
    if (
      filter?.tabId !== undefined &&
      state.trackedTabIds.length > 0 &&
      !state.trackedTabIds.includes(filter.tabId)
    ) {
      return null;
    }
    return structuredClone(state);
  }

  async getActiveSession(): Promise<SkillRecordingSession | null> {
    const state = await this.ensureLoaded();
    return state ? structuredClone(state) : null;
  }

  async start(input: {
    conversationId: string;
    goal?: string;
    tabId?: number;
    pageUrl?: string;
  }): Promise<SkillRecordingRpcResult> {
    const existing = await this.ensureLoaded();
    const conversationId = input.conversationId.trim();
    if (!conversationId) {
      return { ok: false, code: "invalid_conversation", error: "当前会话不能为空" };
    }
    if (existing && (existing.status === "recording" || existing.status === "paused")) {
      if (existing.conversationId !== conversationId) {
        return {
          ok: false,
          code: "recording_session_mismatch",
          error: "另一个会话正在演示录制，请先结束或取消该录制",
          state: structuredClone(existing),
        };
      }
      return {
        ok: true,
        state: structuredClone(existing),
      };
    }

    const sanitizedUrl = sanitizeSkillRecordingUrl(input.pageUrl ?? "");
    const startedAt = this.now();
    const recordingId = this.makeId("skill_demo");
    this.lastCoalesceKey = "";
    this.fallbackFrames = [];
    this.current = {
      schemaVersion: 4,
      id: recordingId,
      goal: sanitizeGoal(input.goal),
      conversationId,
      origin: normalizedOrigin(sanitizedUrl),
      pageUrl: sanitizedUrl,
      ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
      trackedTabIds: input.tabId === undefined ? [] : [input.tabId],
      status: "recording",
      startedAt,
      updatedAt: startedAt,
      incomplete: false,
      droppedSteps: 0,
      warnings: [],
      steps: [],
      contextSnapshots: [],
      keyframes: [],
      videoActive: false,
      videoMode: "dom_only",
      videoSegments: [],
      telemetryStats: { pointerEvents: 0, domSnapshots: 0 },
      ...(this.opfsStore ? { opfsBundlePath: this.opfsStore.bundlePath(recordingId) } : {}),
    };
    await this.writeBundleManifest(this.current);
    await this.persistAndBroadcast();
    return { ok: true, state: structuredClone(this.current) };
  }

  async pause(conversationId?: string): Promise<SkillRecordingRpcResult> {
    const state = await this.ensureLoaded();
    if (!state || state.status !== "recording") {
      return { ok: false, code: "not_recording", error: "当前没有进行中的演示录制" };
    }
    if (conversationId && state.conversationId !== conversationId) {
      return { ok: false, code: "recording_session_mismatch", error: "录制属于另一个会话" };
    }
    state.status = "paused";
    state.updatedAt = this.now();
    await this.persistAndBroadcast();
    return { ok: true, state: structuredClone(state) };
  }

  async resume(conversationId?: string): Promise<SkillRecordingRpcResult> {
    const state = await this.ensureLoaded();
    if (!state || state.status !== "paused") {
      return { ok: false, code: "not_paused", error: "当前没有可继续的演示录制" };
    }
    if (conversationId && state.conversationId !== conversationId) {
      return { ok: false, code: "recording_session_mismatch", error: "录制属于另一个会话" };
    }
    state.status = "recording";
    state.updatedAt = this.now();
    await this.persistAndBroadcast();
    return { ok: true, state: structuredClone(state) };
  }

  async cancel(conversationId?: string): Promise<SkillRecordingRpcResult> {
    const state = await this.ensureLoaded();
    if (!state) return { ok: true, state: null };
    if (conversationId && state.conversationId !== conversationId) {
      return { ok: false, code: "recording_session_mismatch", error: "录制属于另一个会话" };
    }
    const cancelledId = state.id;
    this.current = null;
    this.lastCoalesceKey = "";
    this.fallbackFrames = [];
    await this.persistAndBroadcast();
    if (this.opfsStore) {
      void this.opfsStore.deleteRecording(cancelledId).catch(() => undefined);
    }
    return { ok: true, state: null };
  }

  private async writeBundleManifest(session: SkillRecordingSession): Promise<void> {
    if (!this.opfsStore) return;
    const manifest: RecordingBundleManifest = {
      schemaVersion: 4,
      recordingId: session.id,
      conversationId: session.conversationId,
      origin: session.origin,
      pageUrl: session.pageUrl,
      goal: session.goal,
      startedAt: session.startedAt,
      ...(session.stoppedAt !== undefined ? { stoppedAt: session.stoppedAt } : {}),
      durationMs: Math.max(0, (session.stoppedAt ?? this.now()) - session.startedAt),
      videoMode: session.videoMode ?? "dom_only",
      segments: session.videoSegments ?? [],
      fallbackFrames: [...this.fallbackFrames],
      pointerEventCount: session.telemetryStats?.pointerEvents ?? 0,
      domSnapshotCount: session.telemetryStats?.domSnapshots ?? 0,
    };
    await this.opfsStore.writeManifest(session.id, manifest).catch(() => undefined);
  }

  async setVideoStatus(input: {
    videoActive: boolean;
    videoMode: "tab_capture" | "fallback_frames" | "dom_only";
    warning?: string | undefined;
  }): Promise<void> {
    const state = await this.ensureLoaded();
    if (!state) return;
    state.videoActive = input.videoActive;
    state.videoMode = input.videoMode;
    if (input.warning) {
      state.warnings = [...new Set([...state.warnings, input.warning])].slice(0, 20);
    }
    state.updatedAt = this.now();
    await this.writeBundleManifest(state);
    await this.persistAndBroadcast();
  }

  async recordVideoSegment(segment: RecordingVideoSegment): Promise<void> {
    const state = await this.ensureLoaded();
    if (!state) return;
    if (!state.videoSegments) state.videoSegments = [];
    state.videoSegments.push(segment);
    if (state.videoMode !== "tab_capture") state.videoMode = "tab_capture";
    state.updatedAt = this.now();
    await this.writeBundleManifest(state);
  }

  async saveFallbackFrame(input: {
    dataUrl: string;
    timestampMs?: number | undefined;
    width?: number | undefined;
    height?: number | undefined;
  }): Promise<void> {
    const state = await this.ensureLoaded();
    if (!state || !this.opfsStore || !input.dataUrl) return;
    const t = Math.max(0, Math.round(input.timestampMs ?? this.now() - state.startedAt));
    const fileName = `fb-${String(this.fallbackFrames.length + 1).padStart(3, "0")}.jpg`;
    await this.opfsStore.writeFallbackFrame(state.id, fileName, input.dataUrl);
    this.fallbackFrames.push({
      t,
      fileName,
      ...(input.width ? { width: input.width } : {}),
      ...(input.height ? { height: input.height } : {}),
    });
    if (state.videoMode === "dom_only") {
      state.videoMode = "fallback_frames";
    }
    await this.writeBundleManifest(state);
  }

  async appendTelemetry(input: {
    tabId?: number | undefined;
    pointerEvents?: readonly PointerTraceEvent[] | undefined;
    domSnapshot?: DomSetSnapshot | undefined;
  }): Promise<SkillRecordingRpcResult> {
    const state = await this.ensureLoaded();
    if (!state || state.status !== "recording") {
      return { ok: false, code: "not_recording", error: "当前未在录制中" };
    }
    if (
      input.tabId !== undefined &&
      state.trackedTabIds.length > 0 &&
      !state.trackedTabIds.includes(input.tabId)
    ) {
      return { ok: false, code: "untracked_tab", error: "该标签页未加入当前录制" };
    }
    if (!state.telemetryStats) {
      state.telemetryStats = { pointerEvents: 0, domSnapshots: 0 };
    }
    const events = input.pointerEvents ?? [];
    if (events.length > 0) {
      state.telemetryStats.pointerEvents += events.length;
      if (this.opfsStore) {
        await this.opfsStore.appendPointerTrace(state.id, events).catch(() => undefined);
      }
    }
    if (input.domSnapshot) {
      state.telemetryStats.domSnapshots += 1;
      if (this.opfsStore) {
        await this.opfsStore.appendDomSnapshot(state.id, input.domSnapshot).catch(() => undefined);
      }
    }
    return { ok: true, state: structuredClone(state) };
  }

  async appendStep(input: {
    tabId?: number | undefined;
    step: Omit<SkillRecordingStep, "id" | "at"> & {
      id?: string | undefined;
      at?: number | undefined;
    };
    coalesceKey?: string | undefined;
    pageUrl?: string | undefined;
  }): Promise<SkillRecordingRpcResult> {
    const state = await this.ensureLoaded();
    if (!state || state.status !== "recording") {
      return { ok: false, code: "not_recording", error: "当前未在录制中" };
    }
    if (
      input.tabId !== undefined &&
      state.trackedTabIds.length > 0 &&
      !state.trackedTabIds.includes(input.tabId)
    ) {
      return { ok: false, code: "untracked_tab", error: "该标签页未加入当前录制" };
    }
    if (input.tabId !== undefined && state.trackedTabIds.length === 0) {
      state.trackedTabIds.push(input.tabId);
      state.tabId = input.tabId;
    }

    const now = input.step.at ?? this.now();
    const sanitizedPageUrl = input.pageUrl ? sanitizeSkillRecordingUrl(input.pageUrl) : undefined;
    if (sanitizedPageUrl) {
      state.pageUrl = sanitizedPageUrl;
      if (!state.origin) state.origin = normalizedOrigin(sanitizedPageUrl);
    }

    const previous = state.steps.at(-1);
    const coalesceKey = input.coalesceKey ?? "";

    // Coalesce consecutive edits on the same input/select control.
    if (
      coalesceKey &&
      coalesceKey === this.lastCoalesceKey &&
      previous &&
      previous.action === input.step.action &&
      previous.parameter === input.step.parameter &&
      sameTarget(previous.target, input.step.target)
    ) {
      previous.edits = (previous.edits ?? 1) + 1;
      previous.at = now;
      if (input.step.sampleValue !== undefined && !input.step.sensitive) {
        previous.sampleValue = input.step.sampleValue;
      }
      if (input.step.instruction) previous.instruction = input.step.instruction;
      state.updatedAt = now;
      await this.persistAndBroadcast();
      return { ok: true, state: structuredClone(state) };
    }

    // Automa/Playwright pattern: prune redundant immediately-preceding click on the same control
    // when input/upload/check/select fires right after clicking the control.
    if (
      previous &&
      previous.action === "click" &&
      (input.step.action === "input" ||
        input.step.action === "upload" ||
        input.step.action === "check" ||
        input.step.action === "select") &&
      sameTarget(previous.target, input.step.target) &&
      now - previous.at < 5_000
    ) {
      state.steps.pop();
    }

    if (state.steps.length >= MAX_STEPS) {
      state.incomplete = true;
      state.droppedSteps += 1;
      state.warnings = [...new Set([...state.warnings, `录制达到 ${MAX_STEPS} 步上限`])];
      state.updatedAt = now;
      await this.persistAndBroadcast();
      return { ok: true, state: structuredClone(state) };
    }

    const nextStep: SkillRecordingStep = {
      ...input.step,
      id: input.step.id ?? this.makeId("step"),
      at: now,
      ...(sanitizedPageUrl && !input.step.url ? { url: sanitizedPageUrl } : {}),
    };
    state.steps.push(nextStep);
    this.lastCoalesceKey = coalesceKey;
    state.updatedAt = now;
    await this.persistAndBroadcast();
    return { ok: true, state: structuredClone(state) };
  }

  async annotateLatestStepEffect(input: {
    tabId?: number | undefined;
    effect: string;
  }): Promise<SkillRecordingRpcResult> {
    const state = await this.ensureLoaded();
    if (!state || state.status !== "recording") {
      return { ok: false, code: "not_recording", error: "当前未在录制中" };
    }
    if (
      input.tabId !== undefined &&
      state.trackedTabIds.length > 0 &&
      !state.trackedTabIds.includes(input.tabId)
    ) {
      return { ok: false, code: "untracked_tab", error: "该标签页未加入当前录制" };
    }
    const latest = state.steps.at(-1);
    const cleaned = input.effect.trim().slice(0, 200);
    if (!latest || !cleaned || latest.effect) {
      return { ok: true, state: structuredClone(state) };
    }
    latest.effect = cleaned;
    state.updatedAt = this.now();
    await this.persistAndBroadcast();
    return { ok: true, state: structuredClone(state) };
  }

  async recordNavigation(input: { tabId: number; url: string }): Promise<boolean> {
    const state = await this.ensureLoaded();
    if (!state || state.status !== "recording") return false;
    if (!state.trackedTabIds.includes(input.tabId)) return false;
    const sanitizedUrl = sanitizeSkillRecordingUrl(input.url);
    if (!sanitizedUrl || sanitizedUrl === state.pageUrl) return false;
    state.pageUrl = sanitizedUrl;
    const previous = state.steps.at(-1);
    const now = this.now();
    // Deduplicate rapid redirect / duplicate navigate events to the same sanitized URL.
    if (
      previous?.action === "navigate" &&
      previous.url === sanitizedUrl &&
      now - previous.at < 3000
    ) {
      return false;
    }
    if (state.steps.length < MAX_STEPS) {
      state.steps.push({
        id: this.makeId("step"),
        action: "navigate",
        url: sanitizedUrl,
        instruction: `页面跳转到 ${sanitizedUrl}`,
        at: now,
      });
    } else {
      state.incomplete = true;
      state.droppedSteps += 1;
    }
    this.lastCoalesceKey = "";
    state.updatedAt = now;
    await this.persistAndBroadcast();
    return true;
  }

  async trackOpenerTab(input: { tabId: number; openerTabId?: number }): Promise<boolean> {
    const state = await this.ensureLoaded();
    if (!state || (state.status !== "recording" && state.status !== "paused")) return false;
    if (input.openerTabId === undefined || !state.trackedTabIds.includes(input.openerTabId)) {
      return false;
    }
    if (!state.trackedTabIds.includes(input.tabId) && state.trackedTabIds.length < 32) {
      state.trackedTabIds.push(input.tabId);
      state.updatedAt = this.now();
      await this.persistAndBroadcast();
      return true;
    }
    return false;
  }

  async updateStep(input: {
    conversationId: string;
    stepId: string;
    note?: string | undefined;
    isParameter?: boolean | undefined;
    instruction?: string | undefined;
  }): Promise<SkillRecordingRpcResult> {
    const state = await this.ensureLoaded();
    if (!state || state.conversationId !== input.conversationId) {
      return { ok: false, code: "not_found", error: "未找到当前会话的演示录制" };
    }
    const step = state.steps.find((item) => item.id === input.stepId);
    if (!step) return { ok: false, code: "step_not_found", error: "未找到对应步骤" };
    if (input.note !== undefined) {
      const trimmed = input.note.trim();
      if (trimmed) step.note = trimmed.slice(0, 400);
      else delete step.note;
    }
    if (input.isParameter !== undefined && !step.sensitive) {
      step.isParameter = input.isParameter;
      if (input.isParameter && !step.parameter) {
        const index = state.steps.indexOf(step) + 1;
        step.parameter = step.action === "select" ? `choice${index}` : `input${index}`;
      }
    }
    if (input.instruction !== undefined && input.instruction.trim()) {
      step.instruction = input.instruction.trim().slice(0, 500);
    }
    state.updatedAt = this.now();
    await this.persistAndBroadcast();
    return { ok: true, state: structuredClone(state) };
  }

  async deleteStep(input: {
    conversationId: string;
    stepId: string;
  }): Promise<SkillRecordingRpcResult> {
    const state = await this.ensureLoaded();
    if (!state || state.conversationId !== input.conversationId) {
      return { ok: false, code: "not_found", error: "未找到当前会话的演示录制" };
    }
    const index = state.steps.findIndex((item) => item.id === input.stepId);
    if (index < 0) return { ok: false, code: "step_not_found", error: "未找到对应步骤" };
    state.steps.splice(index, 1);
    this.lastCoalesceKey = "";
    state.updatedAt = this.now();
    await this.persistAndBroadcast();
    return { ok: true, state: structuredClone(state) };
  }

  async updateGoal(input: {
    conversationId: string;
    goal: string;
  }): Promise<SkillRecordingRpcResult> {
    const state = await this.ensureLoaded();
    if (!state || state.conversationId !== input.conversationId) {
      return { ok: false, code: "not_found", error: "未找到当前会话的演示录制" };
    }
    state.goal = sanitizeGoal(input.goal);
    state.updatedAt = this.now();
    await this.persistAndBroadcast();
    return { ok: true, state: structuredClone(state) };
  }

  async recordHistoryNav(input: {
    tabId: number;
    url: string;
    direction?: "back" | "forward" | "reload";
  }): Promise<boolean> {
    const state = await this.ensureLoaded();
    if (!state || state.status !== "recording") return false;
    if (state.trackedTabIds.length > 0 && !state.trackedTabIds.includes(input.tabId)) return false;
    const sanitizedUrl = sanitizeSkillRecordingUrl(input.url);
    if (!sanitizedUrl) return false;
    const direction = input.direction ?? "back";
    const now = this.now();
    const previous = state.steps.at(-1);
    if (
      previous?.action === "history_nav" &&
      previous.url === sanitizedUrl &&
      now - previous.at < 2000
    ) {
      return false;
    }
    state.pageUrl = sanitizedUrl;
    const nextStep: SkillRecordingStep = {
      id: this.makeId("step"),
      action: "history_nav",
      historyDirection: direction,
      url: sanitizedUrl,
      instruction:
        direction === "forward"
          ? `浏览器前进到 ${sanitizedUrl}`
          : direction === "reload"
            ? `刷新页面 ${sanitizedUrl}`
            : `返回上一页 ${sanitizedUrl}`,
      at: now,
    };
    // Replace an immediately-preceding duplicate `navigate` to the same URL fired by tabs.onUpdated
    if (
      previous?.action === "navigate" &&
      previous.url === sanitizedUrl &&
      now - previous.at < 2500
    ) {
      state.steps[state.steps.length - 1] = { ...nextStep, id: previous.id };
    } else if (state.steps.length < MAX_STEPS) {
      state.steps.push(nextStep);
    } else {
      state.incomplete = true;
      state.droppedSteps += 1;
    }
    this.lastCoalesceKey = "";
    state.updatedAt = now;
    await this.persistAndBroadcast();
    return true;
  }

  async recordTabSwitch(input: { tabId: number; url: string; title?: string }): Promise<boolean> {
    const state = await this.ensureLoaded();
    if (!state || state.status !== "recording") return false;
    const sanitizedUrl = sanitizeSkillRecordingUrl(input.url);
    if (!sanitizedUrl) return false;
    if (state.tabId === input.tabId) return false;
    if (!state.trackedTabIds.includes(input.tabId) && state.trackedTabIds.length < 32) {
      state.trackedTabIds.push(input.tabId);
    }
    const now = this.now();
    const previous = state.steps.at(-1);
    if (
      previous?.action === "tab_switch" &&
      previous.url === sanitizedUrl &&
      now - previous.at < 2000
    ) {
      return false;
    }
    state.tabId = input.tabId;
    state.pageUrl = sanitizedUrl;
    const cleanTitle = String(input.title ?? "")
      .trim()
      .slice(0, 120);
    if (state.steps.length < MAX_STEPS) {
      state.steps.push({
        id: this.makeId("step"),
        action: "tab_switch",
        url: sanitizedUrl,
        ...(cleanTitle ? { tabTitle: cleanTitle } : {}),
        instruction: cleanTitle ? `切换到标签页“${cleanTitle}”` : `切换到标签页 ${sanitizedUrl}`,
        at: now,
      });
    }
    this.lastCoalesceKey = "";
    state.updatedAt = now;
    await this.persistAndBroadcast();
    return true;
  }

  async recordPageContext(input: {
    tabId?: number | undefined;
    context: Omit<SkillRecordingPageContext, "id" | "at"> & {
      id?: string | undefined;
      at?: number | undefined;
    };
  }): Promise<SkillRecordingRpcResult> {
    const state = await this.ensureLoaded();
    if (!state || state.status !== "recording") {
      return { ok: false, code: "not_recording", error: "当前未在录制中" };
    }
    if (
      input.tabId !== undefined &&
      state.trackedTabIds.length > 0 &&
      !state.trackedTabIds.includes(input.tabId)
    ) {
      return { ok: false, code: "untracked_tab", error: "该标签页未加入当前录制" };
    }
    if (!state.contextSnapshots) {
      state.contextSnapshots = [];
    }
    const snapshots = state.contextSnapshots;
    const last = snapshots.at(-1);
    if (
      last &&
      last.url === input.context.url &&
      last.title === input.context.title &&
      last.pageKind === input.context.pageKind
    ) {
      return { ok: true, state: structuredClone(state) };
    }
    if (snapshots.length >= 24) snapshots.shift();
    snapshots.push({
      ...input.context,
      id: input.context.id ?? this.makeId("ctx"),
      at: input.context.at ?? this.now(),
    });
    state.updatedAt = this.now();
    await this.persistAndBroadcast();
    return { ok: true, state: structuredClone(state) };
  }

  async appendKeyframe(input: {
    tabId?: number | undefined;
    reason: SkillRecordingKeyframe["reason"];
    pageUrl: string;
    dataUrl: string;
    width?: number | undefined;
    height?: number | undefined;
  }): Promise<SkillRecordingRpcResult> {
    const state = await this.ensureLoaded();
    if (!state || state.status !== "recording") {
      return { ok: false, code: "not_recording", error: "当前未在录制中" };
    }
    if (
      input.tabId !== undefined &&
      state.trackedTabIds.length > 0 &&
      !state.trackedTabIds.includes(input.tabId)
    ) {
      return { ok: false, code: "untracked_tab", error: "该标签页未加入当前录制" };
    }
    if (!state.keyframes) {
      state.keyframes = [];
    }
    const keyframes = state.keyframes;
    if (keyframes.length >= MAX_KEYFRAMES) {
      return { ok: true, state: structuredClone(state) };
    }
    const id = this.makeId("kf");
    const latestStep = state.steps.at(-1);
    let artifactPath: string | undefined;
    let artifactFileRef: string | undefined;
    if (this.artifactWriter?.saveKeyframe) {
      try {
        const saved = await this.artifactWriter.saveKeyframe(state, id, input.dataUrl);
        if (saved) {
          artifactPath = saved.path;
          artifactFileRef = saved.fileRef;
        }
      } catch {
        // Non-fatal: keep metadata even if workspace write fails.
      }
    }
    const keyframe: SkillRecordingKeyframe = {
      id,
      ...(latestStep ? { stepId: latestStep.id } : {}),
      url: sanitizeSkillRecordingUrl(input.pageUrl),
      reason: input.reason,
      ...(artifactPath ? { artifactPath } : {}),
      ...(artifactFileRef ? { artifactFileRef } : {}),
      ...(!artifactFileRef && input.dataUrl.length <= 380_000 ? { dataUrl: input.dataUrl } : {}),
      ...(input.width ? { width: input.width } : {}),
      ...(input.height ? { height: input.height } : {}),
      at: this.now(),
    };
    keyframes.push(keyframe);
    if (latestStep && !latestStep.keyframeId) {
      latestStep.keyframeId = id;
    }
    state.updatedAt = this.now();
    await this.persistAndBroadcast();
    return { ok: true, state: structuredClone(state) };
  }

  async stop(input?: {
    conversationId?: string;
    triggerSynthesis?: boolean;
    mode?: SkillRecordingFinishMode;
    refinement?: SkillRecordingIntentRefinement;
  }): Promise<SkillRecordingRpcResult> {
    const state = await this.ensureLoaded();
    if (!state) {
      return { ok: false, code: "not_recording", error: "当前没有进行中的演示录制" };
    }
    if (input?.conversationId && state.conversationId !== input.conversationId) {
      return { ok: false, code: "recording_session_mismatch", error: "录制属于另一个会话" };
    }
    const mode: SkillRecordingFinishMode = input?.mode ?? "skill";
    const finished = structuredClone(state);
    finished.status = "stopped";
    finished.videoActive = false;
    finished.stoppedAt = this.now();
    finished.updatedAt = finished.stoppedAt;

    await this.writeBundleManifest(finished);
    if (this.opfsStore) {
      void this.opfsStore.pruneOldRecordings().catch(() => undefined);
    }

    const episode = compactRecordingEpisode(finished);

    if (this.artifactWriter) {
      try {
        const artifact = await this.artifactWriter.saveRecording(finished);
        if (artifact) finished.artifact = artifact;
      } catch {
        // Non-fatal: still return the recorded steps so synthesis can proceed.
      }
      if (this.artifactWriter.saveEpisode) {
        try {
          const episodeArtifact = await this.artifactWriter.saveEpisode(finished, episode);
          if (episodeArtifact) finished.episodeArtifact = episodeArtifact;
        } catch {
          // Non-fatal.
        }
      }
    }

    const synthesisPrompt = buildSkillSynthesisPromptV2(finished, {
      mode,
      ...(input?.refinement ? { refinement: input.refinement } : {}),
      episode,
    });
    // Clear active session so the floating bar hides immediately and a new recording can start cleanly.
    this.current = null;
    this.lastCoalesceKey = "";
    await this.persistAndBroadcast();

    if (input?.triggerSynthesis) {
      this.onFinished?.(finished, synthesisPrompt, mode);
    }

    return {
      ok: true,
      state: finished,
      ...(finished.artifact ? { artifact: finished.artifact } : {}),
      ...(finished.episodeArtifact ? { episodeArtifact: finished.episodeArtifact } : {}),
      synthesisPrompt,
      mode,
    };
  }
}
