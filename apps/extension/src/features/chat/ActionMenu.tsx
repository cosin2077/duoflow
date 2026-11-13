import { ChevronLeft, ChevronRight, MoreHorizontal } from "lucide-react";
import "./sidepanel-menus.css";
import {
  Children,
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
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
  nestSecondary = false,
  inline = false,
  description,
  align = "end",
}: {
  label: string;
  children: ReactNode;
  icon?: ReactNode;
  tooltip?: boolean | string;
  disabled?: boolean;
  disabledDescription?: string | undefined;
  nestSecondary?: boolean;
  inline?: boolean;
  description?: string | undefined;
  align?: "start" | "end";
}) {
  const id = useId();
  const uiRoot = useUiRoot();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  useEffect(() => {
    if (inline) return;
    const document = trigger.current?.ownerDocument;
    if (!document) return;
    const key = () => setKeyboard(true);
    const pointer = () => setKeyboard(false);
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", pointer, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", pointer, true);
    };
  }, [inline]);
  const menu = useManagedDialog<HTMLDivElement>(
    () => {
      if (moreOpen) setMoreOpen(false);
      else setOpen(false);
    },
    '[role^="menuitem"]:not(:disabled)',
    { enabled: open, trigger: trigger.current, modal: false, trapFocus: false },
  );
  const [position, setPosition] = useState({ left: 8, top: 8, transformOrigin: "top right" });
  useEffect(() => {
    if (disabled || inline) setOpen(false);
  }, [disabled, inline]);
  const buttons = Children.toArray(children).filter(isValidElement) as ActionButton[];
  const sidePanelMenu = nestSecondary;
  const isSecondary = (button: ActionButton) =>
    button.props.className?.includes("wa-r9-secondary-action") ||
    button.props["aria-label"] === "在页面输入";
  const hasSecondary =
    sidePanelMenu && buttons.some(isSecondary) && buttons.some((b) => !isSecondary(b));
  const close = (restore = false) => {
    setOpen(false);
    setMoreOpen(false);
    if (restore) trigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    void moreOpen; // Reposition and focus the first item when replacing a submenu.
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
  }, [open, moreOpen, menu, align]);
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
    const viewport = () => setOpen(false);
    const scroll = (event: Event) => {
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
  }, [open, id, menu]);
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
        onPointerDown={() => setKeyboard(false)}
        data-tip={typeof tooltip === "string" ? tooltip : tooltip ? label : undefined}
        aria-label={label}
        aria-description={disabled && disabledDescription ? disabledDescription : description}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          if (open) close(true);
          else {
            setMoreOpen(false);
            trigger.current?.ownerDocument.dispatchEvent(
              new CustomEvent("wa-action-menu-open", { detail: id }),
            );
            setOpen(true);
          }
        }}
        onKeyDown={(event) => {
          setKeyboard(true);
          if (open && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close(true);
            return;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setMoreOpen(false);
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
              className={`wa-action-popover${hasSecondary ? " wa-sidepanel-more" : ""}${keyboard ? "" : " wa-pointer-focus"}`}
              data-action-menu
              role="menu"
              aria-label={label}
              style={position}
              onPointerDown={(event) => {
                setKeyboard(false);
                event.stopPropagation();
              }}
              onClick={() => {
                queueMicrotask(() => close(true));
              }}
              onKeyDown={(event) => {
                setKeyboard(true);
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  if (moreOpen) setMoreOpen(false);
                  else close(true);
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
              {hasSecondary && moreOpen ? (
                <button
                  type="button"
                  role="menuitem"
                  aria-label="返回更多对话操作"
                  onClick={(event) => {
                    event.stopPropagation();
                    setMoreOpen(false);
                  }}
                >
                  <ChevronLeft aria-hidden="true" size={16} />
                  返回
                </button>
              ) : null}
              {(() => {
                let secondaryStarted = false;
                return buttons
                  .filter((button) => !hasSecondary || Boolean(isSecondary(button)) === moreOpen)
                  .map((button) => {
                    const secondary = button.props.className?.includes("wa-r9-secondary-action");
                    const secondaryFirst = secondary && !secondaryStarted;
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
                          {button.props.children}
                          {hasText ? null : <span>{accessibleName}</span>}
                        </>
                      ),
                    });
                  });
              })()}
              {hasSecondary && !moreOpen ? (
                <button
                  type="button"
                  role="menuitem"
                  aria-label="更多操作"
                  aria-haspopup="menu"
                  onClick={(event) => {
                    event.stopPropagation();
                    setMoreOpen(true);
                  }}
                >
                  <MoreHorizontal aria-hidden="true" size={16} />
                  <span>更多操作</span>
                  <ChevronRight className="wa-submenu-chevron" aria-hidden="true" size={16} />
                </button>
              ) : null}
            </div>,
            uiRoot.getOverlayContainer(trigger.current),
          )
        : null}
    </div>
  );
}
