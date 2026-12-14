import type { ReasoningEffort } from "@duoflow/contracts";
import type { StaticMessageKey } from "@duoflow/i18n";
import { Check, ChevronDown, Plus, RefreshCw, Search, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../platform/i18n/I18nContext";
import { deepActiveElement, useUiRoot } from "../../platform/ui/ui-root";
import type { ProviderModelsList } from "../shell/source";
import { formatErrorSummary } from "./error-presentation";

export interface ConversationModelControlProps {
  /** Session-level model override (`undefined` means follow default model). */
  modelOverride?: string | undefined;
  /** Currently effective default model from active provider profile. */
  defaultModel?: string | undefined;
  /** Candidate models collected from configured provider profiles. */
  availableModels?: readonly string[] | undefined;
  /** Session-level reasoning effort (`undefined` means model/provider default). */
  reasoningEffort?: ReasoningEffort | undefined;
  disabled?: boolean | undefined;
  /** Optional scope key (e.g. site origin or provider id) to isolate recent models & catalog reloads. */
  providerScopeKey?: string | undefined;
  /** Optional fetcher to load live models from the active provider's `/models` endpoint. */
  onLoadModels?: ((options?: { refresh?: boolean }) => Promise<ProviderModelsList>) | undefined;
  onChangeModel(model: string | undefined): Promise<void>;
  onChangeReasoningEffort(effort: ReasoningEffort | undefined): Promise<void>;
  onError?(message: string): void;
}

const RECENT_MODELS_STORAGE_KEY = "duoflow:recent-models:v1";
const MAX_RECENT_MODELS = 5;

function recentModelsKey(scopeKey?: string): string {
  const normalized = scopeKey?.trim();
  return normalized ? `${RECENT_MODELS_STORAGE_KEY}:${normalized}` : RECENT_MODELS_STORAGE_KEY;
}

const EFFORT_OPTIONS: ReadonlyArray<{
  value: ReasoningEffort | undefined;
  labelKey: StaticMessageKey;
}> = [
  { value: undefined, labelKey: "composer.reasoningDefault" },
  { value: "off", labelKey: "composer.reasoningOff" },
  { value: "low", labelKey: "composer.reasoningLow" },
  { value: "medium", labelKey: "composer.reasoningMedium" },
  { value: "high", labelKey: "composer.reasoningHigh" },
];

export interface ModelReasoningCapability {
  mode: "configurable" | "fixed" | "unsupported";
  supported: readonly ReasoningEffort[];
}

export function resolveModelReasoningCapability(modelId: string): ModelReasoningCapability {
  const normalized = modelId
    .trim()
    .toLowerCase()
    .replace(/^[^:/]+::/u, "")
    .replace(/^[^/]+\//u, "")
    .replace(/:(?:free|beta|extended|exacto)$/u, "");

  if (!normalized) {
    return { mode: "configurable", supported: ["off", "low", "medium", "high"] };
  }

  // Models whose reasoning level is baked into the model variant name (e.g. claude-opus-5-5-high, o3-mini-high).
  if (/(?:^|[-_:])(?:xhigh|high|medium|low|minimal)$/u.test(normalized)) {
    return { mode: "fixed", supported: [] };
  }

  // Non-reasoning / media / legacy chat models.
  if (
    /(?:^|[-_/])(?:tts|whisper|embedding|embed|dall-e|imagen|flux|moderation|rerank)\b/u.test(
      normalized,
    ) ||
    /^gpt-(?:3\.5|4(?:o|\\.1|-turbo|-0|-1|$))/u.test(normalized) ||
    /^gpt-4\.1(?:[-_]|$)/u.test(normalized) ||
    /^claude-(?:2|3(?:\.5)?-(?:haiku|sonnet|opus))/u.test(normalized) ||
    /^gemini-1\./u.test(normalized) ||
    (/^gemini-2\.0-flash/u.test(normalized) && !normalized.includes("thinking"))
  ) {
    return { mode: "unsupported", supported: [] };
  }

  // Always-on reasoning models that do not support turning reasoning off.
  if (
    /^(?:o1|o3|o4-mini)(?:[-_]|$)/u.test(normalized) ||
    /^deepseek-(?:r1|reasoner)(?:[-_]|$)/u.test(normalized) ||
    /^qwq(?:[-_]|$)/u.test(normalized) ||
    /(?:^|[-_:])thinking$/u.test(normalized)
  ) {
    return { mode: "configurable", supported: ["low", "medium", "high"] };
  }

  return { mode: "configurable", supported: ["off", "low", "medium", "high"] };
}

function compactModelLabel(model: string): string {
  const trimmed = model.trim();
  const slashIndex = trimmed.lastIndexOf("/");
  const base = slashIndex >= 0 ? trimmed.slice(slashIndex + 1) : trimmed;
  return base.length > 20 ? `${base.slice(0, 19)}…` : base;
}

function readRecentModels(scopeKey?: string): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(recentModelsKey(scopeKey));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim())
      .slice(0, MAX_RECENT_MODELS);
  } catch {
    return [];
  }
}

function saveRecentModel(model: string, scopeKey?: string): string[] {
  const trimmed = model.trim();
  if (!trimmed) return readRecentModels(scopeKey);
  const next = [trimmed, ...readRecentModels(scopeKey).filter((item) => item !== trimmed)].slice(
    0,
    MAX_RECENT_MODELS,
  );
  try {
    globalThis.localStorage?.setItem(recentModelsKey(scopeKey), JSON.stringify(next));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
  return next;
}

function matchesQuery(candidate: string, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (tokens.length === 0) return true;
  const hay = candidate.toLowerCase();
  return tokens.every((token) => hay.includes(token));
}

interface PopoverPlacement {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
  transformOrigin: string;
}

export function ConversationModelControl({
  modelOverride,
  defaultModel,
  availableModels,
  reasoningEffort,
  disabled,
  providerScopeKey,
  onLoadModels,
  onChangeModel,
  onChangeReasoningEffort,
  onError,
}: ConversationModelControlProps) {
  const { t } = useI18n();
  const uiRoot = useUiRoot();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [remoteModels, setRemoteModels] = useState<string[] | undefined>(undefined);
  const [remoteDefaultModel, setRemoteDefaultModel] = useState<string | undefined>(undefined);
  const [loadingModels, setLoadingModels] = useState(false);
  const [recentModels, setRecentModels] = useState<string[]>(() =>
    readRecentModels(providerScopeKey),
  );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const fetchedScopeRef = useRef<string | undefined>(undefined);
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);

  const resolvedDefaultModel = remoteDefaultModel ?? defaultModel;
  const effectiveModel = modelOverride || resolvedDefaultModel || "";
  const reasoningCapability = useMemo(
    () => resolveModelReasoningCapability(effectiveModel),
    [effectiveModel],
  );
  const visibleEffortOptions = useMemo(
    () =>
      EFFORT_OPTIONS.filter(
        (option) =>
          option.value === undefined || reasoningCapability.supported.includes(option.value),
      ),
    [reasoningCapability],
  );
  const effectiveReasoningEffort =
    reasoningEffort !== undefined && reasoningCapability.supported.includes(reasoningEffort)
      ? reasoningEffort
      : undefined;
  const effortOption = EFFORT_OPTIONS.find((item) => item.value === effectiveReasoningEffort);
  const effortLabel = effortOption ? t(effortOption.labelKey) : t("composer.reasoningDefault");
  const modelDisplay = effectiveModel
    ? compactModelLabel(effectiveModel)
    : t("composer.modelSection");
  const summary =
    effectiveReasoningEffort !== undefined
      ? `${effectiveModel || t("composer.modelDefaultTag")} · ${effortLabel}`
      : effectiveModel || t("composer.modelDefaultTag");

  const loadRequestSeqRef = useRef(0);
  const loadModels = useCallback(
    async (refresh = false) => {
      if (!onLoadModels) return;
      const requestSeq = ++loadRequestSeqRef.current;
      setLoadingModels(true);
      try {
        const result = await onLoadModels({ refresh });
        if (requestSeq !== loadRequestSeqRef.current) return;
        setRemoteModels(result.models);
        setRemoteDefaultModel(result.defaultModel);
      } catch {
        // Keep configured fallback models silently.
      } finally {
        if (requestSeq === loadRequestSeqRef.current) {
          setLoadingModels(false);
        }
      }
    },
    [onLoadModels],
  );

  // Reload recent models and invalidate cached remote catalog when the active provider/site scope changes.
  const scopeToken = providerScopeKey ?? defaultModel ?? "__default__";
  useEffect(() => {
    setRecentModels(readRecentModels(providerScopeKey));
    if (fetchedScopeRef.current !== undefined && fetchedScopeRef.current !== scopeToken) {
      loadRequestSeqRef.current += 1;
      fetchedScopeRef.current = undefined;
      setRemoteModels(undefined);
      setRemoteDefaultModel(undefined);
      setLoadingModels(false);
    }
  }, [providerScopeKey, scopeToken]);

  useEffect(() => {
    if (!open) return;
    if (onLoadModels && fetchedScopeRef.current !== scopeToken) {
      fetchedScopeRef.current = scopeToken;
      void loadModels(false);
    }
  }, [open, onLoadModels, loadModels, scopeToken]);

  // Reset search query and commit any newly recorded recent models when popover closes,
  // so clicking a model while the popover is open never shifts list positions under the cursor.
  useEffect(() => {
    if (!open) {
      setQuery("");
      setPlacement(null);
      setRecentModels(readRecentModels(providerScopeKey));
    }
  }, [open, providerScopeKey]);

  const allCandidates = useMemo(() => {
    const base = remoteModels ?? availableModels ?? [];
    return Array.from(
      new Set(
        [resolvedDefaultModel, ...base, modelOverride]
          .map((item) => item?.trim())
          .filter((item): item is string => Boolean(item)),
      ),
    );
  }, [remoteModels, availableModels, resolvedDefaultModel, modelOverride]);

  const trimmedQuery = query.trim();

  const { pinnedRecent, otherModels, showCustomOption } = useMemo(() => {
    if (trimmedQuery) {
      const filtered = Array.from(new Set([...recentModels, ...allCandidates])).filter((item) =>
        matchesQuery(item, trimmedQuery),
      );
      const hasExact = filtered.some((item) => item.toLowerCase() === trimmedQuery.toLowerCase());
      return {
        pinnedRecent: [] as string[],
        otherModels: filtered,
        showCustomOption: !hasExact,
      };
    }

    const recent = recentModels.filter((item) => item !== resolvedDefaultModel);
    const pinned: string[] = [];
    if (resolvedDefaultModel) pinned.push(resolvedDefaultModel);
    for (const item of recent) pinned.push(item);

    // Keep the full available catalog intact and stable so selecting a model never removes it
    // from "可用模型" or shifts surrounding rows.
    return {
      pinnedRecent: recent.length > 0 ? pinned : [],
      otherModels: allCandidates,
      showCustomOption: false,
    };
  }, [trimmedQuery, recentModels, allCandidates, resolvedDefaultModel]);

  const computePlacement = useCallback((): PopoverPlacement | null => {
    const trigger = triggerRef.current;
    if (!trigger) return null;
    const view = trigger.ownerDocument.defaultView ?? globalThis.window;
    const viewWidth = view?.innerWidth || 400;
    const viewHeight = view?.innerHeight || 600;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(276, Math.max(220, viewWidth - 16));
    const left = Math.max(8, Math.min(rect.left, viewWidth - width - 8));
    const spaceAbove = rect.top - 12;
    const spaceBelow = viewHeight - rect.bottom - 12;
    const openUpward = spaceAbove >= 200 || spaceAbove >= spaceBelow;

    if (openUpward) {
      return {
        left,
        width,
        bottom: Math.max(8, viewHeight - rect.top + 6),
        maxHeight: Math.min(380, Math.max(160, spaceAbove)),
        transformOrigin: "bottom left",
      };
    }
    return {
      left,
      width,
      top: Math.max(8, rect.bottom + 6),
      maxHeight: Math.min(380, Math.max(160, spaceBelow)),
      transformOrigin: "top left",
    };
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const next = computePlacement();
      if (next) setPlacement(next);
    };
    update();
    const view = triggerRef.current?.ownerDocument.defaultView ?? globalThis.window;
    view?.addEventListener("resize", update);
    view?.addEventListener("scroll", update, true);
    return () => {
      view?.removeEventListener("resize", update);
      view?.removeEventListener("scroll", update, true);
    };
  }, [open, computePlacement]);

  useEffect(() => {
    if (!open) return;
    const doc = triggerRef.current?.ownerDocument ?? document;
    const handlePointerDown = (event: PointerEvent) => {
      const path = event.composedPath();
      if (
        (triggerRef.current && path.includes(triggerRef.current)) ||
        (popoverRef.current && path.includes(popoverRef.current))
      ) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    doc.addEventListener("pointerdown", handlePointerDown, true);
    doc.addEventListener("keydown", handleKeyDown, true);
    return () => {
      doc.removeEventListener("pointerdown", handlePointerDown, true);
      doc.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  const runUpdate = async (operation: () => Promise<void>): Promise<boolean> => {
    if (disabled || saving) return false;
    setSaving(true);
    try {
      await operation();
      return true;
    } catch (cause: unknown) {
      onError?.(formatErrorSummary(cause, t("chat.error.cannotSetModel")));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const selectModel = (candidate: string) => {
    const trimmed = candidate.trim();
    if (!trimmed) return;
    const isDefault = trimmed === resolvedDefaultModel;
    const nextCapability = resolveModelReasoningCapability(trimmed);
    const shouldResetEffort =
      reasoningEffort !== undefined && !nextCapability.supported.includes(reasoningEffort);
    void runUpdate(async () => {
      await onChangeModel(isDefault ? undefined : trimmed);
      if (shouldResetEffort) {
        await onChangeReasoningEffort(undefined);
      }
    }).then((succeeded) => {
      if (!succeeded) return;
      // Persist immediately and close the popover cleanly so the trigger updates without
      // snapping the user back to the top of an unfiltered list.
      saveRecentModel(trimmed, providerScopeKey);
      setOpen(false);
    });
  };

  const moveOptionFocus = (direction: "next" | "prev" | "first" | "last") => {
    const options = [
      ...(popoverRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="option"]:not(:disabled)',
      ) ?? []),
    ];
    if (options.length === 0) return;
    const ownerDoc = popoverRef.current?.ownerDocument ?? document;
    const active = deepActiveElement(ownerDoc);
    const current = options.indexOf(active as HTMLButtonElement);
    const target =
      direction === "first"
        ? options[0]
        : direction === "last"
          ? options.at(-1)
          : direction === "next"
            ? options[(current + 1) % options.length]
            : options[(current <= 0 ? options.length : current) - 1];
    target?.focus({ preventScroll: true });
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveOptionFocus("first");
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveOptionFocus("last");
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (!trimmedQuery) return;
    const exactMatch = otherModels.find(
      (item) => item.toLowerCase() === trimmedQuery.toLowerCase(),
    );
    if (exactMatch) {
      selectModel(exactMatch);
    } else if (otherModels.length === 1 && otherModels[0]) {
      selectModel(otherModels[0]);
    } else {
      selectModel(trimmedQuery);
    }
  };

  const handleListboxKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveOptionFocus("next");
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveOptionFocus("prev");
    } else if (event.key === "Home") {
      event.preventDefault();
      moveOptionFocus("first");
    } else if (event.key === "End") {
      event.preventDefault();
      moveOptionFocus("last");
    }
  };

  const renderModelOption = (candidate: string, section: "recent" | "all") => {
    const isDefault = candidate === resolvedDefaultModel;
    const selected = modelOverride !== undefined ? modelOverride === candidate : isDefault;
    return (
      <button
        key={`${section}:${candidate}`}
        type="button"
        role="option"
        aria-selected={selected}
        className={`wa-model-option${selected ? " is-selected" : ""}`}
        disabled={disabled || saving}
        onClick={() => selectModel(candidate)}
      >
        <span className="wa-model-option-name" title={candidate}>
          {candidate}
        </span>
        {isDefault ? (
          <span className="wa-model-option-tag">{t("composer.modelDefaultTag")}</span>
        ) : null}
        {selected ? <Check aria-hidden="true" size={13} className="wa-model-option-check" /> : null}
      </button>
    );
  };

  return (
    <div className="wa-model-control">
      <button
        ref={triggerRef}
        type="button"
        className={`wa-model-trigger${modelOverride || effectiveReasoningEffort !== undefined ? " is-customized" : ""}`}
        aria-label={t("composer.modelPickerAria", { summary })}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tip={summary}
        disabled={disabled || saving}
        onClick={() => {
          setOpen((current) => {
            const next = !current;
            if (next) {
              const initial = computePlacement();
              if (initial) setPlacement(initial);
            }
            return next;
          });
        }}
      >
        <span className="wa-model-trigger-label">{modelDisplay}</span>
        {effectiveReasoningEffort !== undefined ? (
          <span className="wa-model-effort-badge">{effortLabel}</span>
        ) : null}
        <ChevronDown aria-hidden="true" size={12} strokeWidth={1.8} className="wa-r9-chevron" />
      </button>
      {open
        ? createPortal(
            <div
              ref={popoverRef}
              className="wa-model-popover"
              role="dialog"
              aria-label={t("composer.modelPickerAria", { summary })}
              style={
                placement
                  ? {
                      left: `${placement.left}px`,
                      width: `${placement.width}px`,
                      maxHeight: `${placement.maxHeight}px`,
                      ...(placement.top !== undefined ? { top: `${placement.top}px` } : {}),
                      ...(placement.bottom !== undefined
                        ? { bottom: `${placement.bottom}px` }
                        : {}),
                      transformOrigin: placement.transformOrigin,
                    }
                  : { visibility: "hidden" }
              }
            >
              <div className="wa-model-search-bar">
                <Search aria-hidden="true" size={13} className="wa-model-search-icon" />
                <input
                  ref={searchInputRef}
                  type="text"
                  className="wa-model-search-input"
                  value={query}
                  placeholder={t("composer.modelCustomPlaceholder")}
                  aria-label={t("composer.modelCustomPlaceholder")}
                  disabled={disabled || saving}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  onKeyDown={handleSearchKeyDown}
                />
                {query ? (
                  <button
                    type="button"
                    className="wa-model-search-action"
                    aria-label={t("common.close")}
                    onClick={() => {
                      setQuery("");
                      searchInputRef.current?.focus();
                    }}
                  >
                    <X aria-hidden="true" size={12} />
                  </button>
                ) : null}
                {onLoadModels ? (
                  <button
                    type="button"
                    className={`wa-model-search-action${loadingModels ? " is-spinning" : ""}`}
                    aria-label={t("composer.modelRefresh")}
                    title={t("composer.modelRefresh")}
                    disabled={disabled || loadingModels}
                    onClick={() => void loadModels(true)}
                  >
                    <RefreshCw aria-hidden="true" size={12} />
                  </button>
                ) : null}
              </div>

              <div
                className="wa-model-option-list"
                role="listbox"
                aria-label={t("composer.modelSection")}
                onKeyDown={handleListboxKeyDown}
              >
                {loadingModels && allCandidates.length <= 1 ? (
                  <div className="wa-model-status-hint">{t("composer.modelLoading")}</div>
                ) : null}

                {pinnedRecent.length > 0 ? (
                  <>
                    <div className="wa-model-group-label">{t("composer.modelRecentSection")}</div>
                    {pinnedRecent.map((candidate) => renderModelOption(candidate, "recent"))}
                  </>
                ) : null}

                {otherModels.length > 0 ? (
                  <>
                    {pinnedRecent.length > 0 ? (
                      <div className="wa-model-group-label">{t("composer.modelAllSection")}</div>
                    ) : null}
                    {otherModels.map((candidate) => renderModelOption(candidate, "all"))}
                  </>
                ) : null}

                {showCustomOption ? (
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    className="wa-model-option wa-model-option-custom"
                    disabled={disabled || saving}
                    onClick={() => selectModel(trimmedQuery)}
                  >
                    <Plus aria-hidden="true" size={13} className="wa-model-option-custom-icon" />
                    <span className="wa-model-option-name">
                      {t("composer.modelUseCustom", { model: trimmedQuery })}
                    </span>
                  </button>
                ) : null}

                {!showCustomOption && pinnedRecent.length === 0 && otherModels.length === 0 ? (
                  <div className="wa-model-status-hint">{t("composer.modelEmptyMatch")}</div>
                ) : null}
              </div>

              <div className="wa-model-popover-divider" />

              <div className="wa-model-popover-section">
                <div className="wa-model-popover-heading">{t("composer.reasoningSection")}</div>
                {reasoningCapability.mode === "configurable" ? (
                  <fieldset
                    className="wa-reasoning-segments"
                    aria-label={t("composer.reasoningSection")}
                    style={
                      {
                        "--wa-effort-cols": String(visibleEffortOptions.length),
                      } as React.CSSProperties
                    }
                  >
                    {visibleEffortOptions.map((option) => {
                      const selected = effectiveReasoningEffort === option.value;
                      const label = t(option.labelKey);
                      return (
                        <button
                          key={option.labelKey}
                          type="button"
                          aria-pressed={selected}
                          className={`wa-reasoning-segment${selected ? " is-selected" : ""}`}
                          disabled={disabled || saving}
                          onClick={() => {
                            void runUpdate(() => onChangeReasoningEffort(option.value));
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </fieldset>
                ) : (
                  <div className="wa-reasoning-note">
                    {reasoningCapability.mode === "fixed"
                      ? t("composer.reasoningFixedHint")
                      : t("composer.reasoningUnsupportedHint")}
                  </div>
                )}
              </div>
            </div>,
            uiRoot.getOverlayContainer(triggerRef.current),
          )
        : null}
    </div>
  );
}
