import { z } from "zod";
import {
  MAX_ARCHIVE_CHUNK_BYTES,
  MAX_ARCHIVE_PART_BYTES,
  MAX_ARCHIVE_PART_CHUNKS,
} from "../shared/archive-limits.js";

export {
  MAX_ARCHIVE_CHUNK_BODY_BYTES,
  MAX_ARCHIVE_CHUNK_BYTES,
  MAX_ARCHIVE_MANIFEST_BODY_BYTES,
} from "../shared/archive-limits.js";

export const ArchiveChunkHashSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const ArchiveChunkReferenceSchema = z
  .object({
    hash: ArchiveChunkHashSchema,
    bytes: z.number().int().positive().max(MAX_ARCHIVE_CHUNK_BYTES),
  })
  .strict();

export type ArchiveChunkReference = z.infer<typeof ArchiveChunkReferenceSchema>;

export const ArchivePartSchema = z
  .object({
    bytes: z.number().int().positive().max(MAX_ARCHIVE_PART_BYTES),
    chunks: z.array(ArchiveChunkReferenceSchema).min(1).max(MAX_ARCHIVE_PART_CHUNKS),
  })
  .strict();

export type ArchivePart = z.infer<typeof ArchivePartSchema>;
