import type { CanonicalMessage } from "@duoflow/contracts";
import { ChevronDown, ChevronUp } from "lucide-react";
import { memo, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { MessageActionResult } from "./MessageList";
import { SafeMarkdown } from "./SafeMarkdown";

function MessageContentParagraph({ children }: { children?: ReactNode }) {
  return <p className="wa-message-content">{children}</p>;
}

const ASSISTANT_MARKDOWN_COMPONENTS = { p: MessageContentParagraph };

/** Streaming UI re-renders are throttled to this cadence; idle messages parse once. */
const STREAM_CONTENT_SYNC_INTERVAL_MS = 250;

export const CollapsibleAssistantContent = memo(
  function CollapsibleAssistantContent({
    message,
    streaming,
    onToggle,
  }: {
    message: CanonicalMessage;
    streaming: boolean;
    onToggle?: ((message: CanonicalMessage, collapsed: boolean) => MessageActionResult) | undefined;
  }) {
    const contentRef = useRef<HTMLDivElement>(null);
    const [long, setLong] = useState(false);
    const [collapsed, setCollapsed] = useState(message.collapsed ?? true);
    const [contentHeight, setContentHeight] = useState(0);
    /** True only while the 220ms max-height transition runs; the cap is released afterwards. */
    const [expanding, setExpanding] = useState(false);
    const expandTimer = useRef<number | undefined>(undefined);
    const [saving, setSaving] = useState(false);
    const { t, locale } = useI18n();
    const isZh = locale.toLowerCase().startsWith("zh");
    const contentId = useId();
    // The streaming message grows per checkpoint; re-parsing the whole markdown on every one is
    // the dominant CPU cost of a running turn. Show content on a bounded cadence instead: one
    // leading sync, then at most one trailing sync per window with the newest text.
    const [displayedContent, setDisplayedContent] = useState(message.content);
    const lastSyncAtRef = useRef(0);
    const syncTimerRef = useRef<number | undefined>(undefined);
    const latestContentRef = useRef(message.content);
    useEffect(() => {
      latestContentRef.current = message.content;
      if (!streaming) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = undefined;
        setDisplayedContent(message.content);
        return;
      }
      const elapsed = Date.now() - lastSyncAtRef.current;
      if (elapsed >= STREAM_CONTENT_SYNC_INTERVAL_MS) {
        lastSyncAtRef.current = Date.now();
        setDisplayedContent(message.content);
        return;
      }
      if (syncTimerRef.current === undefined) {
        syncTimerRef.current = window.setTimeout(() => {
          syncTimerRef.current = undefined;
          lastSyncAtRef.current = Date.now();
          setDisplayedContent(latestContentRef.current);
        }, STREAM_CONTENT_SYNC_INTERVAL_MS - elapsed);
      }
    }, [message.content, streaming]);
    useEffect(() => () => window.clearTimeout(syncTimerRef.current), []);
    // The memo comparator ignores callback identity on purpose; keep the newest reachable here.
    const onToggleRef = useRef(onToggle);
    onToggleRef.current = onToggle;

    useLayoutEffect(() => {
      const content = contentRef.current;
      if (!content) return;
      // Measuring while streaming forces a synchronous layout per delta and cannot conclude
      // anything: the only reachable outcome would be `setLong(false)`. Observers are attached
      // once the stream settles, which is when the collapse decision becomes final.
      if (streaming) {
        setLong(false);
        return;
      }
      const measure = () => {
        const range = content.ownerDocument.createRange();
        range.selectNodeContents(content);
        const rangeHeight =
          typeof range.getBoundingClientRect === "function"
            ? range.getBoundingClientRect().height
            : 0;
        const height = rangeHeight || content.scrollHeight;
        setContentHeight(content.scrollHeight);
        setLong(!streaming && message.content.length > 0 && height > 480);
      };
      measure();
      const resize =
        typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
      resize?.observe(content);
      const intersection =
        typeof IntersectionObserver === "undefined"
          ? undefined
          : new IntersectionObserver((entries) => {
              if (entries.some((entry) => entry.isIntersecting)) measure();
            });
      intersection?.observe(content);
      content.addEventListener("load", measure, true);
      return () => {
        resize?.disconnect();
        intersection?.disconnect();
        content.removeEventListener("load", measure, true);
      };
    }, [streaming, message.content]);

    useEffect(() => {
      setCollapsed(message.collapsed ?? true);
    }, [message.collapsed]);

    useEffect(() => () => window.clearTimeout(expandTimer.current), []);

    const changeCollapsed = async () => {
      if (saving) return;
      const next = !collapsed;
      setCollapsed(next);
      // Expanding animates max-height 300px→measured height, then drops the cap entirely so
      // later layout changes (images, fonts, resized embeds) are not clipped by a stale number.
      window.clearTimeout(expandTimer.current);
      if (!next && long) {
        setExpanding(true);
        expandTimer.current = window.setTimeout(() => {
          setExpanding(false);
          expandTimer.current = undefined;
        }, 220);
      } else {
        setExpanding(false);
      }
      if (next && typeof contentRef.current?.scrollIntoView === "function") {
        contentRef.current.scrollIntoView({ block: "nearest" });
      }
      if (!onToggleRef.current) return;
      setSaving(true);
      try {
        if ((await onToggleRef.current(message, next)) === false) setCollapsed(!next);
      } catch {
        setCollapsed(!next);
      } finally {
        setSaving(false);
      }
    };

    return (
      <div className={`wa-message-content-wrap${collapsed && long ? " is-collapsed" : ""}`}>
        <div
          id={contentId}
          ref={contentRef}
          className="wa-message-content-inner"
          style={
            !long
              ? undefined
              : collapsed
                ? { maxHeight: 300 }
                : expanding
                  ? { maxHeight: contentHeight }
                  : undefined
          }
        >
          <SafeMarkdown components={ASSISTANT_MARKDOWN_COMPONENTS} streaming={streaming}>
            {streaming ? displayedContent : message.content}
          </SafeMarkdown>
        </div>
        {long ? (
          <button
            className={`wa-message-content-toggle${collapsed ? "" : " is-expanded"}`}
            type="button"
            aria-label={collapsed ? t("chat.expandFull") : t("chat.collapseText")}
            aria-expanded={!collapsed}
            aria-controls={contentId}
            disabled={saving}
            onClick={() => void changeCollapsed()}
          >
            {collapsed ? (
              <ChevronDown aria-hidden="true" size={14} />
            ) : (
              <ChevronUp aria-hidden="true" size={14} />
            )}
            <span>{collapsed ? t("chat.expandFull") : t("chat.collapseText")}</span>
            {collapsed ? (
              <span className="wa-message-content-lines">
                {isZh
                  ? `· 约 ${Math.max(1, Math.round(contentHeight / 22))} 行`
                  : `· ~${Math.max(1, Math.round(contentHeight / 22))} lines`}
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
    );
  },
  function areAssistantContentsEquivalent(prevProps, nextProps) {
    if (prevProps.streaming !== nextProps.streaming) return false;
    // Callback identity is deliberately ignored (latest-ref pattern above). Message records are
    // recreated per snapshot; comparing persisted fields keeps unchanged assistant messages from
    // re-parsing their markdown on every streaming flush.
    const a = prevProps.message;
    const b = nextProps.message;
    return (
      a.id === b.id &&
      a.updatedAt === b.updatedAt &&
      a.status === b.status &&
      a.runOutcome === b.runOutcome &&
      a.content === b.content &&
      a.reasoning === b.reasoning &&
      a.collapsed === b.collapsed
    );
  },
);
