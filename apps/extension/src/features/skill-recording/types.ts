import { z } from "zod";

export const SKILL_RECORDING_STORAGE_SESSION_KEY = "duoflow.skill-recording.session.v2";
export const SKILL_RECORDING_BROADCAST_TYPE = "duoflow:skill-recording:state";
export const SKILL_RECORDING_FINISH_BROADCAST_TYPE = "duoflow:skill-recording:finished";
export const SKILL_RECORDING_ANALYSIS_BROADCAST_TYPE = "duoflow:skill-recording:analysis";

export const SkillRecordingActionSchema = z.enum([
  "click",
  "right_click",
  "dblclick",
  "hover",
  "drag",
  "scroll",
  "copy_selection",
  "input",
  "select",
  "check",
  "upload",
  "navigate",
  "history_nav",
  "tab_switch",
  "keypress",
]);
export type SkillRecordingAction = z.infer<typeof SkillRecordingActionSchema>;

export const SkillRecordingPointSchema = z
  .object({
    /** Normalized viewport X in [0, 1] */
    x: z.number().min(0).max(1),
    /** Normalized viewport Y in [0, 1] */
    y: z.number().min(0).max(1),
    /** Normalized X relative to target element bounding box in [0, 1] */
    relX: z.number().min(0).max(1).optional(),
    /** Normalized Y relative to target element bounding box in [0, 1] */
    relY: z.number().min(0).max(1).optional(),
  })
  .strict();
export type SkillRecordingPoint = z.infer<typeof SkillRecordingPointSchema>;

export const SkillRecordingTargetSchema = z
  .object({
    tag: z.string().max(40).optional(),
    role: z.string().max(80).optional(),
    name: z.string().max(200).optional(),
    label: z.string().max(160).optional(),
    placeholder: z.string().max(120).optional(),
    type: z.string().max(40).optional(),
    testId: z.string().max(120).optional(),
    region: z.string().max(160).optional(),
    anchor: z.string().max(160).optional(),
    selector: z.string().max(260).optional(),
    framePath: z.string().max(160).optional(),
    isCanvas: z.boolean().optional(),
  })
  .strict();
export type SkillRecordingTarget = z.infer<typeof SkillRecordingTargetSchema>;

export const SkillRecordingDragSchema = z
  .object({
    from: SkillRecordingPointSchema,
    to: SkillRecordingPointSchema,
    toTarget: SkillRecordingTargetSchema.optional(),
    waypoints: z.array(SkillRecordingPointSchema).max(10).optional(),
    distancePx: z.number().nonnegative().max(50_000).optional(),
    isCanvas: z.boolean().optional(),
  })
  .strict();
export type SkillRecordingDrag = z.infer<typeof SkillRecordingDragSchema>;

export const SkillRecordingScrollSchema = z
  .object({
    direction: z.enum(["down", "up", "left", "right"]),
    deltaPx: z.number().nonnegative().max(200_000),
    screens: z.number().nonnegative().max(200),
    dwellMs: z.number().int().nonnegative().max(600_000),
    visibleHeadings: z.array(z.string().max(140)).max(6).optional(),
  })
  .strict();
export type SkillRecordingScroll = z.infer<typeof SkillRecordingScrollSchema>;

export const SkillRecordingCandidateSchema = z
  .object({
    text: z.string().min(1).max(160),
    selected: z.boolean().optional(),
    meta: z.string().max(120).optional(),
  })
  .strict();
export type SkillRecordingCandidate = z.infer<typeof SkillRecordingCandidateSchema>;

export const SkillRecordingPageContextSchema = z
  .object({
    id: z.string().min(1).max(80),
    url: z.string().max(500),
    urlPattern: z.string().max(300),
    title: z.string().max(200).optional(),
    headings: z.array(z.string().max(140)).max(8).optional(),
    pageKind: z.enum(["list", "detail", "form", "canvas", "page"]).optional(),
    at: z.number().int().nonnegative(),
  })
  .strict();
export type SkillRecordingPageContext = z.infer<typeof SkillRecordingPageContextSchema>;

export const SkillRecordingKeyframeSchema = z
  .object({
    id: z.string().min(1).max(80),
    stepId: z.string().max(80).optional(),
    url: z.string().max(500),
    reason: z.enum(["canvas", "drag", "state_change"]),
    artifactPath: z.string().max(300).optional(),
    artifactFileRef: z.string().max(200).optional(),
    dataUrl: z.string().max(400_000).optional(),
    width: z.number().int().positive().max(4096).optional(),
    height: z.number().int().positive().max(4096).optional(),
    at: z.number().int().nonnegative(),
  })
  .strict();
export type SkillRecordingKeyframe = z.infer<typeof SkillRecordingKeyframeSchema>;

export const SkillRecordingStepSchema = z
  .object({
    id: z.string().min(1).max(80),
    action: SkillRecordingActionSchema,
    target: SkillRecordingTargetSchema.optional(),
    instruction: z.string().min(1).max(500),
    parameter: z.string().max(64).optional(),
    isParameter: z.boolean().optional(),
    sampleValue: z.string().max(200).optional(),
    sensitive: z.boolean().optional(),
    key: z.string().max(32).optional(),
    state: z.boolean().optional(),
    url: z.string().max(500).optional(),
    effect: z.string().max(200).optional(),
    note: z.string().max(400).optional(),
    edits: z.number().int().min(1).max(999).optional(),
    point: SkillRecordingPointSchema.optional(),
    drag: SkillRecordingDragSchema.optional(),
    scroll: SkillRecordingScrollSchema.optional(),
    selectionText: z.string().max(200).optional(),
    candidates: z.array(SkillRecordingCandidateSchema).max(6).optional(),
    historyDirection: z.enum(["back", "forward", "reload"]).optional(),
    tabTitle: z.string().max(160).optional(),
    keyframeId: z.string().max(80).optional(),
    at: z.number().int().nonnegative(),
  })
  .strict();
export type SkillRecordingStep = z.infer<typeof SkillRecordingStepSchema>;

export const SkillRecordingArtifactSchema = z
  .object({
    fileRef: z.string().min(1).max(200),
    path: z.string().min(1).max(300),
    revision: z.string().min(1).max(200),
  })
  .strict();
export type SkillRecordingArtifact = z.infer<typeof SkillRecordingArtifactSchema>;

export const PointerTraceKindSchema = z.enum([
  "move",
  "hover",
  "down",
  "up",
  "click",
  "dblclick",
  "right_click",
  "drag_start",
  "drag_end",
  "wheel",
  "keydown",
  "input",
  "navigate",
  "tab_switch",
]);
export type PointerTraceKind = z.infer<typeof PointerTraceKindSchema>;

export const PointerTraceEventSchema = z
  .object({
    /** Timestamp in ms relative to recording session startedAt */
    t: z.number().int().nonnegative(),
    kind: PointerTraceKindSchema,
    /** Normalized viewport coordinates in [0, 1] */
    x: z.number().min(0).max(1).optional(),
    y: z.number().min(0).max(1).optional(),
    /** Stable per-document element ID matching DomSetElement.id */
    elementId: z.number().int().positive().optional(),
    /** Mouse button (0=left, 1=middle, 2=right) */
    button: z.number().int().min(0).max(4).optional(),
    /** Hover dwell duration in ms */
    dwellMs: z.number().int().nonnegative().max(600_000).optional(),
    /** Wheel delta (positive=down/right) */
    deltaY: z.number().min(-50_000).max(50_000).optional(),
    deltaX: z.number().min(-50_000).max(50_000).optional(),
    /** Keyboard key or shortcut summary */
    key: z.string().max(40).optional(),
    /** Optional compact semantic label / sanitized value */
    label: z.string().max(160).optional(),
    /** Drag origin normalized coordinates when kind === "drag_end" */
    fromX: z.number().min(0).max(1).optional(),
    fromY: z.number().min(0).max(1).optional(),
    /** Current page URL (sanitized) when changed */
    url: z.string().max(500).optional(),
  })
  .strict();
export type PointerTraceEvent = z.infer<typeof PointerTraceEventSchema>;

export const DomElementCategorySchema = z.enum([
  "button",
  "link",
  "input",
  "menu",
  "item",
  "other",
]);
export type DomElementCategory = z.infer<typeof DomElementCategorySchema>;

export const DomSetElementSchema = z
  .object({
    /** Stable per-document element ID used for SoM overlays and cross-frame tracking */
    id: z.number().int().positive(),
    tag: z.string().max(32),
    category: DomElementCategorySchema,
    role: z.string().max(64).optional(),
    name: z.string().max(140).optional(),
    placeholder: z.string().max(100).optional(),
    type: z.string().max(32).optional(),
    selector: z.string().max(260).optional(),
    region: z.string().max(80).optional(),
    /** Normalized viewport bounding rect in [0, 1] */
    rect: z
      .object({
        x: z.number().min(-0.5).max(1.5),
        y: z.number().min(-0.5).max(1.5),
        w: z.number().min(0).max(2),
        h: z.number().min(0).max(2),
      })
      .strict(),
    /** Masked from screenshots & LLM text when true */
    sensitive: z.boolean().optional(),
    /** True when this element is the active hover/click/focus target */
    focused: z.boolean().optional(),
  })
  .strict();
export type DomSetElement = z.infer<typeof DomSetElementSchema>;

export const DomSetSnapshotSchema = z
  .object({
    /** Timestamp in ms relative to recording session startedAt */
    t: z.number().int().nonnegative(),
    url: z.string().max(500),
    title: z.string().max(200).optional(),
    viewport: z
      .object({
        width: z.number().int().positive().max(8192),
        height: z.number().int().positive().max(8192),
      })
      .strict(),
    scroll: z
      .object({
        x: z.number().int().nonnegative().max(1_000_000),
        y: z.number().int().nonnegative().max(1_000_000),
      })
      .strict()
      .optional(),
    elements: z.array(DomSetElementSchema).max(90),
  })
  .strict();
export type DomSetSnapshot = z.infer<typeof DomSetSnapshotSchema>;

export const RecordingVideoSegmentSchema = z
  .object({
    index: z.number().int().nonnegative(),
    fileName: z.string().min(1).max(120),
    tabId: z.number().int().nonnegative(),
    startedAtMs: z.number().int().nonnegative(),
    endedAtMs: z.number().int().nonnegative().optional(),
    mimeType: z.string().max(80),
    byteLength: z.number().int().nonnegative().optional(),
    width: z.number().int().positive().max(4096).optional(),
    height: z.number().int().positive().max(4096).optional(),
  })
  .strict();
export type RecordingVideoSegment = z.infer<typeof RecordingVideoSegmentSchema>;

export const RecordingAnalysisPhaseSchema = z.enum([
  "idle",
  "extracting_frames",
  "analyzing",
  "zooming_in",
  "completed",
  "failed",
  "cancelled",
]);
export type RecordingAnalysisPhase = z.infer<typeof RecordingAnalysisPhaseSchema>;

export const RecordingAnalysisStateSchema = z
  .object({
    recordingId: z.string().min(1).max(120),
    conversationId: z.string().min(1).max(200),
    mode: z.enum(["skill", "continue"]),
    phase: RecordingAnalysisPhaseSchema,
    detail: z.string().max(300),
    frameCount: z.number().int().nonnegative().default(0),
    zoomRounds: z.number().int().nonnegative().default(0),
    hasVideo: z.boolean().default(false),
    startedAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    error: z.string().max(400).optional(),
  })
  .strict();
export type RecordingAnalysisState = z.infer<typeof RecordingAnalysisStateSchema>;

export const SkillRecordingFinishModeSchema = z.enum(["skill", "continue"]);
export type SkillRecordingFinishMode = z.infer<typeof SkillRecordingFinishModeSchema>;

export const SkillRecordingSessionSchema = z
  .object({
    schemaVersion: z.literal(4),
    id: z.string().min(1).max(120),
    goal: z.string().max(500),
    conversationId: z.string().min(1).max(200),
    origin: z.string().max(300),
    pageUrl: z.string().max(500),
    tabId: z.number().int().nonnegative().optional(),
    trackedTabIds: z.array(z.number().int().nonnegative()).max(32),
    status: z.enum(["recording", "paused", "stopped"]),
    startedAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    stoppedAt: z.number().int().nonnegative().optional(),
    incomplete: z.boolean(),
    droppedSteps: z.number().int().nonnegative(),
    warnings: z.array(z.string().max(300)).max(20),
    steps: z.array(SkillRecordingStepSchema).max(120),
    contextSnapshots: z.array(SkillRecordingPageContextSchema).max(24).optional(),
    keyframes: z.array(SkillRecordingKeyframeSchema).max(8).optional(),
    videoActive: z.boolean().optional(),
    videoMode: z.enum(["tab_capture", "fallback_frames", "dom_only"]).optional(),
    videoSegments: z.array(RecordingVideoSegmentSchema).max(32).optional(),
    telemetryStats: z
      .object({
        pointerEvents: z.number().int().nonnegative(),
        domSnapshots: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    opfsBundlePath: z.string().max(300).optional(),
    artifact: SkillRecordingArtifactSchema.optional(),
    episodeArtifact: SkillRecordingArtifactSchema.optional(),
  })
  .strict();
export type SkillRecordingSession = z.infer<typeof SkillRecordingSessionSchema>;

export const SkillRecordingIntentRefinementSchema = z
  .object({
    goal: z.string().max(500).optional(),
    criteria: z.string().max(500).optional(),
    loopLimit: z.number().int().min(1).max(200).optional(),
    extraGuidance: z.string().max(800).optional(),
  })
  .strict();
export type SkillRecordingIntentRefinement = z.infer<typeof SkillRecordingIntentRefinementSchema>;

export const SkillRecordingRpcParamsSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("start"),
      conversationId: z.string().min(1).max(200),
      goal: z.string().max(500).optional(),
      tabId: z.number().int().nonnegative().optional(),
      pageUrl: z.string().max(2000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("pause"),
      conversationId: z.string().min(1).max(200).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("resume"),
      conversationId: z.string().min(1).max(200).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("stop"),
      conversationId: z.string().min(1).max(200).optional(),
      triggerSynthesis: z.boolean().optional(),
      mode: SkillRecordingFinishModeSchema.optional(),
      refinement: SkillRecordingIntentRefinementSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("cancel"),
      conversationId: z.string().min(1).max(200).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("status"),
      conversationId: z.string().min(1).max(200).optional(),
      tabId: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("append_step"),
      step: SkillRecordingStepSchema.omit({ id: true, at: true }).extend({
        id: z.string().min(1).max(80).optional(),
        at: z.number().int().nonnegative().optional(),
      }),
      coalesceKey: z.string().max(300).optional(),
      pageUrl: z.string().max(2000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("record_page_context"),
      context: SkillRecordingPageContextSchema.omit({ id: true, at: true }).extend({
        id: z.string().min(1).max(80).optional(),
        at: z.number().int().nonnegative().optional(),
      }),
    })
    .strict(),
  z
    .object({
      action: z.literal("capture_keyframe"),
      reason: z.enum(["canvas", "drag", "state_change"]),
      pageUrl: z.string().max(2000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("update_step"),
      conversationId: z.string().min(1).max(200),
      stepId: z.string().min(1).max(80),
      note: z.string().max(400).optional(),
      isParameter: z.boolean().optional(),
      instruction: z.string().min(1).max(500).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("delete_step"),
      conversationId: z.string().min(1).max(200),
      stepId: z.string().min(1).max(80),
    })
    .strict(),
  z
    .object({
      action: z.literal("update_goal"),
      conversationId: z.string().min(1).max(200),
      goal: z.string().max(500),
    })
    .strict(),
  z
    .object({
      action: z.literal("annotate_step_effect"),
      effect: z.string().min(1).max(200),
    })
    .strict(),
  z
    .object({
      action: z.literal("append_telemetry"),
      pointerEvents: z.array(PointerTraceEventSchema).max(250).optional(),
      domSnapshot: DomSetSnapshotSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("cancel_analysis"),
      conversationId: z.string().min(1).max(200).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("learn_demonstration"),
      frames: z
        .array(
          z
            .object({
              capturedAt: z.number().finite().nonnegative(),
              dataBase64: z.string().min(1).max(2_000_000),
              mediaType: z.literal("image/jpeg").optional(),
              viewportWidth: z.number().int().positive().max(8192),
              viewportHeight: z.number().int().positive().max(8192),
              changedAreaRatio: z.number().min(0).max(1).optional(),
            })
            .strict(),
        )
        .min(1)
        .max(120),
      goal: z.string().max(500).optional(),
      pageUrl: z.string().max(2000).optional(),
    })
    .strict(),
]);
export type SkillRecordingRpcParams = z.infer<typeof SkillRecordingRpcParamsSchema>;

export interface SkillRecordingRpcResult {
  ok: boolean;
  code?: string;
  error?: string;
  state?: SkillRecordingSession | null;
  analysis?: RecordingAnalysisState | null;
  artifact?: SkillRecordingArtifact;
  episodeArtifact?: SkillRecordingArtifact;
  synthesisPrompt?: string;
  mode?: SkillRecordingFinishMode;
}

export interface SkillRecordingBroadcastMessage {
  type: typeof SKILL_RECORDING_BROADCAST_TYPE;
  state: SkillRecordingSession | null;
}

export interface SkillRecordingFinishedBroadcastMessage {
  type: typeof SKILL_RECORDING_FINISH_BROADCAST_TYPE;
  conversationId: string;
  state: SkillRecordingSession;
  synthesisPrompt: string;
  mode?: SkillRecordingFinishMode;
}

export interface SkillRecordingAnalysisBroadcastMessage {
  type: typeof SKILL_RECORDING_ANALYSIS_BROADCAST_TYPE;
  analysis: RecordingAnalysisState | null;
}
