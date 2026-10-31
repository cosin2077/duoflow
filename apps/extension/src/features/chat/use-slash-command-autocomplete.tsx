import type { KeyboardEvent } from "react";
import { useEffect, useState } from "react";

import { COMPOSER_SLASH_COMMANDS, type ComposerSlashCommand } from "./slash-commands";

export function useSlashCommandAutocomplete(
  value: string,
  onComplete: (command: ComposerSlashCommand) => void,
  options: { running?: boolean } = {},
) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [previewIndex, setPreviewIndex] = useState<number>();
  const [dismissedValue, setDismissedValue] = useState<string>();
  const query = /^\/([a-z0-9-]*)$/iu.exec(value.trim())?.[1]?.toLowerCase();
  const exactCommand = query
    ? COMPOSER_SLASH_COMMANDS.find(
        (command) =>
          command.name.slice(1).toLowerCase() === query ||
          command.aliases?.some((alias) => alias.slice(1).toLowerCase() === query),
      )
    : undefined;
  const suggestions =
    query !== undefined && !exactCommand && dismissedValue !== value
      ? COMPOSER_SLASH_COMMANDS.filter(
          (command) =>
            (command.action !== "stop" || options.running) &&
            [command.name, ...(command.aliases ?? [])].some((name) =>
              name.slice(1).toLowerCase().startsWith(query),
            ),
        )
      : [];
  const menuOpen = query !== undefined && !exactCommand && dismissedValue !== value;

  useEffect(() => {
    setSelectedIndex(0);
    setPreviewIndex(undefined);
    if (dismissedValue !== value) setDismissedValue(undefined);
  }, [dismissedValue, value]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (
      suggestions.length === 0 &&
      event.key === "Tab" &&
      !event.shiftKey &&
      exactCommand?.acceptsArgs &&
      !/\s$/u.test(value)
    ) {
      event.preventDefault();
      onComplete(exactCommand);
      return;
    }
    if (suggestions.length === 0) {
      if (menuOpen && event.key === "Escape") {
        event.preventDefault();
        setDismissedValue(value);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setDismissedValue(value);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setPreviewIndex(undefined);
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setSelectedIndex((index) => (index + direction + suggestions.length) % suggestions.length);
      return;
    }
    if (
      event.key === "Tab" ||
      (event.key === "ArrowRight" && event.currentTarget.selectionEnd === value.length) ||
      (event.key === "Enter" && !event.shiftKey)
    ) {
      event.preventDefault();
      const command = suggestions[selectedIndex] ?? suggestions[0];
      if (command) onComplete(command);
    }
  };

  const menu = menuOpen ? (
    <div className="wa-command-suggestions" role="listbox" aria-label="斜杠命令建议">
      {suggestions.length ? (
        suggestions.map((command, index) => (
          <button
            key={command.name}
            type="button"
            role="option"
            aria-selected={index === selectedIndex}
            onMouseEnter={() => setPreviewIndex(index)}
            onMouseLeave={() => setPreviewIndex(undefined)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onComplete(command)}
          >
            <span>
              {command.name}
              {command.usage ? ` ${command.usage}` : ""}
            </span>
            <small>{command.description}</small>
          </button>
        ))
      ) : (
        <div className="wa-command-empty">没有匹配的命令 · ↵ 作为普通消息发送</div>
      )}
      {suggestions.length > 0 ? (
        <div className="wa-command-footer">↑↓ 选择 · ↵ 确认 · Esc 关闭</div>
      ) : null}
    </div>
  ) : null;

  const ghostCommand = suggestions[previewIndex ?? selectedIndex] ?? suggestions[0];
  const ghost =
    ghostCommand && query !== undefined ? (
      <div className="wa-composer-ghost" aria-hidden="true">
        <span>{value}</span>
        <span>{ghostCommand.name.slice(query.length)}</span>
      </div>
    ) : null;

  return { menu, ghost, onKeyDown };
}
