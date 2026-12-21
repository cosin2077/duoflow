import { ArrowUpRight, CircleAlert, FileText, Globe } from "lucide-react";
import { type ComponentProps, useId, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { InlineNotice } from "../chat/InlineNotice";
import { isPdfViewerUrl } from "../pdf/url";
import type { FollowedTab } from "./active-tab";
import { extensionPageLabel, pageLabel, unavailablePageHint } from "./sidepanel-chat-helpers";

/** R11: favicon 缺失/加载失败时的域名首字母占位（纯 span 文本，样式用 tokens）。
 *  IP 字面量与 localhost 取首字符只会显示成一个无意义的数字，改用中性图标。 */
function TargetFavicon({ tab }: { tab: FollowedTab }) {
  const [failed, setFailed] = useState(false);
  const host = (() => {
    try {
      return new URL(tab.url ?? "").hostname;
    } catch {
      return "";
    }
  })();
  // Only a real registrable-looking hostname reads as a letter; IPs, localhost and
  // single-label hosts would render as "1", "L" or "?" — noise next to the page title.
  const label = host.replace(/^www\./u, "");
  const isWordHost = /[a-z]/iu.test(label) && label.includes(".");
  const letter = isWordHost ? label[0]!.toUpperCase() : "";
  if (!tab.favIconUrl || failed) {
    if (!letter)
      return (
        <span aria-hidden="true" className="wa-target-favicon is-fallback">
          <Globe size={12} strokeWidth={1.75} />
        </span>
      );
    return (
      <span aria-hidden="true" className="wa-target-favicon is-fallback">
        {letter}
      </span>
    );
  }
  return (
    <span aria-hidden="true" className="wa-target-favicon">
      <img
        src={tab.favIconUrl}
        alt=""
        width={16}
        height={16}
        loading="lazy"
        onError={() => setFailed(true)}
      />
    </span>
  );
}

export function SidePanelTargetChip({
  displayedPage,
  taskPage,
  lockedUnboundTask,
  hasLockedTask,
  isTaskSpinning,
  attachCurrentPage,
  ownExtensionId,
  editorBusy,
  replyOriginPill,
  pageNotice,
  onDismissPageNotice,
  onFocusPage,
}: {
  displayedPage: FollowedTab | undefined;
  taskPage: FollowedTab | undefined;
  lockedUnboundTask: boolean;
  hasLockedTask: boolean;
  isTaskSpinning: boolean;
  attachCurrentPage: boolean;
  ownExtensionId: string | undefined;
  editorBusy: boolean;
  replyOriginPill: { tooltip: string; onOpen(): void } | undefined;
  pageNotice: ComponentProps<typeof InlineNotice>["notice"] | undefined;
  onDismissPageNotice(): void;
  onFocusPage(tab: FollowedTab | undefined): void;
}) {
  const { t, locale } = useI18n();
  const targetDescriptionId = useId();

  const displayedExtensionPage = extensionPageLabel(displayedPage?.url, ownExtensionId, t);
  const displayedPageUnavailable = displayedExtensionPage
    ? t("chat.extensionPageUnsupported", {
        label: displayedExtensionPage,
        fallback: t("chat.pureChatFallback"),
      })
    : unavailablePageHint(displayedPage?.url, t);
  const displayedPageIsPdf = Boolean(
    !lockedUnboundTask &&
      attachCurrentPage &&
      displayedPageUnavailable === undefined &&
      isPdfViewerUrl(displayedPage?.url),
  );
  const displayedPageRestricted = Boolean(
    !lockedUnboundTask && attachCurrentPage && displayedPageUnavailable !== undefined,
  );
  const pureChatIdle =
    !taskPage &&
    !lockedUnboundTask &&
    (!attachCurrentPage || displayedPageUnavailable !== undefined);
  const displayedPageLabel = lockedUnboundTask
    ? t("chat.pureChatTask")
    : !attachCurrentPage && !taskPage
      ? t("chat.pureChat")
      : (displayedExtensionPage ??
        (displayedPage ? pageLabel(displayedPage, t) : t("chat.readingCurrentPage")));
  const pageLabelPrefix = lockedUnboundTask
    ? t("chat.pureChat")
    : taskPage
      ? t("chat.taskPage")
      : displayedPageRestricted
        ? t("chat.restrictedPage")
        : pureChatIdle
          ? t("chat.pureChat")
          : displayedPageIsPdf
            ? t("chat.pdfPage")
            : t("chat.currentPage");
  const targetChipTitle = displayedPageRestricted
    ? [displayedPageUnavailable, t("chat.clickToReturnTab"), displayedPage?.url]
        .filter(Boolean)
        .join("\n")
    : displayedPageIsPdf
      ? [t("chat.pdfNativeHint"), displayedPage?.url].filter(Boolean).join("\n")
      : displayedPage?.url;

  return (
    <>
      <div className="wa-target-chips-row">
        {replyOriginPill ? (
          <button
            type="button"
            className="wa-target-reply-pill"
            aria-label={replyOriginPill.tooltip}
            data-tip={replyOriginPill.tooltip}
            disabled={editorBusy}
            onClick={replyOriginPill.onOpen}
          >
            <ArrowUpRight aria-hidden="true" size={11} strokeWidth={2.25} />
            <span>{t("chat.replyTabBadge")}</span>
          </button>
        ) : null}
        <button
          type="button"
          className={`wa-target-chip${hasLockedTask ? " is-task-pill" : ""}${isTaskSpinning ? " is-running" : ""}${displayedPageIsPdf && !hasLockedTask ? " is-pdf" : ""}${displayedPageRestricted && !hasLockedTask ? " is-restricted" : ""}`}
          aria-label={t("chat.returnToPage")}
          aria-describedby={targetDescriptionId}
          title={targetChipTitle}
          disabled={!displayedPage || lockedUnboundTask || editorBusy}
          onClick={() => onFocusPage(displayedPage)}
        >
          <span id={targetDescriptionId} className="wa-sr-only">
            {locale.toLowerCase().startsWith("zh")
              ? `${pageLabelPrefix}：${displayedPageLabel}${displayedPageRestricted ? `。${displayedPageUnavailable}` : ""}`
              : `${pageLabelPrefix}: ${displayedPageLabel}${displayedPageRestricted ? `. ${displayedPageUnavailable}` : ""}`}
          </span>
          {hasLockedTask ? (
            <span
              className={`wa-target-run-indicator${isTaskSpinning ? " is-spinning" : ""}`}
              aria-hidden="true"
            />
          ) : null}
          {displayedPage?.url && !lockedUnboundTask && attachCurrentPage ? (
            displayedPageIsPdf ? (
              <span className="wa-target-pdf-icon" aria-hidden="true">
                <FileText size={12} strokeWidth={2.1} />
              </span>
            ) : (
              <TargetFavicon
                key={`${displayedPage.id}:${displayedPage.url}:${displayedPage.favIconUrl ?? ""}`}
                tab={displayedPage}
              />
            )
          ) : null}
          <span className="wa-target-label">
            {displayedPage?.url && !lockedUnboundTask && attachCurrentPage ? (
              displayedPageIsPdf && !hasLockedTask ? (
                <span className="wa-target-context is-pdf-badge">{pageLabelPrefix}</span>
              ) : displayedPageRestricted && !hasLockedTask ? (
                <span className="wa-target-context is-restricted-badge">{pageLabelPrefix}</span>
              ) : (
                <span className="wa-target-context">{pageLabelPrefix} · </span>
              )
            ) : null}
            {displayedPageLabel}
          </span>
          {displayedPageRestricted ? (
            <span className="wa-target-restricted-icon" aria-hidden="true">
              <CircleAlert size={12} strokeWidth={2.1} />
            </span>
          ) : null}
        </button>
      </div>
      {pageNotice ? (
        <InlineNotice notice={pageNotice} onDismiss={onDismissPageNotice} role="alert" />
      ) : null}
    </>
  );
}
