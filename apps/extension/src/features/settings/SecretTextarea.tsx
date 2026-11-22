import { Eye, EyeOff } from "lucide-react";
import { type TextareaHTMLAttributes, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

export function SecretTextarea({
  label,
  className,
  value,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string }) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  const hasValue = typeof value === "string" && value.length > 0;
  return (
    <span className="wa-secret-textarea">
      <textarea
        {...props}
        value={value}
        aria-label={label}
        className={`${className ?? ""}${hasValue && !visible ? " wa-secret-textarea-masked" : ""}`.trim()}
      />
      <button
        type="button"
        aria-label={
          visible ? t("settings.secret.hide", { label }) : t("settings.secret.show", { label })
        }
        aria-pressed={visible}
        onClick={() => setVisible((value) => !value)}
      >
        {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </button>
    </span>
  );
}
