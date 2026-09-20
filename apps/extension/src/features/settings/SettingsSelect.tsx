import { useState } from "react";

export type SettingsSelectOption = { label: string; value: string };

export function SettingsSelect({
  ariaLabel,
  value,
  options,
  disabled,
  triggerClassName,
  onChange,
}: {
  ariaLabel: string;
  value: string;
  options: SettingsSelectOption[];
  disabled?: boolean;
  triggerClassName?: string;
  onChange(value: string): void;
}) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value) ?? options[0];

  return (
    <>
      <select
        className="wa-select-native wa-input-f"
        aria-label={ariaLabel}
        aria-disabled={disabled ? "true" : undefined}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.currentTarget.value);
          setOpen(false);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        className={`${triggerClassName ?? "wa-select-trigger"}${open ? " is-open" : ""}`}
        aria-label={`${ariaLabel}选项`}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{selected?.label ?? value}</span>
      </button>
      {open ? (
        <div className="wa-select-layer" role="listbox" aria-label={ariaLabel}>
          {options.map((option) => (
            <button
              type="button"
              role="option"
              aria-selected={option.value === value}
              className="wa-select-option"
              key={option.value}
              onClick={() => {
                onChange(option.value);
                setOpen(false);
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
