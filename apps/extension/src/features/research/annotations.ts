import {
  type AnnotationColor,
  type AnnotationRecord,
  AnnotationRecordSchema,
  createId,
  type TextQuoteAnchor,
} from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import { normalizePageKey } from "./text-quote";

export interface CreateAnnotationInput {
  pageUrl: string;
  anchor: TextQuoteAnchor;
  color: AnnotationColor;
  note?: string;
}

export class AnnotationService {
  constructor(
    private readonly database: WebAssistDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async create(input: CreateAnnotationInput): Promise<AnnotationRecord> {
    const timestamp = this.now();
    const annotation = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: normalizePageKey(input.pageUrl),
      anchor: input.anchor,
      color: input.color,
      ...(input.note === undefined ? {} : { note: input.note }),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await this.database.annotations.put(annotation);
    return annotation;
  }

  async list(pageUrl: string): Promise<AnnotationRecord[]> {
    const stored = await this.database.annotations
      .where("pageKey")
      .equals(normalizePageKey(pageUrl))
      .toArray();
    return stored.map((annotation) => AnnotationRecordSchema.parse(annotation));
  }

  async remove(id: AnnotationRecord["id"]): Promise<void> {
    await this.database.annotations.delete(id);
  }
}
