import { z } from "zod";

export const DomainErrorCodeSchema = z.enum([
  "INVALID_MESSAGE",
  "INVALID_CONFIGURATION",
  "NOT_FOUND",
  "PERMISSION_DENIED",
  "APPROVAL_REQUIRED",
  "STALE_TOOL_DEFINITION",
  "TOOL_TIMEOUT",
  "USER_STOPPED",
  "CONVERSATION_BUSY",
  "STALE_TARGET",
  "STALE_CURSOR",
  "UNSUPPORTED_PAGE",
  "PROTECTED_TARGET",
  "PROVIDER_ERROR",
  "PROVIDER_TIMEOUT",
  "DEBUGGER_DETACHED",
  "COMPANION_UNAVAILABLE",
  "UNCERTAIN_SIDE_EFFECT",
  "QUOTA_EXCEEDED",
  "REVISION_CONFLICT",
  "ABORTED",
  "INTERNAL",
]);

export const DomainErrorSchema = z
  .object({
    code: DomainErrorCodeSchema,
    message: z.string().min(1),
    retryable: z.boolean(),
    details: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type DomainErrorCode = z.infer<typeof DomainErrorCodeSchema>;
export type DomainError = z.infer<typeof DomainErrorSchema>;

export function domainError(
  code: DomainErrorCode,
  message: string,
  retryable = false,
  details?: Record<string, unknown>,
): DomainError {
  return DomainErrorSchema.parse({ code, message, retryable, ...(details ? { details } : {}) });
}
