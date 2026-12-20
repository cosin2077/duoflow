import { z } from "zod";

export const VisionMaskRectSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().nonnegative(),
    height: z.number().finite().nonnegative(),
  })
  .strict();

export const VisionVisualMarkSchema = z
  .object({
    idx: z.number().int().positive(),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().nonnegative(),
    height: z.number().finite().nonnegative(),
    category: z.enum(["close", "input", "button", "link"]),
    label: z.string().max(80).optional(),
  })
  .strict();

export const VisionRegionRectSchema = z
  .object({
    id: z.string().min(1).max(16),
    label: z.string().min(1).max(40),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().nonnegative(),
    height: z.number().finite().nonnegative(),
    markCount: z.number().int().nonnegative(),
  })
  .strict();

export const OffscreenVisionProcessFrameMessageSchema = z
  .object({
    type: z.literal("duoflow.offscreen.vision.processFrame"),
    streamId: z.string().min(1).max(128),
    imageDataUrl: z.string().min(1),
    masks: z.array(VisionMaskRectSchema).max(200),
    viewportWidth: z.number().positive(),
    viewportHeight: z.number().positive(),
    jpegQuality: z.number().int().min(30).max(95).default(65),
    maxWidth: z.number().int().min(320).max(2560).default(1280),
    visualMarks: z.array(VisionVisualMarkSchema).max(120).optional(),
    visualRegions: z.array(VisionRegionRectSchema).max(12).optional(),
    drawCoordinateGrid: z.boolean().optional(),
    canvasRects: z.array(VisionMaskRectSchema).max(20).optional(),
  })
  .strict();

export const OffscreenVisionResetStreamMessageSchema = z
  .object({
    type: z.literal("duoflow.offscreen.vision.resetStream"),
    streamId: z.string().min(1).max(128),
  })
  .strict();

export const OffscreenVisionStartTabStreamMessageSchema = z
  .object({
    type: z.literal("duoflow.offscreen.vision.startTabStream"),
    streamId: z.string().min(1).max(128),
    mediaStreamId: z.string().min(1),
    masks: z.array(VisionMaskRectSchema).max(200),
    viewportWidth: z.number().positive(),
    viewportHeight: z.number().positive(),
    maxFps: z.number().int().min(1).max(10).default(5),
    jpegQuality: z.number().int().min(30).max(95).default(65),
    maxWidth: z.number().int().min(320).max(2560).default(1280),
    visualMarks: z.array(VisionVisualMarkSchema).max(120).optional(),
    visualRegions: z.array(VisionRegionRectSchema).max(12).optional(),
    drawCoordinateGrid: z.boolean().optional(),
    canvasRects: z.array(VisionMaskRectSchema).max(20).optional(),
  })
  .strict();

export const OffscreenVisionUpdateMasksMessageSchema = z
  .object({
    type: z.literal("duoflow.offscreen.vision.updateMasks"),
    streamId: z.string().min(1).max(128),
    masks: z.array(VisionMaskRectSchema).max(200),
    viewportWidth: z.number().positive(),
    viewportHeight: z.number().positive(),
    visualMarks: z.array(VisionVisualMarkSchema).max(120).optional(),
    visualRegions: z.array(VisionRegionRectSchema).max(12).optional(),
    drawCoordinateGrid: z.boolean().optional(),
    canvasRects: z.array(VisionMaskRectSchema).max(20).optional(),
  })
  .strict();

export const OffscreenVisionStopTabStreamMessageSchema = z
  .object({
    type: z.literal("duoflow.offscreen.vision.stopTabStream"),
    streamId: z.string().min(1).max(128),
  })
  .strict();

export const OffscreenVisionPollFrameMessageSchema = z
  .object({
    type: z.literal("duoflow.offscreen.vision.pollFrame"),
    streamId: z.string().min(1).max(128),
    afterFrameId: z.number().int().nonnegative().default(0),
  })
  .strict();

export type OffscreenVisionMessage =
  | z.infer<typeof OffscreenVisionProcessFrameMessageSchema>
  | z.infer<typeof OffscreenVisionResetStreamMessageSchema>
  | z.infer<typeof OffscreenVisionStartTabStreamMessageSchema>
  | z.infer<typeof OffscreenVisionUpdateMasksMessageSchema>
  | z.infer<typeof OffscreenVisionStopTabStreamMessageSchema>
  | z.infer<typeof OffscreenVisionPollFrameMessageSchema>;

export interface OffscreenVisionProcessedFrame {
  ok: true;
  frameId: number;
  capturedAt: number;
  width: number;
  height: number;
  changedAreaRatio: number;
  changedRect?: { x: number; y: number; width: number; height: number };
  salient: boolean;
  jpegBase64: string;
  bytes: number;
}

const OFFSCREEN_VISION_PREFIX = "duoflow.offscreen.vision.";

export function isOffscreenVisionMessage(message: unknown): message is OffscreenVisionMessage {
  return (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    typeof message.type === "string" &&
    message.type.startsWith(OFFSCREEN_VISION_PREFIX)
  );
}
