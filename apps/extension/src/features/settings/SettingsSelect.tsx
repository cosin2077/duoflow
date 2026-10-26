import { Select } from "../../platform/ui/Select";
export type SettingsSelectOption = { label: string; value: string; disabled?: boolean };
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
  return (
    <Select
      aria-label={ariaLabel}
      value={value}
      options={options}
      disabled={disabled}
      className={triggerClassName}
      onChange={onChange}
    />
  );
}
