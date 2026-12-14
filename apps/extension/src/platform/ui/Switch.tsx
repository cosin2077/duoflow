import type { ReactNode } from "react";

export function Switch({
  checked,
  onChange,
  disabled = false,
  id,
  label,
  ariaLabel,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  label?: ReactNode;
  ariaLabel?: string;
  className?: string;
}) {
  const classes = ["wa-ui-switch", disabled ? "is-disabled" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");
  return (
    <label className={classes}>
      <input
        id={id}
        type="checkbox"
        role="switch"
        className="wa-ui-switch-input"
        checked={checked}
        aria-checked={checked}
        aria-label={label ? undefined : ariaLabel}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="wa-ui-switch-track" aria-hidden="true">
        <span className="wa-ui-switch-thumb" />
      </span>
      {label ? <span>{label}</span> : null}
    </label>
  );
}
