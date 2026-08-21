import {
  type AnnotationColor,
  type AnnotationRecord,
  AnnotationRecordSchema,
  type TextQuoteAnchor,
} from "@web-assist/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";

export interface ResearchSource {
  listAnnotations(pageUrl: string): Promise<AnnotationRecord[]>;
  createAnnotation(input: {
    pageUrl: string;
    anchor: TextQuoteAnchor;
    color: AnnotationColor;
    note?: string;
  }): Promise<AnnotationRecord>;
  updateAnnotation(
    id: AnnotationRecord["id"],
    input: { color?: AnnotationColor; note?: string },
  ): Promise<AnnotationRecord>;
  deleteAnnotation(id: AnnotationRecord["id"]): Promise<void>;
  complete(
    input:
      | { kind: "translate"; text: string; targetLanguage: string; pageUrl: string }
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
  async updateAnnotation(id, input) {
    return AnnotationRecordSchema.parse(
      await createChromeRpcClient().call("research.annotation.update", { id, ...input }),
    );
  },
  async deleteAnnotation(id) {
    await createChromeRpcClient().call("research.annotation.delete", { id });
  },
  async complete(input) {
    return createChromeRpcClient().call("research.complete", input);
  },
};
