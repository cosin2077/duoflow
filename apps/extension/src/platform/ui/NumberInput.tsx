import { type InputHTMLAttributes, useId, useState } from "react";

/** Keep invalid drafts in the field; never send them through the save callback. */
export function NumberInput({ onBlur, onChange, ...props }: InputHTMLAttributes<HTMLInputElement>) {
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
          请输入有效数值{props.min !== undefined ? `，最小 ${props.min}` : ""}
          {props.max !== undefined ? `，最大 ${props.max}` : ""}。
        </small>
      ) : null}
    </>
  );
}
