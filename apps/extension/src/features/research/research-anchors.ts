import {
  createId,
  type NewResearchAnchor,
  type ReadingAidResult,
  type ResearchAnchorRecord,
  ResearchAnchorRecordSchema,
} from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import { normalizePageKey } from "./text-quote";

export class ResearchAnchorService {
  constructor(
    private readonly database: WebAssistDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async create(input: NewResearchAnchor): Promise<ResearchAnchorRecord> {
    const timestamp = this.now();
    const { pageUrl, ...payload } = input;
    const record = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      ...payload,
      pageKey: normalizePageKey(pageUrl),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await this.database.researchAnchors.put(record);
    return record;
  }

  async list(pageUrl: string): Promise<ResearchAnchorRecord[]> {
    const records = await this.database.researchAnchors
      .where("pageKey")
      .equals(normalizePageKey(pageUrl))
      .sortBy("createdAt");
    return records.map((record) => ResearchAnchorRecordSchema.parse(record));
  }

  async listSite(pageUrl: string): Promise<ResearchAnchorRecord[]> {
    const origin = new URL(normalizePageKey(pageUrl)).origin;
    const records = await this.database.researchAnchors.toArray();
    return records
      .filter((record) => new URL(record.pageKey).origin === origin)
      .map((record) => ResearchAnchorRecordSchema.parse(record));
  }

  async remove(id: ResearchAnchorRecord["id"]): Promise<void> {
    await this.database.researchAnchors.delete(id);
  }

  async updateTranslation(
    id: ResearchAnchorRecord["id"],
    input: {
      content: string;
      model: string;
      readingAid?: ReadingAidResult | null;
    },
  ): Promise<ResearchAnchorRecord> {
    return this.database.transaction("rw", this.database.researchAnchors, async () => {
      const current = await this.database.researchAnchors.get(id);
      if (current?.kind !== "translation" && current?.kind !== "explanation") {
        throw new Error("阅读辅助记录不存在");
      }
      const nextRecord: Record<string, unknown> = {
        ...current,
        content: input.content,
        model: input.model,
        updatedAt: this.now(),
        ...(input.readingAid === null || input.readingAid === undefined
          ? {}
          : { kind: input.readingAid.kind }),
      };
      if (input.readingAid !== undefined) {
        delete nextRecord.translation;
        delete nextRecord.explanation;
        delete nextRecord.sources;
        if (input.readingAid?.translation !== undefined) {
          nextRecord.translation = input.readingAid.translation;
        }
        if (input.readingAid?.explanation !== undefined) {
          nextRecord.explanation = input.readingAid.explanation;
        }
        if (input.readingAid) nextRecord.sources = input.readingAid.sources;
      }
      const next = ResearchAnchorRecordSchema.parse(nextRecord);
      await this.database.researchAnchors.put(next);
      return next;
    });
  }
}
