import { Select } from "../../platform/ui/Select";
export type SettingsSelectOption = { label: string; value: string; disabled?: boolean };
export function SettingsSelect({
  ariaLabel,
  id,
  value,
  options,
  disabled,
  triggerClassName,
  onChange,
}: {
  ariaLabel: string;
  id?: string;
  value: string;
  options: SettingsSelectOption[];
  disabled?: boolean;
  triggerClassName?: string;
  onChange(value: string): void;
}) {
  return (
    <Select
      id={id}
      aria-label={ariaLabel}
      value={value}
      options={options}
      disabled={disabled}
      className={triggerClassName}
      onChange={onChange}
    />
  );
}
