import type {
  AnnotationColor,
  AnnotationRecord,
  ConversationId,
  ResearchAnchorRecord,
  TextQuoteAnchor,
} from "@duoflow/contracts";
import { readingAidTranslation } from "@duoflow/contracts";

import { normalizePageKey } from "./text-quote";

export type ClipKind = "highlight" | "note" | "translation" | "explanation" | "conversation";
export type ClipScope = "page" | "site";

export interface ClipEntry {
  id: string;
  sourceId: AnnotationRecord["id"] | ResearchAnchorRecord["id"];
  kind: ClipKind;
  pageKey: string;
  text: string;
  detail: string;
  createdAt: number;
  currentPage: boolean;
  currentSite: boolean;
  color?: AnnotationColor;
  conversationId?: ConversationId;
  conversationAvailable?: boolean;
  locatable?: boolean;
}

export interface ClipFilterState {
  scope: ClipScope;
  kind: ClipKind | "all";
  query: string;
}

export function buildClipEntries(input: {
  annotations: readonly AnnotationRecord[];
  researchAnchors: readonly ResearchAnchorRecord[];
  currentPageUrl: string;
  conversationTitles?: ReadonlyMap<ConversationId, string>;
  isLocatable?: (anchor: TextQuoteAnchor) => boolean;
}): ClipEntry[] {
  const currentPage = normalizePageKey(input.currentPageUrl);
  const currentOrigin = new URL(currentPage).origin;
  const pageState = (pageKey: string) => ({
    currentPage: pageKey === currentPage,
    currentSite: new URL(pageKey).origin === currentOrigin,
  });
  const locationState = (pageKey: string, anchor: TextQuoteAnchor) =>
    pageKey === currentPage && input.isLocatable ? { locatable: input.isLocatable(anchor) } : {};
  return [
    ...input.annotations.map(
      (annotation): ClipEntry => ({
        id: `annotation:${annotation.id}`,
        sourceId: annotation.id,
        kind: annotation.note?.trim() ? "note" : "highlight",
        pageKey: annotation.pageKey,
        text: annotation.anchor.exact,
        detail: annotation.note?.trim() ?? "",
        color: annotation.color,
        createdAt: annotation.createdAt,
        ...locationState(annotation.pageKey, annotation.anchor),
        ...pageState(annotation.pageKey),
      }),
    ),
    ...input.researchAnchors.map((anchor): ClipEntry => {
      if (anchor.kind === "agent") {
        return {
          id: `conversation:${anchor.id}`,
          sourceId: anchor.id,
          kind: "conversation",
          pageKey: anchor.pageKey,
          text: anchor.anchor.exact,
          detail: input.conversationTitles?.get(anchor.conversationId) ?? "Inline Agent 对话",
          createdAt: anchor.updatedAt,
          conversationId: anchor.conversationId,
          conversationAvailable: input.conversationTitles?.has(anchor.conversationId) ?? true,
          ...locationState(anchor.pageKey, anchor.anchor),
          ...pageState(anchor.pageKey),
        };
      }
      const kind = anchor.kind;
      const translation = readingAidTranslation(anchor);
      const cleanExplanation = anchor.explanation?.trim();
      const formatReadingAidDetail = () => {
        if (kind === "explanation") {
          const body = cleanExplanation || translation || "";
          if (!body) return "";
          return /^(?:释义|解释)[：:]/u.test(body) ? body : `释义：${body}`;
        }
        return [
          translation ? `译文：${translation}` : "",
          cleanExplanation ? `释义：${cleanExplanation}` : "",
        ]
          .filter(Boolean)
          .join("\n");
      };
      return {
        id: `${kind}:${anchor.id}`,
        sourceId: anchor.id,
        kind,
        pageKey: anchor.pageKey,
        text: anchor.anchor.exact,
        detail: formatReadingAidDetail(),
        createdAt: anchor.updatedAt,
        ...locationState(anchor.pageKey, anchor.anchor),
        ...pageState(anchor.pageKey),
      };
    }),
  ].sort((left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id));
}

export function filterClipEntries(
  entries: readonly ClipEntry[],
  state: ClipFilterState,
): ClipEntry[] {
  const query = state.query.trim().toLocaleLowerCase();
  return entries.filter((entry) => {
    if (state.scope === "page" ? !entry.currentPage : !entry.currentSite) return false;
    if (state.kind !== "all" && entry.kind !== state.kind) return false;
    if (!query) return true;
    return [entry.text, entry.detail, entry.pageKey].some((value) =>
      value.toLocaleLowerCase().includes(query),
    );
  });
}
