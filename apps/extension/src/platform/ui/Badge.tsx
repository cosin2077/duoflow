import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger";

export function Badge({
  tone = "neutral",
  size = "sm",
  dot = false,
  className,
  children,
}: {
  tone?: BadgeTone;
  size?: "sm" | "md";
  dot?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const classes = [
    "wa-ui-badge",
    tone !== "neutral" ? `is-${tone}` : "",
    size === "md" ? "is-md" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <span className={classes}>
      {dot ? <span className="wa-ui-badge-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
