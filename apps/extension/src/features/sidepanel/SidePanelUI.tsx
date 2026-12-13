import { ArrowLeft } from "lucide-react";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

/** Small shared primitives for SidePanel screens. Keep behavior in callers. */
export function SidePanelCard({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <section className={`wa-r9-card ${className}`.trim()}>{children}</section>;
}

export function SidePanelRow({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`wa-r9-row ${className}`.trim()}>{children}</div>;
}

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
  const { className = "", "aria-label": ariaLabel, ...rest } = props;
  return <button {...rest} aria-label={ariaLabel} className={className || "wa-r9-button"} />;
}

export function SidePanelInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const { className = "", ...rest } = props;
  return <input {...rest} className={`wa-r9-input ${className}`.trim()} />;
}

export function SidePanelToggle({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <SidePanelButton
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      className={`wa-r9-toggle${checked ? " is-on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span />
    </SidePanelButton>
  );
}
