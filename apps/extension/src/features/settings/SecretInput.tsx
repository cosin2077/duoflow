import { Eye, EyeOff, Trash2 } from "lucide-react";
import { type InputHTMLAttributes, type ReactNode, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { SettingsField, useSettingsDesign } from "./SettingsDesign";

export function SecretInput({
  label,
  configured = false,
  onClear,
  clearLabel,
  children,
  headerActions,
  bare = false,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  configured?: boolean;
  onClear?: () => void;
  clearLabel?: string;
  children?: ReactNode;
  headerActions?: ReactNode;
  bare?: boolean;
}) {
  const { t } = useI18n();
  const sidepanel = useSettingsDesign();
  const [visible, setVisible] = useState(false);
  const resolvedClearLabel = clearLabel ?? t("settings.secret.clear", { label });
  const control = (
    <span className="wa-secret-input">
      <input {...props} aria-label={label} type={visible ? "text" : "password"} />
      <button
        type="button"
        aria-label={
          visible ? t("settings.secret.hide", { label }) : t("settings.secret.show", { label })
        }
        onClick={() => setVisible((value) => !value)}
      >
        {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </button>
      {sidepanel ? null : headerActions}
      {!sidepanel && onClear ? (
        <button
          type="button"
          className="wa-secret-clear"
          aria-label={resolvedClearLabel}
          data-tip={resolvedClearLabel}
          disabled={!configured}
          onClick={onClear}
        >
          <Trash2 aria-hidden="true" />
        </button>
      ) : null}
      {children}
    </span>
  );
  return sidepanel && !bare ? (
    <SettingsField
      label={label}
      id={props.id}
      configured={configured}
      actions={
        <>
          {headerActions}
          {onClear && configured ? (
            <button
              type="button"
              className="wa-set-text-btn is-danger"
              aria-label={resolvedClearLabel}
              onClick={onClear}
            >
              {t("settings.secret.clearShort")}
            </button>
          ) : null}
        </>
      }
    >
      {control}
    </SettingsField>
  ) : (
    control
  );
}
