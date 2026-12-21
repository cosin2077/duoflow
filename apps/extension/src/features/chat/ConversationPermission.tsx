import type { RunMode } from "@duoflow/contracts";
import type { StaticMessageKey } from "@duoflow/i18n";
import { Check, ChevronDown, Eye, Settings, Shield, Zap } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { ActionMenu } from "./ActionMenu";
import { formatErrorSummary } from "./error-presentation";

export interface ConversationPermissionProps {
  mode?: RunMode | undefined;
  /** Inherited mode is supplementary information; the trigger always names the selection. */
  effectiveMode?: RunMode | undefined;
  disabled?: boolean | undefined;
  disabledDescription?: string | undefined;
  onChange(mode: RunMode | undefined): Promise<void>;
  onSaving?(saving: boolean): void;
  onError?(message: string): void;
}
const options = [
  {
    mode: undefined,
    labelKey: "permission.followGlobal",
    descKey: "permission.followGlobalDesc",
    Icon: Settings,
  },
  {
    mode: "read_only",
    labelKey: "permission.readOnly",
    descKey: "permission.readOnlyDesc",
    Icon: Eye,
  },
  {
    mode: "guarded",
    labelKey: "permission.guarded",
    descKey: "permission.guardedDesc",
    Icon: Shield,
  },
  {
    mode: "autonomous",
    labelKey: "permission.autonomous",
    descKey: "permission.autonomousDesc",
    // Zap, not Play: the triangle read as a media "play/pause" control (R3-A/Q2).
    Icon: Zap,
  },
] as const satisfies ReadonlyArray<{
  mode: RunMode | undefined;
  labelKey: StaticMessageKey;
  descKey: StaticMessageKey;
  Icon: typeof Settings;
}>;
export function ConversationPermission({
  mode,
  effectiveMode,
  disabled,
  disabledDescription,
  onChange,
  onSaving,
  onError,
}: ConversationPermissionProps) {
  const { t, locale } = useI18n();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const selected = options.find((option) => option.mode === mode) ?? options[0];
  const inherited =
    mode === undefined && effectiveMode !== undefined
      ? (options.find((option) => option.mode === effectiveMode) ?? undefined)
      : undefined;
  const TriggerIcon = selected.Icon;
  const selectedLabel = t(selected.labelKey);
  const inheritedLabel = inherited ? t(inherited.labelKey) : undefined;
  const triggerText = mode === undefined ? t("permission.followGlobalShort") : selectedLabel;
  const description =
    inherited && inheritedLabel
      ? t("permission.inheritedDesc", {
          label: inheritedLabel,
          description: t(inherited.descKey),
        })
      : t(selected.descKey);
  return (
    <div
      className={`wa-permission-control${mode !== undefined ? " is-override" : ""}`}
      data-permission-mode={mode}
    >
      <ActionMenu
        align="start"
        label={t("permission.menuLabel", { label: selectedLabel })}
        tooltip={inheritedLabel ? t("permission.inheritedTip", { label: inheritedLabel }) : false}
        description={description}
        icon={
          <>
            <TriggerIcon aria-hidden="true" size={14} strokeWidth={1.6} />
            <span className="wa-r9-permission-label">{triggerText}</span>
            <ChevronDown aria-hidden="true" size={12} strokeWidth={1.8} className="wa-r9-chevron" />
          </>
        }
        disabled={disabled || saving}
        disabledDescription={disabledDescription}
      >
        {options.map((option) => {
          const optionLabel = t(option.labelKey);
          const optionDesc = t(option.descKey);
          const isZh = locale.toLowerCase().startsWith("zh");
          const inheritedPart = inheritedLabel
            ? t("permission.inheritedTip", { label: inheritedLabel }).replace(/^[^·]*·\s*/u, "")
            : "";
          const visibleDesc =
            option.mode === undefined && inheritedPart
              ? isZh
                ? `${optionDesc}（${inheritedPart}）`
                : `${optionDesc} (${inheritedPart})`
              : optionDesc;
          return (
            <button
              key={option.labelKey}
              type="button"
              className="wa-permission-item"
              role="menuitemradio"
              aria-label={optionLabel}
              aria-description={optionDesc}
              aria-checked={option.mode === mode}
              disabled={disabled || saving}
              onClick={(event) => {
                if (!event.nativeEvent.isTrusted || disabled || saving) return;
                setSaving(true);
                onSaving?.(true);
                setError(undefined);
                void onChange(option.mode)
                  .catch((cause: unknown) => {
                    const message = formatErrorSummary(cause, t("permission.saveError"));
                    if (onError) onError(message);
                    else setError(message);
                  })
                  .finally(() => {
                    setSaving(false);
                    onSaving?.(false);
                  });
              }}
            >
              <option.Icon aria-hidden="true" size={16} />
              <span className="wa-permission-item-copy">
                <strong>{optionLabel}</strong>
                <small>{visibleDesc}</small>
              </span>
              {option.mode === mode ? <Check aria-hidden="true" size={16} /> : null}
            </button>
          );
        })}
      </ActionMenu>
      {!onError && error ? (
        <span className="wa-permission-error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
