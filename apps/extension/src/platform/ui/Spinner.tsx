import { LoaderCircle } from "lucide-react";

export function Spinner({
  size = 14,
  label,
  className,
}: {
  size?: 12 | 14 | 16 | 18;
  label?: string;
  className?: string;
}) {
  const icon = (
    <LoaderCircle
      size={size}
      strokeWidth={1.75}
      aria-hidden="true"
      className={className ? `wa-ui-spin ${className}` : "wa-ui-spin"}
    />
  );
  if (!label) return icon;
  return (
    <span className="wa-ui-spinner-wrap" role="status">
      {icon}
      <span>{label}</span>
    </span>
  );
}
