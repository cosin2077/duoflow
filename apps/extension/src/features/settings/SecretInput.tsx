import { Eye, EyeOff, Trash2 } from "lucide-react";
import { type InputHTMLAttributes, type ReactNode, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

export function SecretInput({
  label,
  configured = false,
  onClear,
  clearLabel,
  children,
  headerActions,
  bare: _bare,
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
  const [visible, setVisible] = useState(false);
  const resolvedClearLabel = clearLabel ?? t("settings.secret.clear", { label });
  return (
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
      {headerActions}
      {onClear ? (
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
}
