import type { ReactNode } from "react";

export function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  const classes = ["wa-ui-empty", compact ? "is-compact" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={classes}>
      {icon ? (
        <div className="wa-ui-empty-icon" aria-hidden="true">
          {icon}
        </div>
      ) : null}
      <p className="wa-ui-empty-title">{title}</p>
      {description ? <p className="wa-ui-empty-desc">{description}</p> : null}
      {action ? <div>{action}</div> : null}
    </div>
  );
}
