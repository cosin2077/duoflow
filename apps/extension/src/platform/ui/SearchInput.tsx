import { Search, X } from "lucide-react";
import { forwardRef } from "react";
import { useI18n } from "../i18n/I18nContext";
import { IconButton } from "./Button";

export interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  inputClassName?: string;
  disabled?: boolean;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { value, onChange, placeholder, ariaLabel, className, inputClassName, disabled, onKeyDown },
  ref,
) {
  const { t } = useI18n();
  return (
    <div className={className ? `wa-ui-search ${className}` : "wa-ui-search"}>
      <Search size={14} strokeWidth={1.75} aria-hidden="true" className="wa-ui-search-icon" />
      <input
        ref={ref}
        type="search"
        className={inputClassName ? `wa-ui-search-input ${inputClassName}` : "wa-ui-search-input"}
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.preventDefault();
            event.stopPropagation();
            onChange("");
            return;
          }
          onKeyDown?.(event);
        }}
      />
      {value ? (
        <IconButton
          size="sm"
          className="wa-ui-search-clear"
          aria-label={t("ui.search.clear")}
          onClick={() => onChange("")}
        >
          <X size={12} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      ) : null}
    </div>
  );
});
