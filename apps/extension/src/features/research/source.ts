import {
  type AnnotationColor,
  type AnnotationRecord,
  AnnotationRecordSchema,
  type NewResearchAnchor,
  type ResearchAnchorRecord,
  ResearchAnchorRecordSchema,
  type TextQuoteAnchor,
} from "@web-assist/contracts";
import { z } from "zod";

import { createChromeRpcClient } from "../../platform/messaging/client";

export interface ResearchSource {
  listAnnotations(pageUrl: string): Promise<AnnotationRecord[]>;
  listResearchAnchors(pageUrl: string): Promise<ResearchAnchorRecord[]>;
  listLibrary(pageUrl: string): Promise<{
    annotations: AnnotationRecord[];
    researchAnchors: ResearchAnchorRecord[];
  }>;
  createAnnotation(input: {
    pageUrl: string;
    anchor: TextQuoteAnchor;
    color: AnnotationColor;
    note?: string;
  }): Promise<AnnotationRecord>;
  updateAnnotation(
    id: AnnotationRecord["id"],
    input: { color?: AnnotationColor; note?: string },
    pageUrl: string,
  ): Promise<AnnotationRecord>;
  deleteAnnotation(id: AnnotationRecord["id"], pageUrl: string): Promise<void>;
  createResearchAnchor(input: NewResearchAnchor): Promise<ResearchAnchorRecord>;
  updateResearchTranslation(
    id: ResearchAnchorRecord["id"],
    input: { content: string; model: string },
  ): Promise<ResearchAnchorRecord>;
  deleteResearchAnchor(id: ResearchAnchorRecord["id"]): Promise<void>;
  complete(
    input:
      | { kind: "translate"; text: string; targetLanguage: string; pageUrl: string }
      | { kind: "explain"; text: string; pageUrl: string }
      | { kind: "ask"; text: string; question: string; pageUrl: string },
  ): Promise<{ text: string; model: string }>;
}

export const chromeResearchSource: ResearchSource = {
  async listAnnotations(pageUrl) {
    const result = await createChromeRpcClient().call<unknown[]>("research.annotation.list", {
      pageUrl,
    });
    return result.map((annotation) => AnnotationRecordSchema.parse(annotation));
  },
  async createAnnotation(input) {
    return AnnotationRecordSchema.parse(
      await createChromeRpcClient().call("research.annotation.create", input),
    );
  },
  async listResearchAnchors(pageUrl) {
    const result = await createChromeRpcClient().call<unknown[]>("research.anchor.list", {
      pageUrl,
    });
    return result.map((record) => ResearchAnchorRecordSchema.parse(record));
  },
  async listLibrary(pageUrl) {
    const result = z
      .object({
        annotations: z.array(AnnotationRecordSchema),
        researchAnchors: z.array(ResearchAnchorRecordSchema),
      })
      .strict()
      .parse(
        await createChromeRpcClient().call("research.library.list", {
          pageUrl,
        }),
      );
    return result;
  },
  async updateAnnotation(id, input, pageUrl) {
    return AnnotationRecordSchema.parse(
      await createChromeRpcClient().call("research.annotation.update", { id, pageUrl, ...input }),
    );
  },
  async deleteAnnotation(id, pageUrl) {
    await createChromeRpcClient().call("research.annotation.delete", { id, pageUrl });
  },
  async createResearchAnchor(input) {
    return ResearchAnchorRecordSchema.parse(
      await createChromeRpcClient().call("research.anchor.create", input),
    );
  },
  async updateResearchTranslation(id, input) {
    return ResearchAnchorRecordSchema.parse(
      await createChromeRpcClient().call("research.anchor.update-translation", { id, ...input }),
    );
  },
  async deleteResearchAnchor(id) {
    await createChromeRpcClient().call("research.anchor.delete", { id });
  },
  async complete(input) {
    return createChromeRpcClient().call("research.complete", input);
  },
};
