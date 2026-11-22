import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import {
  COMPOSER_SLASH_COMMANDS,
  type ComposerSlashCommand,
  localizeSlashCommand,
} from "./slash-commands";

export function useSlashCommandAutocomplete(
  value: string,
  onComplete: (command: ComposerSlashCommand, name: string, execute: boolean) => void,
  options: {
    running?: boolean;
    disabled?: boolean;
    inputRef?: RefObject<HTMLTextAreaElement | null>;
  } = {},
) {
  const { t } = useI18n();
  const listId = `wa-slash-list-${useId()}`;
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissedValue, setDismissedValue] = useState<string>();
  const [composing, setComposing] = useState(false);
  const [selection, setSelection] = useState({ value, start: value.length, end: value.length });
  const ghostRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const isSlashCandidate = value.startsWith("/");
  // React's select plugin cannot reliably see the focused textarea inside a shadow root.
  // Native selection events also cover mouse selections and programmatic caret restoration.
  // Only track caret position while the input actually starts with "/" to avoid extra renders
  // on every keystroke/click during normal typing.
  useEffect(() => {
    if (!isSlashCandidate) return;
    const input = options.inputRef?.current;
    if (!input) return;
    const sync = () => {
      if (!input.value.startsWith("/")) return;
      setSelection((previous) => {
        const next = { value: input.value, start: input.selectionStart, end: input.selectionEnd };
        return previous.value === next.value &&
          previous.start === next.start &&
          previous.end === next.end
          ? previous
          : next;
      });
    };
    for (const event of ["select", "selectionchange", "keyup", "pointerup"])
      input.addEventListener(event, sync);
    return () => {
      for (const event of ["select", "selectionchange", "keyup", "pointerup"])
        input.removeEventListener(event, sync);
    };
  }, [options.inputRef, isSlashCandidate]);
  const start = selection.value === value ? selection.start : value.length;
  const end = selection.value === value ? selection.end : value.length;
  const beforeCursor = isSlashCandidate ? value.slice(0, start) : "";
  const query = isSlashCandidate
    ? /^\/([a-z0-9-]*)$/iu.exec(beforeCursor)?.[1]?.toLowerCase()
    : undefined;
  const visibleCommands = useMemo(
    () => COMPOSER_SLASH_COMMANDS.filter((command) => !command.runningOnly || options.running),
    [options.running],
  );
  const argumentMatch = isSlashCandidate ? /^\/([a-z0-9-]+)\s/iu.exec(value) : null;
  const argumentCommand = argumentMatch
    ? visibleCommands.find(
        (command) =>
          command.acceptsArgs &&
          [command.name, ...(command.aliases ?? [])].some(
            (name) => name.slice(1) === argumentMatch[1]?.toLowerCase(),
          ),
      )
    : undefined;
  const menuOpen =
    !options.disabled &&
    !composing &&
    dismissedValue !== value &&
    (query !== undefined || argumentCommand !== undefined);
  const suggestions = useMemo(
    () =>
      query !== undefined
        ? visibleCommands.flatMap((command) => {
            const name = [command.name, ...(command.aliases ?? [])].find((name) =>
              name.slice(1).toLowerCase().startsWith(query),
            );
            return name ? [{ command, name }] : [];
          })
        : [],
    [query, visibleCommands],
  );
  const selectedIndex = Math.min(activeIndex, Math.max(0, suggestions.length - 1));
  const selected = suggestions[selectedIndex];
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new query starts at the first row.
  useEffect(() => setActiveIndex(0), [query, options.running]);
  useEffect(() => {
    const list = listRef.current;
    const row = list?.children[selectedIndex];
    if (!(row instanceof HTMLElement) || !list) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }, [selectedIndex]);

  const ghostVisible =
    menuOpen && selected && query !== undefined && start === value.length && end === start;
  // Copy actual textarea metrics, including the larger in-page HUD typography.
  useLayoutEffect(() => {
    if (!ghostVisible) return;
    const input = options.inputRef?.current;
    const ghost = ghostRef.current;
    if (!input || !ghost) return;
    const sync = () => {
      const computed = getComputedStyle(input);
      for (const property of [
        "font",
        "font-family",
        "font-size",
        "font-weight",
        "font-style",
        "font-variant",
        "font-stretch",
        "letter-spacing",
        "padding",
        "line-height",
        "text-indent",
        "word-spacing",
        "border-width",
        "box-sizing",
        "text-transform",
        "tab-size",
      ])
        ghost.style.setProperty(property, computed.getPropertyValue(property));
      ghost.scrollTop = input.scrollTop;
      ghost.scrollLeft = input.scrollLeft;
    };
    sync();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(sync);
    observer?.observe(input);
    input.addEventListener("scroll", sync);
    return () => {
      observer?.disconnect();
      input.removeEventListener("scroll", sync);
    };
  }, [options.inputRef, ghostVisible]);

  const complete = (execute: boolean) => {
    if (!selected) return;
    setDismissedValue(value);
    onComplete(selected.command, selected.name, execute);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing) return;
    if (!menuOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDismissedValue(value);
      return;
    }
    if (!selected) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((selectedIndex + direction + suggestions.length) % suggestions.length);
    } else if (
      (event.key === "Tab" && !event.shiftKey) ||
      (event.key === "ArrowRight" &&
        event.currentTarget.selectionStart === value.length &&
        event.currentTarget.selectionEnd === value.length) ||
      (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey)
    ) {
      event.preventDefault();
      complete(event.key === "Enter");
    }
  };
  const menu = menuOpen ? (
    <div className="wa-slash">
      {argumentCommand && query === undefined ? (
        (() => {
          const localized = localizeSlashCommand(argumentCommand, t);
          return (
            <div id={`${listId}-arguments`} className="wa-slash-argument" role="note">
              <div>
                {argumentCommand.name} {localized.usage ?? ""}
              </div>
              <p>{localized.description}</p>
            </div>
          );
        })()
      ) : (
        <>
          <div
            ref={listRef}
            id={listId}
            className={`wa-slash-list${suggestions.length > 8 ? " is-scrollable" : ""}`}
            role="listbox"
            aria-label={t("slash.ariaList")}
          >
            {suggestions.map(({ command, name }, index) => (
              <button
                key={command.name}
                id={`${listId}-${index}`}
                type="button"
                className="wa-slash-opt"
                role="option"
                tabIndex={-1}
                aria-selected={index === selectedIndex}
                onMouseEnter={() =>
                  setActiveIndex((current) => (current === index ? current : index))
                }
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onComplete(command, name, false)}
              >
                <span className="wa-slash-name">
                  <span>
                    <mark>
                      {command.name.slice(0, name === command.name ? 1 + (query?.length ?? 0) : 1)}
                    </mark>
                    {command.name.slice(name === command.name ? 1 + (query?.length ?? 0) : 1)}
                  </span>
                  {name !== command.name ? (
                    <span className="wa-slash-alias">{t("slash.alias", { name })}</span>
                  ) : null}
                </span>
                <span className="wa-slash-description">
                  {localizeSlashCommand(command, t).description}
                </span>
              </button>
            ))}
          </div>
          {suggestions.length ? (
            <div className="wa-slash-footer">
              <kbd>↑</kbd>
              <kbd>↓</kbd>
              {t("slash.footerSelect")}
              <span className="wa-slash-separator" aria-hidden="true" />
              <kbd>↵</kbd>
              {t("slash.footerConfirm")}
              <span className="wa-slash-separator" aria-hidden="true" />
              <kbd>esc</kbd>
              {t("slash.footerClose")}
              <span className="wa-slash-count" aria-live="polite">
                {t("slash.count", { count: suggestions.length })}
              </span>
            </div>
          ) : (
            <div className="wa-slash-empty">
              <span>{t("slash.noMatch")}</span>
              <span>{t("slash.sendAsMessage")}</span>
            </div>
          )}
        </>
      )}
    </div>
  ) : null;
  const ghost = ghostVisible ? (
    <div ref={ghostRef} className="wa-composer-ghost" aria-hidden="true">
      <span className="spacer">{value}</span>
      <span className="rest">{selected.name.slice(1 + query.length)}</span>
    </div>
  ) : null;
  return {
    menu,
    ghost,
    onKeyDown,
    composing,
    inputProps: {
      role: "combobox" as const,
      "aria-autocomplete": "list" as const,
      "aria-expanded": Boolean(menuOpen),
      "aria-controls": menuOpen
        ? query !== undefined
          ? listId
          : `${listId}-arguments`
        : undefined,
      "aria-activedescendant": menuOpen && selected ? `${listId}-${selectedIndex}` : undefined,
      onSelect: (event: { currentTarget: HTMLTextAreaElement }) => {
        const nextValue = event.currentTarget.value;
        if (!nextValue.startsWith("/")) return;
        const nextStart = event.currentTarget.selectionStart;
        const nextEnd = event.currentTarget.selectionEnd;
        setSelection((previous) =>
          previous.value === nextValue && previous.start === nextStart && previous.end === nextEnd
            ? previous
            : { value: nextValue, start: nextStart, end: nextEnd },
        );
      },
      onCompositionStart: () => setComposing(true),
      onCompositionEnd: () => setComposing(false),
    },
  };
}
