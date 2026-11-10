import { Eye, EyeOff } from "lucide-react";
import { type TextareaHTMLAttributes, useState } from "react";

export function SecretTextarea({
  label,
  className,
  value,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string }) {
  const [visible, setVisible] = useState(false);
  const hasValue = typeof value === "string" && value.length > 0;
  return (
    <span className="wa-secret-textarea">
      <textarea
        {...props}
        value={value}
        aria-label={label}
        className={`${className ?? ""}${hasValue && !visible ? " wa-secret-textarea-masked" : ""}`.trim()}
      />
      <button
        type="button"
        aria-label={`${visible ? "隐藏" : "显示"} ${label}`}
        aria-pressed={visible}
        onClick={() => setVisible((value) => !value)}
      >
        {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </button>
    </span>
  );
}
