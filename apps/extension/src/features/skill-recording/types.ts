import { z } from "zod";

export const SKILL_RECORDING_STORAGE_SESSION_KEY = "web-assist.skill-recording.session.v2";
export const SKILL_RECORDING_BROADCAST_TYPE = "web-assist:skill-recording:state";
export const SKILL_RECORDING_FINISH_BROADCAST_TYPE = "web-assist:skill-recording:finished";

export const SkillRecordingActionSchema = z.enum([
  "click",
  "hover",
  "input",
  "select",
  "check",
  "upload",
  "navigate",
  "keypress",
]);
export type SkillRecordingAction = z.infer<typeof SkillRecordingActionSchema>;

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
  })
  .strict();
export type SkillRecordingTarget = z.infer<typeof SkillRecordingTargetSchema>;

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

export const SkillRecordingSessionSchema = z
  .object({
    schemaVersion: z.literal(2),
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
    steps: z.array(SkillRecordingStepSchema).max(100),
    artifact: SkillRecordingArtifactSchema.optional(),
  })
  .strict();
export type SkillRecordingSession = z.infer<typeof SkillRecordingSessionSchema>;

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
]);
export type SkillRecordingRpcParams = z.infer<typeof SkillRecordingRpcParamsSchema>;

export interface SkillRecordingRpcResult {
  ok: boolean;
  code?: string;
  error?: string;
  state?: SkillRecordingSession | null;
  artifact?: SkillRecordingArtifact;
  synthesisPrompt?: string;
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
}
