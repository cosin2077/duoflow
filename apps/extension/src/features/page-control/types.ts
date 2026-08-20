import type { DomainErrorCode } from "@web-assist/contracts";
import { z } from "zod";

export const SnapshotCommandSchema = z.object({ type: z.literal("snapshot") }).strict();
export const ClickCommandSchema = z
  .object({
    type: z.literal("click"),
    index: z.number().int().positive(),
    revision: z.number().int().positive(),
  })
  .strict();
export const InputCommandSchema = z
  .object({
    type: z.literal("input"),
    index: z.number().int().positive(),
    revision: z.number().int().positive(),
    value: z.string(),
  })
  .strict();
export const PageCommandSchema = z.discriminatedUnion("type", [
  SnapshotCommandSchema,
  ClickCommandSchema,
  InputCommandSchema,
]);

export type ClickCommand = Omit<z.infer<typeof ClickCommandSchema>, "type">;
export type InputCommand = Omit<z.infer<typeof InputCommandSchema>, "type">;
export type PageCommand = z.infer<typeof PageCommandSchema>;

export interface SnapshotNode {
  index: number;
  tag: string;
  role: string;
  name: string;
  value?: string;
  disabled?: boolean;
  frameBoundary?: boolean;
}

export interface PageSnapshot {
  documentId: string;
  revision: number;
  url: string;
  title: string;
  nodes: SnapshotNode[];
}

export class PageControlError extends Error {
  readonly code: Extract<DomainErrorCode, "STALE_TARGET" | "PERMISSION_DENIED" | "NOT_FOUND">;

  constructor(
    code: Extract<DomainErrorCode, "STALE_TARGET" | "PERMISSION_DENIED" | "NOT_FOUND">,
    message: string,
  ) {
    super(message);
    this.name = "PageControlError";
    this.code = code;
  }
}
