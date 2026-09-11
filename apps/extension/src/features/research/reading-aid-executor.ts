import {
  domainError,
  type ReadingAidCandidate,
  type ReadingAidRecord,
  type TextQuoteAnchor,
} from "@web-assist/contracts";

import { createDocumentIdentity, type DocumentIdentity } from "../../content/document-identity";
import { ResearchAnchorRenderer } from "./annotation-renderer";
import type { ReadingAidLocation } from "./reading-aids";
import { normalizePageKey, resolveTextQuoteMatch } from "./text-quote";

export interface ReadingAidPageExecutor {
  readonly identity: DocumentIdentity;
  locate(candidate: ReadingAidCandidate): ReadingAidLocation;
  render(record: ReadingAidRecord, anchor?: TextQuoteAnchor): void;
  clear(): void;
}

export function createReadingAidPageExecutor(
  pageDocument: Document = document,
  identity: DocumentIdentity = createDocumentIdentity(),
): ReadingAidPageExecutor {
  const renderer = new ResearchAnchorRenderer();
  const assertDocument = () => {
    if (pageDocument !== document && pageDocument.defaultView !== window) {
      throw domainError("STALE_TARGET", "阅读辅助目标文档已被替换");
    }
  };
  return {
    identity,
    locate(candidate) {
      assertDocument();
      const match = resolveTextQuoteMatch(
        {
          exact: candidate.text,
          ...(candidate.before === undefined ? {} : { prefix: candidate.before }),
          ...(candidate.after === undefined ? {} : { suffix: candidate.after }),
        },
        pageDocument.body,
      );
      if (match.status === "found") return { status: "found", anchor: match.anchor };
      if (match.status === "ambiguous") return { status: "ambiguous", matches: match.matches };
      return { status: "missing" };
    },
    render(record, anchor) {
      assertDocument();
      const currentUrl = pageDocument.defaultView?.location.href;
      if (!currentUrl || record.pageKey !== normalizePageKey(currentUrl)) {
        throw domainError("STALE_TARGET", "阅读辅助记录不属于当前页面");
      }
      const unresolved = renderer.render(
        [
          anchor === undefined
            ? record
            : {
                ...record,
                anchor,
              },
        ],
        pageDocument.body,
      );
      if (unresolved.some(({ id }) => id === record.id)) {
        throw domainError("STALE_TARGET", "原文无法唯一定位，阅读辅助未显示");
      }
    },
    clear() {
      renderer.clear();
    },
  };
}
