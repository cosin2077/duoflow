import { type ComponentPropsWithoutRef, forwardRef } from "react";
import { Spinner } from "./Spinner";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-solid";
export type ButtonSize = "sm" | "md";

export interface ButtonProps extends ComponentPropsWithoutRef<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    loading = false,
    type = "button",
    disabled,
    className,
    children,
    ...props
  },
  ref,
) {
  const classes = [
    "wa-ui-btn",
    variant !== "secondary" ? `is-${variant}` : "",
    size === "sm" ? "is-sm" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Spinner size={size === "sm" ? 12 : 14} /> : null}
      {children}
    </button>
  );
});

export interface IconButtonProps extends Omit<ComponentPropsWithoutRef<"button">, "aria-label"> {
  "aria-label": string;
  variant?: "ghost" | "secondary" | "danger";
  size?: ButtonSize;
  tooltip?: string;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { variant = "ghost", size = "md", type = "button", tooltip, className, children, ...props },
  ref,
) {
  const classes = [
    "wa-ui-icon-btn",
    variant !== "ghost" ? `is-${variant}` : "",
    size === "sm" ? "is-sm" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button ref={ref} type={type} className={classes} data-tip={tooltip} {...props}>
      {children}
    </button>
  );
});
