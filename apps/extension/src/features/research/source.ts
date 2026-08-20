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
};
