import { Eye, EyeOff } from "lucide-react";
import { type TextareaHTMLAttributes, useState } from "react";

export function SecretTextarea({
  label,
  className,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string }) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="wa-secret-textarea">
      <textarea
        {...props}
        aria-label={label}
        className={`${className ?? ""}${visible ? "" : " wa-secret-textarea-masked"}`.trim()}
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
