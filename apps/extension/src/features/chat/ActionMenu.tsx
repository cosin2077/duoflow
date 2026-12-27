import { MoreHorizontal } from "lucide-react";
import {
  Children,
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useInteractionModality } from "../../platform/ui/interaction-modality";
import { deepActiveElement, useUiRoot } from "../../platform/ui/ui-root";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";

type ActionButton = ReactElement<{
  title?: string | undefined;
  children?: ReactNode;
  role?: string | undefined;
  "aria-checked"?: boolean;
  "aria-label"?: string | undefined;
  className?: string;
  "data-tip"?: string | undefined;
}>;

function hasVisibleText(node: ReactNode): boolean {
  return Children.toArray(node).some((child) => {
    if (typeof child === "string" || typeof child === "number")
      return String(child).trim().length > 0;
    return isValidElement<{ children?: ReactNode }>(child) && hasVisibleText(child.props.children);
  });
}

/** Shared overflow menu; portal avoids clipping by the conversation scroll container. */
export function ActionMenu({
  label,
  children,
  icon,
  tooltip = true,
  disabled = false,
  disabledDescription,
  compact = false,
  inline = false,
  triggerRef,
  description,
  align = "end",
  menuKind,
}: {
  label: string;
  children: ReactNode;
  icon?: ReactNode;
  tooltip?: boolean | string;
  disabled?: boolean;
  disabledDescription?: string | undefined;
  /** Tight 220px rows used by the native side panel. */
  compact?: boolean;
  inline?: boolean;
  triggerRef?: RefObject<HTMLButtonElement | null> | undefined;
  description?: string | undefined;
  align?: "start" | "end";
  menuKind?: string | undefined;
}) {
  const id = useId();
  const uiRoot = useUiRoot();
  const internalTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? internalTrigger;
  const [open, setOpen] = useState(false);
  const modality = useInteractionModality();
  const keyboard = !inline && modality === "keyboard";
  const menu = useManagedDialog<HTMLDivElement>(
    () => close(true),
    '[role^="menuitem"]:not(:disabled)',
    { enabled: open, trigger: null, modal: false, trapFocus: false },
  );
  const [position, setPosition] = useState({ left: 8, top: 8, transformOrigin: "top right" });
  useEffect(() => {
    if (disabled || inline) setOpen(false);
  }, [disabled, inline]);
  const buttons = Children.toArray(children).filter(isValidElement) as ActionButton[];
  const close = (restore = false) => {
    const ownerDoc = trigger.current?.ownerDocument;
    const active = ownerDoc ? deepActiveElement(ownerDoc) : null;
    const focusStillInMenu =
      !active || active === ownerDoc?.body || Boolean(menu.current?.contains(active));
    setOpen(false);
    if (restore && focusStillInMenu) trigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!open || !menu.current || !trigger.current) return;
    const rect = trigger.current.getBoundingClientRect();
    // Entrance scale transforms must not shift the final anchor.
    const content = { width: menu.current.offsetWidth, height: menu.current.offsetHeight };
    const view = trigger.current.ownerDocument.defaultView;
    const below = rect.bottom + content.height + 8 <= (view?.innerHeight ?? 600);
    setPosition({
      left: Math.max(
        8,
        Math.min(
          align === "start" ? rect.left : rect.right - content.width,
          (view?.innerWidth ?? 800) - content.width - 8,
        ),
      ),
      top: below ? rect.bottom + 4 : Math.max(8, rect.top - content.height - 4),
      transformOrigin: `${below ? "top" : "bottom"} ${align === "start" ? "left" : "right"}`,
    });
    menu.current
      .querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus({ preventScroll: true });
  }, [open, menu, align, trigger]);
  useEffect(() => {
    if (!open) return;
    const document = trigger.current?.ownerDocument;
    const view = document?.defaultView;
    if (!document) return;
    const outside = (event: PointerEvent) => {
      if (
        !event.composedPath().includes(menu.current as EventTarget) &&
        !event.composedPath().includes(trigger.current as EventTarget)
      )
        setOpen(false);
    };
    const openedAt = Date.now();
    const viewport = () => setOpen(false);
    const scroll = (event: Event) => {
      if (Date.now() - openedAt < 260) return;
      if (!event.composedPath().includes(menu.current as EventTarget)) setOpen(false);
    };
    const another = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("wa-action-menu-open", another);
    view?.addEventListener("resize", viewport);
    view?.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("wa-action-menu-open", another);
      view?.removeEventListener("resize", viewport);
      view?.removeEventListener("scroll", scroll, true);
    };
  }, [open, id, menu, trigger]);
  if (inline) {
    return (
      <fieldset className="wa-header-expanded-actions" aria-label={label}>
        {buttons
          .filter((button) => !button.props.className?.includes("wa-r1-compact-header-item"))
          .map((button) =>
            cloneElement(button, {
              role: undefined,
              title: undefined,
              "data-tip": button.props["aria-label"],
              className: "wa-header-button",
            }),
          )}
      </fieldset>
    );
  }
  return (
    <div className="wa-action-menu">
      <button
        ref={trigger}
        disabled={disabled}
        type="button"
        className={`wa-header-button wa-more-button${keyboard ? "" : " wa-pointer-focus"}`}
        data-menu-kind={menuKind}
        data-tip={typeof tooltip === "string" ? tooltip : tooltip ? label : undefined}
        aria-label={label}
        aria-description={disabled && disabledDescription ? disabledDescription : description}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          if (open) close(true);
          else {
            trigger.current?.ownerDocument.dispatchEvent(
              new CustomEvent("wa-action-menu-open", { detail: id }),
            );
            setOpen(true);
          }
        }}
        onKeyDown={(event) => {
          if (open && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close(true);
            return;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            trigger.current?.ownerDocument.dispatchEvent(
              new CustomEvent("wa-action-menu-open", { detail: id }),
            );
            setOpen(true);
          }
        }}
      >
        {icon ?? <MoreHorizontal aria-hidden="true" size={16} />}
      </button>
      {open
        ? createPortal(
            <div
              ref={menu}
              id={id}
              className={`wa-action-popover${compact ? " wa-sidepanel-menu" : ""}${keyboard ? "" : " wa-pointer-focus"}`}
              data-action-menu
              role="menu"
              aria-label={label}
              style={position}
              onPointerDown={(event) => {
                event.stopPropagation();
              }}
              onClick={() => {
                queueMicrotask(() => close(true));
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  close(true);
                  return;
                }
                if (event.key === "Tab") {
                  close(true);
                  return;
                }
                if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                const enabled = [
                  ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                    "button:not(:disabled)",
                  ),
                ];
                const current = enabled.indexOf(
                  deepActiveElement(event.currentTarget.ownerDocument) as HTMLButtonElement,
                );
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? enabled.length - 1
                      : (current + (event.key === "ArrowUp" ? -1 : 1) + enabled.length) %
                        enabled.length;
                enabled[next]?.focus();
              }}
            >
              {renderItems(buttons)}
            </div>,
            uiRoot.getOverlayContainer(trigger.current),
          )
        : null}
    </div>
  );
}

/**
 * Wrap raw text nodes in an ellipsizing label span so single-line menu rows
 * truncate cleanly instead of triggering a horizontal scrollbar.
 */
function normalizeMenuChildren(node: ReactNode): ReactNode {
  return Children.map(node, (child) => {
    if (typeof child === "string" || typeof child === "number") {
      const text = String(child);
      if (text.trim().length === 0) return null;
      return <span className="wa-action-menu-label">{text}</span>;
    }
    return child;
  });
}

/**
 * One flat list: every action is a first-level row, matching the rest of the product's menus.
 * Icon-only rows get their accessible name printed as the label; the first of a run of
 * trailing file actions carries the divider class so the groups stay visually separated.
 */
const renderItems = (buttons: ActionButton[]) => {
  const isSecondary = (button: ActionButton) =>
    button.props.className?.includes("wa-r9-secondary-action");
  const hasSecondary = buttons.some((button) => !isSecondary(button));
  let secondaryStarted = false;
  return buttons.map((button) => {
    const secondary = isSecondary(button);
    const secondaryFirst = hasSecondary && secondary && !secondaryStarted;
    if (secondary) secondaryStarted = true;
    const accessibleName = button.props["aria-label"] ?? button.props.title;
    const hasText = hasVisibleText(button.props.children);
    return cloneElement(button, {
      "aria-label": accessibleName,
      role:
        button.props.role === "menuitemcheckbox"
          ? "menuitemcheckbox"
          : button.props["aria-checked"] === undefined
            ? "menuitem"
            : "menuitemradio",
      title: undefined,
      "data-tip": undefined,
      className:
        `${button.props.className ?? ""}${secondaryFirst ? " wa-r9-secondary-action-first" : ""}`.trim(),
      children: (
        <>
          {hasText ? normalizeMenuChildren(button.props.children) : button.props.children}
          {hasText ? null : <span className="wa-action-menu-label">{accessibleName}</span>}
        </>
      ),
    });
  });
};
