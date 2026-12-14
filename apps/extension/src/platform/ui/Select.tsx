import { Check, ChevronDown } from "lucide-react";
import {
  Children,
  type ComponentPropsWithoutRef,
  isValidElement,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n/I18nContext";
import { useUiRoot } from "./ui-root";

export interface SelectOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
}
type Props = Omit<ComponentPropsWithoutRef<"button">, "onChange" | "value" | "children"> & {
  value: string;
  onChange(value: string): void;
  options?: SelectOption[];
  children?: ReactNode;
};

// Option children are declarations only; no native select/option is mounted.
export function Select({
  value,
  onChange,
  options: supplied,
  children,
  className,
  disabled,
  ...props
}: Props) {
  const options =
    supplied ??
    Children.toArray(children).flatMap((child) => {
      if (!isValidElement<{ value: string; children: ReactNode; disabled?: boolean }>(child))
        return [];
      return [
        {
          value: String(child.props.value),
          label: child.props.children,
          disabled: child.props.disabled,
        },
      ];
    });
  const { t } = useI18n();
  const uiRoot = useUiRoot();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState({ top: 0, left: 0, width: 0, maxHeight: 240 });
  const search = useRef({ text: "", at: 0 });
  const selected = options.findIndex((option) => option.value === value);
  const shown = open && !disabled && options.length > 0;
  const openAt = (index = selected, direction = 1) => {
    let found = Math.max(0, index);
    while (found >= 0 && found < options.length && options[found]?.disabled) found += direction;
    setActive(
      found < 0 || found >= options.length
        ? Math.max(
            0,
            options.findIndex((option) => !option.disabled),
          )
        : found,
    );
    setOpen(true);
  };
  const commit = (index: number, restoreFocus = false) => {
    const option = options[index];
    if (!option || option.disabled) return;
    onChange(option.value);
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  };
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useLayoutEffect(() => {
    if (!shown || !trigger.current) return;
    const node = trigger.current;
    const doc = node.ownerDocument;
    const win = doc.defaultView;
    if (!win) return;
    const reposition = () => {
      const rect = node.getBoundingClientRect();
      const below = win.innerHeight - rect.bottom - 8;
      const above = rect.top - 8;
      const upward = below < 160 && above > below;
      const maxHeight = Math.max(40, Math.min(280, upward ? above : below));
      const height = Math.min(popup.current?.scrollHeight ?? 280, maxHeight);
      const width = Math.min(Math.max(rect.width, 160), win.innerWidth - 16);
      setPosition({
        top: upward ? Math.max(8, rect.top - height - 4) : rect.bottom + 4,
        left: Math.max(8, Math.min(rect.left, win.innerWidth - width - 8)),
        width,
        maxHeight,
      });
    };
    const dismiss = (event: Event) => {
      const path = event.composedPath();
      if (!path.includes(node) && !path.includes(popup.current as EventTarget)) setOpen(false);
    };
    reposition();
    doc.addEventListener("pointerdown", dismiss, true);
    doc.addEventListener("focusin", dismiss, true);
    win.addEventListener("resize", reposition);
    doc.addEventListener("scroll", reposition, true);
    return () => {
      doc.removeEventListener("pointerdown", dismiss, true);
      doc.removeEventListener("focusin", dismiss, true);
      win.removeEventListener("resize", reposition);
      doc.removeEventListener("scroll", reposition, true);
    };
  }, [shown]);
  useEffect(() => {
    if (shown)
      popup.current
        ?.querySelector(`[data-index="${active}"]`)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [active, shown]);
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    if (event.key === "Escape") {
      if (shown) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
      return;
    }
    if (["ArrowDown", "ArrowUp", "Home", "End", "Enter", " "].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      if (!shown) {
        openAt(
          event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : selected,
          event.key === "End" || event.key === "ArrowUp" ? -1 : 1,
        );
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        commit(active, true);
        return;
      }
      const direction = event.key === "ArrowUp" || event.key === "End" ? -1 : 1;
      let next =
        event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : active + direction;
      while (next >= 0 && next < options.length && options[next]?.disabled) next += direction;
      if (next >= 0 && next < options.length) setActive(next);
    } else if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      const now = Date.now();
      search.current = {
        text:
          (now - search.current.at < 700 ? search.current.text : "") +
          event.key.toLocaleLowerCase(),
        at: now,
      };
      const next = options.findIndex(
        (option) =>
          !option.disabled &&
          Children.toArray(option.label)
            .join("")
            .toLocaleLowerCase()
            .startsWith(search.current.text),
      );
      if (next >= 0) {
        setActive(next);
        setOpen(true);
      }
    }
  };
  const portalRoot = trigger.current ? uiRoot.getOverlayContainer(trigger.current) : undefined;
  return (
    <>
      <button
        {...props}
        ref={trigger}
        type="button"
        role="combobox"
        value={value}
        className={`wa-select-trigger wa-custom-select ${className ?? ""}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={shown}
        aria-controls={shown ? id : undefined}
        aria-disabled={disabled || undefined}
        aria-activedescendant={shown ? `${id}-${active}` : undefined}
        onKeyDown={keyDown}
        onClick={() => (shown ? setOpen(false) : openAt())}
      >
        <span>{options[selected]?.label ?? value ?? t("common.selectPlaceholder")}</span>
        <ChevronDown aria-hidden="true" size={16} />
      </button>
      {shown && portalRoot
        ? createPortal(
            <div className="wa-select-portal" data-wa-overlay-child="select">
              <div
                ref={popup}
                id={id}
                role="listbox"
                aria-label={props["aria-label"]}
                aria-labelledby={props["aria-labelledby"]}
                className="wa-select-popup"
                style={{ position: "fixed", ...position }}
              >
                {options.map((option, index) => (
                  <button
                    type="button"
                    tabIndex={-1}
                    role="option"
                    id={`${id}-${index}`}
                    key={option.value}
                    aria-selected={option.value === value}
                    aria-disabled={option.disabled || undefined}
                    disabled={option.disabled}
                    data-value={option.value}
                    data-index={index}
                    data-active={active === index || undefined}
                    className="wa-select-item"
                    onPointerMove={() => !option.disabled && setActive(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => commit(index)}
                  >
                    <span>{option.label}</span>
                    {option.value === value ? <Check aria-hidden="true" size={16} /> : null}
                  </button>
                ))}
              </div>
            </div>,
            portalRoot,
          )
        : null}
    </>
  );
}
