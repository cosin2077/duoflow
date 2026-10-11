import { z } from "zod";

export const ScreenshotToolMetadataSchema = z.object({
  width: z.number().int().positive().max(16384).optional(),
  height: z.number().int().positive().max(20000).optional(),
  area: z.enum(["viewport", "fullpage", "element"]).optional(),
  coord_space: z.enum(["viewport", "fullpage", "element"]).optional(),
  coord_scale: z.number().positive().max(10000).optional(),
  coord_scale_y: z.number().positive().max(10000).optional(),
  origin_x: z.number().min(-10000000).max(10000000).optional(),
  origin_y: z.number().min(-10000000).max(10000000).optional(),
  question: z.string().max(4000).optional(),
  visionSummary: z.string().max(20000).optional(),
  visionError: z.string().max(2000).optional(),
});

/** Images may be returned directly or inside the call_script receipt. */
export function getToolImageResult(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.resultType === "asset" || record.resultType === "screenshot") return record;
  if (typeof record.id !== "string" || !["string", "number"].includes(typeof record.revision))
    return undefined;
  const result = record.result;
  if (!result || typeof result !== "object" || Array.isArray(result)) return undefined;
  const image = result as Record<string, unknown>;
  return image.resultType === "asset" || image.resultType === "screenshot" ? image : undefined;
}

export const MAX_IMAGE_OBSERVATION_BYTES = 20 * 1024 * 1024;

/** Self-contained so the same predicate can be embedded in an isolated USER_SCRIPT. */
export function isImageToolObservation(observation: string): boolean {
  if (observation.length > 20 * 1024 * 1024) return false;
  try {
    const value: unknown = JSON.parse(observation);
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    let image = value as Record<string, unknown>;
    if (typeof image.id === "string" && ["string", "number"].includes(typeof image.revision)) {
      if (Object.keys(image).some((key) => !["ok", "id", "revision", "result"].includes(key)))
        return false;
      if (!image.result || typeof image.result !== "object" || Array.isArray(image.result))
        return false;
      image = image.result as Record<string, unknown>;
    }
    if (!["asset", "screenshot"].includes(String(image.resultType))) return false;
    if (image.kind !== undefined && image.kind !== "image") return false;
    const dataUrl = typeof image.dataUrl === "string" ? image.dataUrl : "";
    if (dataUrl) {
      if (!/^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/iu.test(dataUrl)) return false;
    } else {
      if (typeof image.url !== "string") return false;
      const url = new URL(image.url);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return false;
    }
    return new TextEncoder().encode(observation).byteLength <= 20 * 1024 * 1024;
  } catch {
    return false;
  }
}
