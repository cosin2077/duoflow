import type { ReadingAidResult } from "@duoflow/contracts";
import { ArrowUpRight, Check, Copy, RotateCw, Square, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import { SpeechPlaybackButtons } from "../audio/SpeechPlaybackButtons";
import type { SpeechPlaybackController } from "../audio/use-speech-playback";
import { copyText } from "../chat/conversation-download";
import { presentError } from "../chat/error-presentation";
import { SafeMarkdown } from "../chat/SafeMarkdown";
import type { ResearchPopoverPosition } from "./floating-position";
import type { OverlapCandidate } from "./overlap-candidates";
import { OverlapCandidateBar, ResearchCardHeader, useResearchCardPosition } from "./research-card";
import { explanationHeading, isChineseSelection } from "./selection-language";
import {
  isPlaceholderTranslation,
  sameNormalizedReadingText,
  translationPreview,
} from "./translation-output";

const TARGET_LANGUAGE_OPTIONS = [
  { value: "zh-CN", labelKey: "research.targetLang.zh-CN" },
  { value: "en", labelKey: "research.targetLang.en" },
  { value: "ja", labelKey: "research.targetLang.ja" },
  { value: "ko", labelKey: "research.targetLang.ko" },
  { value: "es", labelKey: "research.targetLang.es" },
  { value: "fr", labelKey: "research.targetLang.fr" },
  { value: "de", labelKey: "research.targetLang.de" },
] as const;

export function TranslationCard({
  kind = "translation",
  selectedText,
  targetLanguage,
  onChangeTargetLanguage,
  result,
  readingAid,
  error,
  loading = false,
  startedAt,
  position,
  size,
  anchorRange,
  speechPlayback,
  overlapCandidates,
  activeOverlapId,
  onSelectOverlap,
  onOpenModelSettings,
  onClose,
  onPromote,
  onRetry,
  onDelete,
  onCancel,
  onPositionChange,
  onSizeChange,
}: {
  kind?: "translation" | "explanation";
  selectedText: string;
  targetLanguage?: string | undefined;
  onChangeTargetLanguage?: ((nextLanguage: string) => void) | undefined;
  result?: string;
  readingAid?: ReadingAidResult;
  error?: string;
  loading?: boolean;
  startedAt?: number | undefined;
  position: ResearchPopoverPosition;
  size?: { width: number; height: number };
  anchorRange?: Range;
  speechPlayback?: Pick<SpeechPlaybackController, "state" | "toggle" | "stop"> | undefined;
  overlapCandidates?: readonly OverlapCandidate[] | undefined;
  activeOverlapId?: string | undefined;
  onSelectOverlap?: ((candidate: OverlapCandidate) => void) | undefined;
  onOpenModelSettings?: (() => void) | undefined;
  onClose(): void;
  onPromote?(result: string): void;
  onRetry?(): void;
  onDelete?(): void;
  onCancel?(): void;
  onPositionChange?(position: ResearchPopoverPosition): void;
  onSizeChange?(size: { width: number; height: number }): void;
}) {
  const { locale, t } = useI18n();
  const isExplain = kind === "explanation" || isChineseSelection(selectedText);
  const label = isExplain ? t("selection.explain") : t("selection.translate");
  const [copied, setCopied] = useState(false);
  const [loadingSeconds, setLoadingSeconds] = useState(() =>
    loading && startedAt !== undefined
      ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
      : 0,
  );
  useEffect(() => {
    if (!loading) {
      setLoadingSeconds(0);
      return;
    }
    const baseStartedAt = startedAt ?? Date.now();
    const updateElapsed = () =>
      setLoadingSeconds(Math.max(0, Math.floor((Date.now() - baseStartedAt) / 1000)));
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [loading, startedAt]);
  const displayedAid =
    readingAid ?? (kind === "translation" && result ? translationPreview(result) : undefined);
  const showTranslationSection =
    Boolean(displayedAid?.translation) &&
    !isPlaceholderTranslation(displayedAid?.translation ?? "") &&
    !(
      displayedAid?.explanation &&
      (sameNormalizedReadingText(displayedAid.translation, displayedAid.explanation) ||
        sameNormalizedReadingText(displayedAid.translation, selectedText))
    );
  const sections = displayedAid
    ? [
        ...(showTranslationSection && displayedAid.translation
          ? [{ title: t("xlate.translation"), content: displayedAid.translation }]
          : []),
        ...(displayedAid.explanation
          ? [
              {
                title:
                  locale === "zh-CN"
                    ? explanationHeading(selectedText, kind === "explanation" ? "解释" : "释义")
                    : kind === "explanation"
                      ? t("selection.explain")
                      : t("xlate.definition"),
                content: displayedAid.explanation,
              },
            ]
          : []),
      ]
    : result
      ? [
          {
            title: kind === "explanation" ? t("selection.explain") : t("xlate.translation"),
            content: result,
          },
        ]
      : [];
  const promotedResult = readingAid
    ? sections.map(({ title, content }) => `${title}：\n${content}`).join("\n\n")
    : (result ?? "");
  const dragRef = useRef<
    | {
        startX: number;
        startY: number;
        left: number;
        top: number;
        width: number;
        height: number;
        pointerId: number;
        target: HTMLElement;
      }
    | undefined
  >(undefined);
  const resizeRef = useRef<
    | {
        startX: number;
        startY: number;
        width: number;
        height: number;
        pointerId: number;
        target: HTMLElement;
      }
    | undefined
  >(undefined);
  const cardRef = useManagedDialog<HTMLElement>(onClose, ".wa-research-card-close", {
    modal: false,
    trapFocus: false,
    focusContainer: true,
  });
  const userMovedRef = useRef(false);
  const cardPosition = useResearchCardPosition(cardRef, position, anchorRange, userMovedRef);
  const onPositionChangeRef = useRef(onPositionChange);
  onPositionChangeRef.current = onPositionChange;
  const onSizeChangeRef = useRef(onSizeChange);
  onSizeChangeRef.current = onSizeChange;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const dismissOutside = (event: PointerEvent) => {
      if (dragRef.current || resizeRef.current) return;
      const node = cardRef.current;
      const path = event.composedPath();
      if (
        !node ||
        path.includes(node) ||
        path.some(
          (target) =>
            target instanceof Element &&
            (target.hasAttribute("data-wa-overlay-child") ||
              target.classList.contains("wa-shot-lb") ||
              target.hasAttribute("data-duoflow-anchor-control") ||
              target.hasAttribute("data-duoflow-research")),
        )
      ) {
        return;
      }
      onCloseRef.current();
    };
    const doc = cardRef.current?.ownerDocument ?? document;
    doc.addEventListener("pointerdown", dismissOutside, true);
    return () => doc.removeEventListener("pointerdown", dismissOutside, true);
  }, [cardRef]);
  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (dragRef.current) {
        userMovedRef.current = true;
        const width = dragRef.current.width;
        const height = dragRef.current.height;
        onPositionChangeRef.current?.({
          x: Math.min(
            Math.max(8, dragRef.current.left + event.clientX - dragRef.current.startX),
            Math.max(8, window.innerWidth - width - 8),
          ),
          y: Math.min(
            Math.max(8, dragRef.current.top + event.clientY - dragRef.current.startY),
            Math.max(8, window.innerHeight - height - 8),
          ),
          placement: "bottom",
          alignment: "left",
        });
      }
      if (resizeRef.current) {
        const minWidth = Math.min(280, Math.max(0, window.innerWidth - 16));
        const minHeight = Math.min(200, Math.max(0, window.innerHeight - 16));
        onSizeChangeRef.current?.({
          width: Math.min(
            Math.max(minWidth, resizeRef.current.width + event.clientX - resizeRef.current.startX),
            Math.min(600, Math.max(minWidth, window.innerWidth - 16)),
          ),
          height: Math.min(
            Math.max(
              minHeight,
              resizeRef.current.height + event.clientY - resizeRef.current.startY,
            ),
            Math.max(minHeight, window.innerHeight - 16),
          ),
        });
      }
    };
    const up = () => {
      const interaction = dragRef.current ?? resizeRef.current;
      if (interaction?.target.hasPointerCapture?.(interaction.pointerId)) {
        interaction.target.releasePointerCapture(interaction.pointerId);
      }
      dragRef.current = undefined;
      resizeRef.current = undefined;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);
  return (
    <section
      ref={cardRef}
      tabIndex={-1}
      className={`wa-research-card wa-xlate-card is-${position.placement}${position.alignment ? ` is-${position.alignment}` : ""}`}
      role="dialog"
      aria-label={label}
      style={{
        ...cardPosition,
        ...(size ? { width: size.width, height: size.height } : {}),
      }}
    >
      <ResearchCardHeader
        title={label}
        closeLabel={t("xlate.close", { label })}
        onClose={onClose}
        onPointerDown={(event) => {
          if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
          const rect = event.currentTarget.parentElement?.getBoundingClientRect();
          if (rect) {
            event.currentTarget.setPointerCapture?.(event.pointerId);
            dragRef.current = {
              startX: event.clientX,
              startY: event.clientY,
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              pointerId: event.pointerId,
              target: event.currentTarget,
            };
          }
        }}
      >
        {onChangeTargetLanguage ? (
          <select
            className="wa-xlate-target-lang"
            aria-label={t("research.targetLanguageLabel")}
            value={targetLanguage ?? (locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en")}
            disabled={loading}
            onPointerDown={(event) => event.stopPropagation()}
            onChange={(event) => onChangeTargetLanguage(event.currentTarget.value)}
          >
            {TARGET_LANGUAGE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.labelKey)}
              </option>
            ))}
          </select>
        ) : null}
        {loading && onCancel ? (
          <button
            type="button"
            aria-label={t("xlate.cancel", { label })}
            data-tip={t("xlate.cancel", { label })}
            onClick={onCancel}
          >
            <Square aria-hidden="true" size={13} />
          </button>
        ) : null}
        {sections.length > 0 && !loading && promotedResult.trim() ? (
          <>
            <button
              type="button"
              aria-label={copied ? t("common.copied") : t("xlate.copy", { label })}
              data-tip={copied ? t("common.copied") : t("xlate.copy", { label })}
              onClick={() =>
                void copyText(promotedResult).then((ok) => {
                  setCopied(ok);
                  if (ok) window.setTimeout(() => setCopied(false), 1_500);
                })
              }
            >
              {copied ? (
                <Check aria-hidden="true" size={15} />
              ) : (
                <Copy aria-hidden="true" size={15} />
              )}
            </button>
            {speechPlayback ? (
              <SpeechPlaybackButtons
                idleLabel={t("xlate.speak", { label })}
                phase={
                  speechPlayback.state?.id === "translation-card"
                    ? speechPlayback.state.phase
                    : undefined
                }
                errorMessage={
                  speechPlayback.state?.id === "translation-card"
                    ? speechPlayback.state.errorMessage
                    : undefined
                }
                onToggle={() => speechPlayback.toggle("translation-card", promotedResult)}
                onStop={speechPlayback.stop}
              />
            ) : null}
          </>
        ) : null}
        {onRetry ? (
          <button
            type="button"
            aria-label={t("xlate.retry", { label })}
            data-tip={t("xlate.retry", { label })}
            disabled={loading}
            onClick={onRetry}
          >
            <RotateCw aria-hidden="true" size={15} />
          </button>
        ) : null}
        {onDelete && !loading ? (
          <button
            type="button"
            aria-label={t("xlate.delete", { label })}
            data-tip={t("xlate.delete", { label })}
            onClick={onDelete}
          >
            <Trash2 aria-hidden="true" size={15} />
          </button>
        ) : null}
      </ResearchCardHeader>
      <OverlapCandidateBar
        candidates={overlapCandidates}
        activeId={activeOverlapId}
        activeSource="research"
        onSelect={onSelectOverlap}
      />
      <div className="wa-xlate-body" aria-busy={loading}>
        {loading ? (
          <div className="wa-xlate-status-wrap">
            <p className="wa-xlate-status" role="status">
              <span className="wa-xlate-spinner" aria-hidden="true" />
              {sections.length ? t("xlate.streaming", { label }) : t("xlate.loading", { label })}
              {loadingSeconds >= 2 ? ` ${loadingSeconds}s` : ""}
            </p>
            {sections.length === 0 && loadingSeconds >= 4 && onOpenModelSettings ? (
              <p className="wa-xlate-slow-hint">
                <span>{t("xlate.slowHint")}</span>
                <button
                  type="button"
                  className="wa-xlate-slow-hint-btn"
                  onClick={onOpenModelSettings}
                >
                  {t("xlate.configureModel")}
                </button>
              </p>
            ) : null}
          </div>
        ) : null}
        {error
          ? (() => {
              const presented = presentError(error, locale);
              const showDetail =
                !presented.hideDetail &&
                presented.detail.length > 0 &&
                presented.detail !== presented.summary;
              return (
                <div className="wa-inline-error wa-xlate-error-card" role="alert">
                  <p className="wa-xlate-error-summary">{presented.summary}</p>
                  {presented.hint ? <p className="wa-xlate-error-hint">{presented.hint}</p> : null}
                  {(presented.settingsRelated && onOpenModelSettings) || onRetry ? (
                    <div className="wa-xlate-error-actions">
                      {presented.settingsRelated && onOpenModelSettings ? (
                        <button
                          type="button"
                          className="wa-xlate-slow-hint-btn"
                          onClick={onOpenModelSettings}
                        >
                          {t("xlate.configureModel")}
                        </button>
                      ) : null}
                      {onRetry ? (
                        <button type="button" className="wa-xlate-slow-hint-btn" onClick={onRetry}>
                          {t("common.retry")}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  {showDetail ? (
                    <details className="wa-xlate-error-detail">
                      <summary>{t("chat.errorShowDetail")}</summary>
                      <pre>{presented.detail}</pre>
                    </details>
                  ) : null}
                </div>
              );
            })()
          : null}
        {sections.map(({ title, content }) => (
          <section className="wa-xlate-sec" key={title}>
            <span className="wa-xlate-label">{title}</span>
            <div className="wa-xlate-result">
              <SafeMarkdown>{content}</SafeMarkdown>
            </div>
          </section>
        ))}
        {selectedText.trim() ? (
          <details className="wa-xlate-source wa-xlate-src">
            <summary>
              <span>{t("xlate.source")}</span>
              <span className="wa-xlate-source-preview" aria-hidden="true">
                {selectedText.trim()}
              </span>
            </summary>
            <p className="wa-xlate-source-text">{selectedText.trim()}</p>
          </details>
        ) : null}
        {readingAid?.sources.length ? (
          <section className="wa-xlate-sec">
            <span className="wa-xlate-label">{t("xlate.sources")}</span>
            <ul aria-label={t("xlate.sourcesAria")}>
              {readingAid.sources.map((source) => {
                const url = new URL(source.url);
                if (url.protocol !== "http:" && url.protocol !== "https:") return null;
                return (
                  <li key={source.url}>
                    <a href={url.href} target="_blank" rel="noopener noreferrer">
                      {source.title || source.url}
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
        {sections.length > 0 && !loading && onPromote ? (
          <button
            type="button"
            className="wa-xlate-promote"
            onClick={() => onPromote(promotedResult)}
          >
            <ArrowUpRight aria-hidden="true" size={15} />
            {kind === "explanation" ? t("xlate.promoteExplain") : t("xlate.promoteTranslate")}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="wa-xlate-resize"
        aria-label={t("xlate.resizeAria")}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.parentElement?.getBoundingClientRect();
          if (rect) {
            event.currentTarget.setPointerCapture?.(event.pointerId);
            resizeRef.current = {
              startX: event.clientX,
              startY: event.clientY,
              width: size?.width ?? rect.width,
              height: size?.height ?? rect.height,
              pointerId: event.pointerId,
              target: event.currentTarget,
            };
          }
        }}
      />
    </section>
  );
}
