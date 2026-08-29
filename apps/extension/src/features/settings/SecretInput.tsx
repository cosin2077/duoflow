import { Eye, EyeOff } from "lucide-react";
import { type InputHTMLAttributes, useState } from "react";

export function SecretInput({
  label,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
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
    </span>
  );
}
