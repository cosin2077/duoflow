import { Info } from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { deepActiveElement, getUiOverlayContainer } from "../../platform/ui/ui-root";

/** Explanatory content stays outside the settings flow, including inside scrolling side panels. */
export function SettingsHelp({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  const cancelClose = () => clearTimeout(timer.current);
  const show = () => {
    cancelClose();
    setOpen(true);
  };
  const leave = () => {
    cancelClose();
    timer.current = setTimeout(() => {
      const button = trigger.current;
      const help = tooltip.current;
      const active = button ? deepActiveElement(button.ownerDocument) : null;
      if (
        button === active ||
        help?.contains(active ?? null) ||
        button?.matches(":hover") ||
        help?.matches(":hover")
      )
        return;
      setOpen(false);
    }, 120);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    const button = trigger.current;
    const help = tooltip.current;
    if (!open || !button || !help) return;
    const rect = button.getBoundingClientRect();
    const box = help.getBoundingClientRect();
    const doc = button.ownerDocument;
    const width = doc.documentElement.clientWidth || doc.defaultView?.innerWidth || 0;
    const height = doc.documentElement.clientHeight || doc.defaultView?.innerHeight || 0;
    setPosition({
      left: Math.max(8, Math.min(rect.right - box.width, width - box.width - 8)),
      top: Math.max(
        8,
        Math.min(
          rect.bottom + box.height + 6 <= height - 8 ? rect.bottom + 6 : rect.top - box.height - 6,
          height - box.height - 8,
        ),
      ),
    });
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    const scroll = (event: Event) => {
      if (!help.contains(event.target as Node)) setOpen(false);
    };
    const resize = () => setOpen(false);
    doc.addEventListener("keydown", dismiss, true);
    const eventRoot = button.getRootNode();
    eventRoot.addEventListener("scroll", scroll, true);
    if (eventRoot !== doc) doc.addEventListener("scroll", scroll, true);
    doc.defaultView?.addEventListener("resize", resize);
    return () => {
      doc.removeEventListener("keydown", dismiss, true);
      eventRoot.removeEventListener("scroll", scroll, true);
      if (eventRoot !== doc) doc.removeEventListener("scroll", scroll, true);
      doc.defaultView?.removeEventListener("resize", resize);
    };
  }, [open]);
  return (
    <span className="wa-settings-help" onPointerEnter={show} onPointerLeave={leave}>
      <button
        ref={trigger}
        type="button"
        className="wa-settings-help-button"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        onFocus={show}
        onBlur={leave}
        onClick={show}
      >
        <Info size={14} aria-hidden="true" />
      </button>
      {open && trigger.current
        ? createPortal(
            <div
              ref={tooltip}
              id={id}
              role="tooltip"
              className="wa-settings-help-tooltip"
              style={position}
              onPointerEnter={cancelClose}
              onPointerLeave={leave}
              onFocus={cancelClose}
              onBlur={leave}
            >
              {children}
            </div>,
            getUiOverlayContainer(trigger.current),
          )
        : null}
    </span>
  );
}
