import {
  type AnnotationColor,
  type AnnotationRecord,
  AnnotationRecordSchema,
  createId,
  domainError,
  type PageAnnotationPresentation,
  PageAnnotationRecordSchema,
  type TextQuoteAnchor,
} from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import { normalizePageKey } from "./text-quote";

export const V3_ANNOTATION_COLORS = ["yellow", "green", "blue", "pink"] as const;

export type V3AnnotationColor = (typeof V3_ANNOTATION_COLORS)[number];

/**
 * The legacy palette advertises "red" while the V3 store has no red slot, so a red write used to be
 * coerced to "auto" and then read back as "yellow" — the user's choice vanished after one round
 * trip. Refusing it at the write edge keeps every stored color round-tripping unchanged and tells
 * the caller which colors actually survive, instead of letting the readback path guess.
 */
export function requireV3Color(color: AnnotationColor): V3AnnotationColor {
  if (color === "red") {
    throw domainError(
      "INVALID_MESSAGE",
      `标注颜色不支持 red；可用颜色：${V3_ANNOTATION_COLORS.join("、")}`,
    );
  }
  return color;
}

// "auto" means "theme default", which the V3 renderer paints with the same swatch it uses for
// yellow. Typing this as a total record over the V3 union means a newly added V3 color fails
// typecheck until its legacy rendering is decided, rather than silently falling back to yellow.
//
// Known, deliberate data loss: rows written before red was rejected at the write edge stored red as
// "auto", and an "auto" row cannot be told apart from one where the user genuinely picked the
// theme default. So an "auto" annotation that was originally red now renders yellow forever. It is
// not backfilled on purpose — guessing would rewrite records that were never red — which is why the
// library can contain "auto" while the pickers offer no swatch that produces it.
const LEGACY_COLOR_BY_V3: Record<PageAnnotationPresentation["color"], V3AnnotationColor> = {
  auto: "yellow",
  yellow: "yellow",
  green: "green",
  blue: "blue",
  pink: "pink",
};

export function legacyColorOf(color: PageAnnotationPresentation["color"]): V3AnnotationColor {
  return LEGACY_COLOR_BY_V3[color];
}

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
    const color = requireV3Color(input.color);
    const annotation = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: normalizePageKey(input.pageUrl),
      anchor: input.anchor,
      color,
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
        color,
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
    // pageKey is not indexed by origin, so this filter has to walk the table; that is why one
    // unparseable pageKey must be skipped rather than allowed to fail the whole site query.
    // Annotations are stored newest-last, so read them in reverse for a useful ordering.
    const stored = await this.database.annotations.reverse().toArray();
    const matches: AnnotationRecord[] = [];
    for (const annotation of stored) {
      let annotationOrigin: string;
      try {
        annotationOrigin = new URL(annotation.pageKey).origin;
      } catch {
        continue;
      }
      if (annotationOrigin !== origin) continue;
      matches.push(AnnotationRecordSchema.parse(annotation));
    }
    return matches;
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
    const color = input.color === undefined ? undefined : requireV3Color(input.color);
    const annotation = AnnotationRecordSchema.parse({
      ...current,
      ...(color === undefined ? {} : { color }),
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
                // V3 owns the V3 row's color: falling back to the legacy row would downgrade a
                // stored "auto" to a concrete color on an edit that never touched the color.
                color: color ?? pageAnnotation.presentation.color,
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
