import { Eye, EyeOff, Trash2 } from "lucide-react";
import { type InputHTMLAttributes, type ReactNode, useState } from "react";

export function SecretInput({
  label,
  configured = false,
  onClear,
  clearLabel,
  children,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  configured?: boolean;
  onClear?: () => void;
  clearLabel?: string;
  children?: ReactNode;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="wa-secret-input">
      <input {...props} aria-label={label} type={visible ? "text" : "password"} />
      <button
        type="button"
        aria-label={`${visible ? "隐藏" : "显示"} ${label}`}
        onClick={() => setVisible((value) => !value)}
      >
        {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </button>
      {onClear ? (
        <button
          type="button"
          className="wa-secret-clear"
          aria-label={clearLabel ?? `清除 ${label}`}
          title={clearLabel ?? `清除 ${label}`}
          disabled={!configured}
          onClick={onClear}
        >
          <Trash2 aria-hidden="true" />
        </button>
      ) : null}
      {children}
    </span>
  );
}
