import type {
  AnnotationColor,
  AnnotationRecord,
  ConversationId,
  ResearchAnchorRecord,
  TextQuoteAnchor,
} from "@web-assist/contracts";

import { normalizePageKey } from "./text-quote";

export type ClipKind = "highlight" | "note" | "translation" | "conversation";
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
    ...input.researchAnchors.map(
      (anchor): ClipEntry => ({
        id: `${anchor.kind === "translation" ? "translation" : "conversation"}:${anchor.id}`,
        sourceId: anchor.id,
        kind: anchor.kind === "translation" ? "translation" : "conversation",
        pageKey: anchor.pageKey,
        text: anchor.anchor.exact,
        detail:
          anchor.kind === "translation"
            ? anchor.content
            : (input.conversationTitles?.get(anchor.conversationId) ?? "Inline Agent 对话"),
        createdAt: anchor.updatedAt,
        ...(anchor.kind === "agent" ? { conversationId: anchor.conversationId } : {}),
        ...(anchor.kind === "agent"
          ? { conversationAvailable: input.conversationTitles?.has(anchor.conversationId) ?? true }
          : {}),
        ...locationState(anchor.pageKey, anchor.anchor),
        ...pageState(anchor.pageKey),
      }),
    ),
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
