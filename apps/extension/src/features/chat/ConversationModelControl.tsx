import type { ReasoningEffort } from "@duoflow/contracts";
import type { StaticMessageKey } from "@duoflow/i18n";
import { Check, ChevronDown, Cpu } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../platform/i18n/I18nContext";
import { useUiRoot } from "../../platform/ui/ui-root";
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
  onChangeModel(model: string | undefined): Promise<void>;
  onChangeReasoningEffort(effort: ReasoningEffort | undefined): Promise<void>;
  onError?(message: string): void;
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

function compactModelLabel(model: string): string {
  const trimmed = model.trim();
  const slashIndex = trimmed.lastIndexOf("/");
  const base = slashIndex >= 0 ? trimmed.slice(slashIndex + 1) : trimmed;
  return base.length > 22 ? `${base.slice(0, 21)}…` : base;
}

export function ConversationModelControl({
  modelOverride,
  defaultModel,
  availableModels,
  reasoningEffort,
  disabled,
  onChangeModel,
  onChangeReasoningEffort,
  onError,
}: ConversationModelControlProps) {
  const { t } = useI18n();
  const uiRoot = useUiRoot();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [customModel, setCustomModel] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; bottom: number; maxWidth: number }>();

  const effectiveModel = modelOverride || defaultModel || "";
  const effortOption = EFFORT_OPTIONS.find((item) => item.value === reasoningEffort);
  const effortLabel = effortOption ? t(effortOption.labelKey) : t("composer.reasoningDefault");
  const modelDisplay = effectiveModel ? compactModelLabel(effectiveModel) : t("composer.modelSection");
  const summary =
    reasoningEffort !== undefined
      ? `${effectiveModel || t("composer.modelDefaultTag")} · ${effortLabel}`
      : effectiveModel || t("composer.modelDefaultTag");

  const candidates = Array.from(
    new Set(
      [defaultModel, ...(availableModels ?? []), modelOverride]
        .map((item) => item?.trim())
        .filter((item): item is string => Boolean(item)),
    ),
  );

  useLayoutEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const maxWidth = Math.min(280, Math.max(220, window.innerWidth - 16));
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - maxWidth - 8));
      const bottom = Math.max(8, window.innerHeight - rect.top + 6);
      setPosition({ left, bottom, maxWidth });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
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
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  const runUpdate = async (operation: () => Promise<void>) => {
    if (disabled || saving) return;
    setSaving(true);
    try {
      await operation();
    } catch (cause: unknown) {
      onError?.(formatErrorSummary(cause, t("chat.error.setModel"), t));
    } finally {
      setSaving(false);
    }
  };

  const applyCustomModel = () => {
    const trimmed = customModel.trim();
    if (!trimmed) return;
    setCustomModel("");
    void runUpdate(() => onChangeModel(trimmed === defaultModel ? undefined : trimmed));
  };

  return (
    <div className="wa-model-control">
      <button
        ref={triggerRef}
        type="button"
        className={`wa-model-trigger${modelOverride || reasoningEffort !== undefined ? " is-customized" : ""}`}
        aria-label={t("composer.modelPickerAria", { summary })}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tip={summary}
        disabled={disabled || saving}
        onClick={() => setOpen((current) => !current)}
      >
        <Cpu aria-hidden="true" size={13} strokeWidth={1.75} />
        <span className="wa-model-trigger-label">{modelDisplay}</span>
        {reasoningEffort !== undefined ? (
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
                position
                  ? {
                      position: "fixed",
                      left: `${position.left}px`,
                      bottom: `${position.bottom}px`,
                      width: `${position.maxWidth}px`,
                    }
                  : undefined
              }
            >
              <div className="wa-model-popover-section">
                <div className="wa-model-popover-heading">{t("composer.modelSection")}</div>
                {candidates.length > 0 ? (
                  <div className="wa-model-option-list" role="listbox" aria-label={t("composer.modelSection")}>
                    {candidates.map((candidate) => {
                      const isDefault = candidate === defaultModel;
                      const selected =
                        modelOverride !== undefined
                          ? modelOverride === candidate
                          : isDefault;
                      return (
                        <button
                          key={candidate}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={`wa-model-option${selected ? " is-selected" : ""}`}
                          disabled={disabled || saving}
                          onClick={() => {
                            void runUpdate(() =>
                              onChangeModel(isDefault ? undefined : candidate),
                            );
                          }}
                        >
                          <span className="wa-model-option-name" title={candidate}>
                            {candidate}
                          </span>
                          {isDefault ? (
                            <span className="wa-model-option-tag">
                              {t("composer.modelDefaultTag")}
                            </span>
                          ) : null}
                          {selected ? (
                            <Check aria-hidden="true" size={13} className="wa-model-option-check" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                <div className="wa-model-custom-row">
                  <input
                    type="text"
                    className="wa-model-custom-input"
                    value={customModel}
                    placeholder={t("composer.modelCustomPlaceholder")}
                    aria-label={t("composer.modelCustomPlaceholder")}
                    disabled={disabled || saving}
                    onChange={(event) => setCustomModel(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        applyCustomModel();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="wa-model-custom-apply"
                    disabled={disabled || saving || !customModel.trim()}
                    onClick={applyCustomModel}
                  >
                    {t("composer.modelApply")}
                  </button>
                </div>
              </div>
              <div className="wa-model-popover-divider" />
              <div className="wa-model-popover-section">
                <div className="wa-model-popover-heading">{t("composer.reasoningSection")}</div>
                <div
                  className="wa-reasoning-segments"
                  role="radiogroup"
                  aria-label={t("composer.reasoningSection")}
                >
                  {EFFORT_OPTIONS.map((option) => {
                    const selected = reasoningEffort === option.value;
                    const label = t(option.labelKey);
                    return (
                      <button
                        key={option.labelKey}
                        type="button"
                        role="radio"
                        aria-checked={selected}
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
                </div>
              </div>
            </div>,
            uiRoot.getOverlayContainer(triggerRef.current),
          )
        : null}
    </div>
  );
}
