import { ChevronLeft, ChevronRight } from "lucide-react";
import { createContext, type ReactNode, useContext, useId } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { SettingsHelp } from "./SettingsHelp";

export const SettingsDesignContext = createContext(false);
export const useSettingsDesign = () => useContext(SettingsDesignContext);

export function SettingsGroup({
  title,
  children,
  note,
  id,
  section,
  advanced = false,
}: {
  title?: string;
  children: ReactNode;
  note?: ReactNode;
  id?: string | undefined;
  section?: string;
  advanced?: boolean;
}) {
  const generated = useId();
  const heading = id ?? generated;
  return (
    <section
      className="wa-set-group"
      aria-labelledby={title ? heading : undefined}
      data-settings-section={section}
      data-settings-level={advanced ? "advanced" : undefined}
    >
      {title ? (
        <h2
          className="wa-set-group-title"
          id={heading}
          title={typeof note === "string" ? note : undefined}
        >
          {title}
        </h2>
      ) : null}
      <div className="wa-set-group-box">{children}</div>
      {note ? <p className="wa-set-group-note">{note}</p> : null}
    </section>
  );
}

export function SettingsRow({
  accessibleName,
  title,
  description,
  children,
  onClick,
  success = false,
}: {
  accessibleName?: string;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  onClick?: (() => void) | undefined;
  success?: boolean;
}) {
  const content = (
    <>
      <span className="wa-set-row-main">
        <span className="wa-set-row-title">{title}</span>
        {description ? (
          <span className={`wa-set-row-desc${success ? " is-ok" : ""}`}>{description}</span>
        ) : null}
      </span>
      {children}
      {onClick ? <ChevronRight className="wa-set-chevron" size={16} aria-hidden="true" /> : null}
    </>
  );
  return onClick ? (
    <button
      className="wa-set-row is-link"
      type="button"
      aria-label={accessibleName}
      onClick={onClick}
    >
      {content}
    </button>
  ) : (
    <div className="wa-set-row">{content}</div>
  );
}

export function SettingsField({
  label,
  id,
  children,
  actions,
  configured = false,
  help,
  error,
  advanced = false,
  optionsTag,
  optionsClassName,
}: {
  label: string;
  id?: string | undefined;
  children: ReactNode;
  actions?: ReactNode;
  configured?: boolean;
  help?: ReactNode;
  error?: string | undefined;
  advanced?: boolean | undefined;
  optionsTag?: "label" | "div";
  optionsClassName?: string;
}) {
  const { t } = useI18n();
  const sidepanel = useSettingsDesign();
  if (!sidepanel && optionsTag) {
    const Tag = optionsTag === "label" && help ? "div" : optionsTag;
    return (
      <Tag
        className={optionsClassName ?? "wa-field"}
        data-settings-level={advanced ? "advanced" : undefined}
        {...(Tag === "label" ? { htmlFor: id } : {})}
      >
        {Tag === "label" ? (
          <span className="wa-field-label">{label}</span>
        ) : (
          <div className="wa-set-field-head">
            <label className="wa-field-label" htmlFor={id}>
              {label}
            </label>
            {help && !error ? (
              <SettingsHelp label={t("settings.field.helpAria", { label })}>{help}</SettingsHelp>
            ) : null}
          </div>
        )}
        {children}
        {error ? <small role="alert">{error}</small> : null}
      </Tag>
    );
  }
  return (
    <div
      className="wa-set-field"
      data-settings-level={advanced ? "advanced" : undefined}
      data-settings-label={label}
    >
      <div className="wa-set-field-head">
        <label htmlFor={id}>{label}</label>
        {configured ? (
          <span className="wa-set-field-status">{t("settings.field.configured")}</span>
        ) : null}
        {help && !error ? (
          <SettingsHelp label={t("settings.field.helpAria", { label })}>{help}</SettingsHelp>
        ) : null}
      </div>
      {children}
      {actions ? <span className="wa-set-field-actions">{actions}</span> : null}
      {error ? (
        <small className="wa-set-field-error" role="alert">
          {error}
        </small>
      ) : null}
    </div>
  );
}

export function SettingsInput({
  id,
  label,
  value,
  onChange,
  multiline = false,
  maxLength,
  required = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange(value: string): void;
  multiline?: boolean;
  maxLength: number;
  required?: boolean;
}) {
  return (
    <SettingsField label={label} id={id}>
      {multiline ? (
        <textarea
          id={id}
          aria-label={label}
          required={required}
          maxLength={maxLength}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      ) : (
        <input
          id={id}
          aria-label={label}
          required={required}
          maxLength={maxLength}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      )}
    </SettingsField>
  );
}

export function SettingsButton({
  children,
  variant = "default",
  type = "button",
  ...props
}: import("react").ComponentPropsWithoutRef<"button"> & {
  variant?: "default" | "primary" | "danger";
}) {
  return (
    <button
      {...props}
      type={type}
      className={`${props.className ?? ""} wa-set-btn is-${variant}`.trim()}
    >
      {children}
    </button>
  );
}

export function SettingsSubHeader({ title, onBack }: { title: string; onBack(): void }) {
  const { t } = useI18n();
  return (
    <header className="wa-set-subheader">
      <button type="button" aria-label={t("settings.subHeader.back")} onClick={onBack}>
        <ChevronLeft size={16} aria-hidden="true" />
      </button>
      <strong>{title}</strong>
    </header>
  );
}

export function SettingsSwitchRow({
  label,
  description,
  checked,
  onChange,
  id,
  disabled = false,
  advanced = false,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange(value: boolean): void;
  id?: string | undefined;
  disabled?: boolean;
  advanced?: boolean | undefined;
}) {
  const generated = useId();
  const control = id ?? generated;
  return (
    <div
      className={`wa-set-row${disabled ? " is-disabled" : ""}`}
      data-settings-label={label}
      data-settings-level={advanced ? "advanced" : undefined}
    >
      <label className="wa-set-row-main" htmlFor={control}>
        <span className="wa-set-row-title">{label}</span>
        {description ? (
          <span className="wa-set-row-desc" title={description}>
            {description}
          </span>
        ) : null}
      </label>
      <label className="wa-set-switch" htmlFor={control}>
        <input
          id={control}
          type="checkbox"
          role="switch"
          aria-label={label}
          aria-checked={checked}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
        <span aria-hidden="true" />
      </label>
    </div>
  );
}

/** A single group structure for every sidepanel category; options keeps its existing header. */
export function SettingsSection({
  heading,
  title,
  children,
  note,
  groupedChildren = false,
  ...props
}: import("react").ComponentPropsWithoutRef<"section"> & {
  heading: ReactNode;
  title: string;
  note?: ReactNode;
  groupedChildren?: boolean;
}) {
  const sidepanel = useSettingsDesign();
  const generated = useId();
  const headingId = props["aria-labelledby"] ?? generated;
  if (!sidepanel)
    return (
      <section {...props}>
        {heading}
        {children}
      </section>
    );
  if (groupedChildren)
    return (
      <section {...props} aria-label={title} aria-labelledby={undefined} className="wa-set-page">
        {children}
        {note ? <p className="wa-set-group-note">{note}</p> : null}
      </section>
    );
  return (
    <section {...props} className="wa-settings-section wa-set-group" aria-labelledby={headingId}>
      <h2 className="wa-set-group-title" id={headingId}>
        {title}
      </h2>
      <div className="wa-set-group-box">{children}</div>
      {note ? (
        <p className="wa-set-group-note" role="note">
          {note}
        </p>
      ) : null}
    </section>
  );
}
