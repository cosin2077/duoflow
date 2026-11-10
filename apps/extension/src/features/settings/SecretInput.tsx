import { Eye, EyeOff, Trash2 } from "lucide-react";
import { type InputHTMLAttributes, type ReactNode, useState } from "react";
import { SettingsField, useSettingsDesign } from "./SettingsDesign";

export function SecretInput({
  label,
  configured = false,
  onClear,
  clearLabel,
  children,
  headerActions,
  bare = false,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  configured?: boolean;
  onClear?: () => void;
  clearLabel?: string;
  children?: ReactNode;
  headerActions?: ReactNode;
  bare?: boolean;
}) {
  const sidepanel = useSettingsDesign();
  const [visible, setVisible] = useState(false);
  const control = (
    <span className="wa-secret-input">
      <input {...props} aria-label={label} type={visible ? "text" : "password"} />
      <button
        type="button"
        aria-label={`${visible ? "隐藏" : "显示"} ${label}`}
        onClick={() => setVisible((value) => !value)}
      >
        {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </button>
      {sidepanel ? null : headerActions}
      {!sidepanel && onClear ? (
        <button
          type="button"
          className="wa-secret-clear"
          aria-label={clearLabel ?? `清除 ${label}`}
          data-tip={clearLabel ?? `清除 ${label}`}
          disabled={!configured}
          onClick={onClear}
        >
          <Trash2 aria-hidden="true" />
        </button>
      ) : null}
      {children}
    </span>
  );
  return sidepanel && !bare ? (
    <SettingsField
      label={label}
      id={props.id}
      configured={configured}
      actions={
        <>
          {headerActions}
          {onClear && configured ? (
            <button
              type="button"
              className="wa-set-text-btn is-danger"
              aria-label={clearLabel ?? `清除 ${label}`}
              onClick={onClear}
            >
              清除
            </button>
          ) : null}
        </>
      }
    >
      {control}
    </SettingsField>
  ) : (
    control
  );
}
