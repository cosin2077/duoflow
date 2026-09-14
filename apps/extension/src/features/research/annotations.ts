import {
  type AnnotationColor,
  type AnnotationRecord,
  AnnotationRecordSchema,
  createId,
  domainError,
  PageAnnotationRecordSchema,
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
    const pageAnnotation = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: annotation.id,
      pageKey: annotation.pageKey,
      target: {
        kind: "text",
        anchor: {
          exact: annotation.anchor.exact,
          prefix: annotation.anchor.prefix,
          suffix: annotation.anchor.suffix,
          startHint: annotation.anchor.start,
          endHint: annotation.anchor.end,
        },
      },
      presentation: {
        style: annotation.note === undefined ? "highlight" : "note",
        color: annotation.color === "red" ? "auto" : annotation.color,
      },
      ...(annotation.note === undefined
        ? {}
        : { content: { sections: [{ markdown: annotation.note }] } }),
      purpose: annotation.note === undefined ? "highlight" : "note",
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      provenance: { source: "user" },
      tombstone: false,
    });
    await this.database.transaction(
      "rw",
      this.database.annotations,
      this.database.pageAnnotations,
      async () => {
        await this.database.annotations.put(annotation);
        await this.database.pageAnnotations.put(pageAnnotation);
      },
    );
    return annotation;
  }

  async list(pageUrl: string): Promise<AnnotationRecord[]> {
    const stored = await this.database.annotations
      .where("pageKey")
      .equals(normalizePageKey(pageUrl))
      .toArray();
    return stored.map((annotation) => AnnotationRecordSchema.parse(annotation));
  }

  async listSite(pageUrl: string): Promise<AnnotationRecord[]> {
    const origin = new URL(normalizePageKey(pageUrl)).origin;
    const stored = await this.database.annotations.toArray();
    return stored
      .filter((annotation) => new URL(annotation.pageKey).origin === origin)
      .map((annotation) => AnnotationRecordSchema.parse(annotation));
  }

  async remove(id: AnnotationRecord["id"], pageUrl: string): Promise<void> {
    await this.requirePage(id, pageUrl);
    await this.database.transaction(
      "rw",
      this.database.annotations,
      this.database.pageAnnotations,
      async () => {
        await this.database.annotations.delete(id);
        const pageAnnotationInput = await this.database.pageAnnotations.get(id);
        if (pageAnnotationInput !== undefined) {
          const pageAnnotation = PageAnnotationRecordSchema.parse(pageAnnotationInput);
          const timestamp = this.now();
          await this.database.pageAnnotations.put(
            PageAnnotationRecordSchema.parse({
              ...pageAnnotation,
              revision: pageAnnotation.revision + 1,
              updatedAt: timestamp,
              tombstone: true,
              deletedAt: timestamp,
            }),
          );
        }
      },
    );
  }

  async update(
    id: AnnotationRecord["id"],
    input: { color?: AnnotationColor; note?: string },
    pageUrl: string,
  ): Promise<AnnotationRecord> {
    const current = await this.requirePage(id, pageUrl);
    const annotation = AnnotationRecordSchema.parse({
      ...current,
      ...(input.color === undefined ? {} : { color: input.color }),
      ...(input.note === undefined ? {} : { note: input.note }),
      updatedAt: this.now(),
    });
    await this.database.transaction(
      "rw",
      this.database.annotations,
      this.database.pageAnnotations,
      async () => {
        await this.database.annotations.put(annotation);
        const pageAnnotationInput = await this.database.pageAnnotations.get(id);
        if (pageAnnotationInput !== undefined) {
          const pageAnnotation = PageAnnotationRecordSchema.parse(pageAnnotationInput);
          const note = input.note ?? current.note;
          await this.database.pageAnnotations.put(
            PageAnnotationRecordSchema.parse({
              ...pageAnnotation,
              presentation: {
                style: note === undefined ? "highlight" : "note",
                color: annotation.color === "red" ? "auto" : annotation.color,
              },
              ...(note === undefined
                ? { content: undefined, purpose: "highlight" }
                : { content: { sections: [{ markdown: note }] }, purpose: "note" }),
              revision: pageAnnotation.revision + 1,
              updatedAt: annotation.updatedAt,
            }),
          );
        }
      },
    );
    return annotation;
  }

  private async requirePage(
    id: AnnotationRecord["id"],
    pageUrl: string,
  ): Promise<AnnotationRecord> {
    const current = await this.database.annotations.get(id);
    if (!current) throw domainError("NOT_FOUND", "Annotation not found");
    if (current.pageKey !== normalizePageKey(pageUrl)) {
      throw domainError("STALE_TARGET", "Annotation does not belong to the current page");
    }
    return AnnotationRecordSchema.parse(current);
  }
}
