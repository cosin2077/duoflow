import { type InputHTMLAttributes, useId, useState } from "react";
import { useI18n } from "../i18n/I18nContext";

/** Keep invalid drafts in the field; never send them through the save callback. */
export function NumberInput({ onBlur, onChange, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  const { t } = useI18n();
  const [invalid, setInvalid] = useState(false);
  const id = useId();
  return (
    <>
      <input
        {...props}
        type="number"
        aria-invalid={invalid || props["aria-invalid"] || undefined}
        aria-describedby={
          [props["aria-describedby"], invalid ? id : undefined].filter(Boolean).join(" ") ||
          undefined
        }
        onChange={(event) => {
          setInvalid(!event.currentTarget.validity.valid);
          onChange?.(event);
        }}
        onBlur={(event) => {
          const valid = event.currentTarget.validity.valid;
          setInvalid(!valid);
          if (valid) onBlur?.(event);
        }}
      />
      {invalid ? (
        <small id={id} role="alert" className="wa-field-error">
          {t("common.numberInvalid", {
            min: props.min !== undefined ? t("common.numberMin", { min: String(props.min) }) : "",
            max: props.max !== undefined ? t("common.numberMax", { max: String(props.max) }) : "",
          })}
        </small>
      ) : null}
    </>
  );
}
