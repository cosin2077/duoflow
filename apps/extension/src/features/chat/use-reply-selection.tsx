import type { CanonicalMessage } from "@duoflow/contracts";
import { Copy, CornerUpLeft } from "lucide-react";
import { type RefObject, useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { normalizeSelectionText } from "../../platform/page-selection";
import { copyText } from "./conversation-download";

export interface ReplySelectionState {
  messageId: CanonicalMessage["id"];
  text: string;
  left: number;
  top: number;
}

export function useReplySelection({
  scrollWrapRef,
  scrollBoundaryRef,
  conversationKey,
  onQuoteReply,
}: {
  scrollWrapRef: RefObject<HTMLDivElement | null>;
  scrollBoundaryRef: RefObject<HTMLDivElement | null>;
  conversationKey: string;
  onQuoteReply?: ((quote: { messageId: CanonicalMessage["id"]; text: string }) => void) | undefined;
}) {
  const [replySelection, setReplySelection] = useState<ReplySelectionState>();

  useEffect(() => {
    if (!onQuoteReply) {
      setReplySelection(undefined);
      return;
    }
    const readSelection = (): Selection | null => {
      const root = scrollWrapRef.current?.getRootNode();
      if (
        root &&
        "getSelection" in root &&
        typeof (root as { getSelection?: () => Selection | null }).getSelection === "function"
      ) {
        const shadowSel = (root as { getSelection: () => Selection | null }).getSelection();
        if (shadowSel && shadowSel.rangeCount > 0) return shadowSel;
      }
      return document.getSelection();
    };
    const syncReplySelection = () => {
      const boundary = scrollBoundaryRef.current;
      const wrap = scrollWrapRef.current;
      if (!boundary || !wrap) {
        setReplySelection(undefined);
        return;
      }
      const selection = readSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        setReplySelection(undefined);
        return;
      }
      const range = selection.getRangeAt(0);
      const toElement = (node: Node): Element | null =>
        node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
      const startEl = toElement(range.startContainer);
      const endEl = toElement(range.endContainer);
      if (!startEl || !endEl || !boundary.contains(startEl) || !boundary.contains(endEl)) {
        setReplySelection(undefined);
        return;
      }
      if (
        startEl.closest(
          "button, input, textarea, .wa-message-actions, .wa-reply-selection-popover",
        ) ||
        endEl.closest("button, input, textarea, .wa-message-actions, .wa-reply-selection-popover")
      ) {
        setReplySelection(undefined);
        return;
      }
      const startMessage = startEl.closest<HTMLElement>("li.wa-message-assistant[data-message-id]");
      const endMessage = endEl.closest<HTMLElement>("li.wa-message-assistant[data-message-id]");
      const messageId = startMessage?.dataset.messageId as CanonicalMessage["id"] | undefined;
      if (!startMessage || startMessage !== endMessage || !messageId) {
        setReplySelection(undefined);
        return;
      }
      const text = normalizeSelectionText(selection.toString());
      if (!text) {
        setReplySelection(undefined);
        return;
      }
      const rect =
        typeof range.getBoundingClientRect === "function"
          ? range.getBoundingClientRect()
          : startEl.getBoundingClientRect();
      const wrapRect = wrap.getBoundingClientRect();
      const halfWidth = 76;
      const rawLeft =
        rect.width > 0 || rect.height > 0
          ? rect.left + rect.width / 2 - wrapRect.left
          : wrapRect.width / 2;
      const left = Math.min(
        Math.max(halfWidth, rawLeft),
        Math.max(halfWidth, wrapRect.width - halfWidth),
      );
      const rawTop = rect.width > 0 || rect.height > 0 ? rect.top - wrapRect.top - 36 : 12;
      const top =
        rawTop >= 6
          ? rawTop
          : Math.min(
              Math.max(6, rect.bottom - wrapRect.top + 6),
              Math.max(6, wrapRect.height - 38),
            );
      setReplySelection({ messageId, text, left, top });
    };
    const onSelectionChange = () => {
      const selection = readSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        setReplySelection(undefined);
      }
    };
    const boundary = scrollBoundaryRef.current;
    boundary?.addEventListener("pointerup", syncReplySelection);
    boundary?.addEventListener("keyup", syncReplySelection);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      boundary?.removeEventListener("pointerup", syncReplySelection);
      boundary?.removeEventListener("keyup", syncReplySelection);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [onQuoteReply, scrollBoundaryRef, scrollWrapRef]);

  useEffect(() => {
    void conversationKey;
    setReplySelection(undefined);
  }, [conversationKey]);

  return { replySelection, setReplySelection };
}

export function ReplySelectionPopover({
  replySelection,
  onQuoteReply,
  onClear,
}: {
  replySelection: ReplySelectionState;
  onQuoteReply(quote: { messageId: CanonicalMessage["id"]; text: string }): void;
  onClear(): void;
}) {
  const { t } = useI18n();
  return (
    <div
      className="wa-reply-selection-popover"
      role="toolbar"
      aria-label={t("chat.quoteReply.toolbarAria")}
      style={{ left: `${replySelection.left}px`, top: `${replySelection.top}px` }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        className="wa-reply-selection-btn is-primary"
        onClick={() => {
          onQuoteReply({
            messageId: replySelection.messageId,
            text: replySelection.text,
          });
          document.getSelection()?.removeAllRanges();
          onClear();
        }}
      >
        <CornerUpLeft aria-hidden="true" size={12} />
        <span>{t("chat.quoteReply.action")}</span>
      </button>
      <span className="wa-reply-selection-divider" aria-hidden="true" />
      <button
        type="button"
        className="wa-reply-selection-btn"
        onClick={() => {
          void copyText(replySelection.text);
          document.getSelection()?.removeAllRanges();
          onClear();
        }}
      >
        <Copy aria-hidden="true" size={12} />
        <span>{t("chat.quoteReply.copy")}</span>
      </button>
    </div>
  );
}
