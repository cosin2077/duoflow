import { ArrowLeft } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

export function SidePanelSubHeader({
  title,
  onBack,
  actions,
}: {
  title: string;
  onBack: () => void;
  actions?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <header className="wa-r9-sub-header">
      <SidePanelButton
        type="button"
        aria-label={t("sidepanel.backToChat")}
        className="wa-r9-sub-header-back"
        onClick={onBack}
      >
        <ArrowLeft aria-hidden="true" size={16} strokeWidth={1.75} />
      </SidePanelButton>
      <strong>{title}</strong>
      {actions}
    </header>
  );
}

export function SidePanelButton(
  props: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> & { "aria-label": string },
) {
  const { className = "", type = "button", "aria-label": ariaLabel, ...rest } = props;
  return (
    <button {...rest} type={type} aria-label={ariaLabel} className={className || "wa-r9-button"} />
  );
}
