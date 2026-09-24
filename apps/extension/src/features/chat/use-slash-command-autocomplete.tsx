import type { KeyboardEvent } from "react";
import { useEffect, useState } from "react";

import { COMPOSER_SLASH_COMMANDS, type ComposerSlashCommand } from "./slash-commands";

export function useSlashCommandAutocomplete(
  value: string,
  onComplete: (command: ComposerSlashCommand) => void,
) {
  const [selectedIndex, setSelectedIndex] = useState(0);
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
      ? COMPOSER_SLASH_COMMANDS.filter((command) =>
          [command.name, ...(command.aliases ?? [])].some((name) =>
            name.slice(1).toLowerCase().startsWith(query),
          ),
        )
      : [];

  useEffect(() => {
    setSelectedIndex(0);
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
    if (suggestions.length === 0) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setDismissedValue(value);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setSelectedIndex((index) => (index + direction + suggestions.length) % suggestions.length);
      return;
    }
    if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
      event.preventDefault();
      const command = suggestions[selectedIndex] ?? suggestions[0];
      if (command) onComplete(command);
    }
  };

  const menu = suggestions.length ? (
    <div className="wa-command-suggestions" role="listbox" aria-label="斜杠命令建议">
      {suggestions.map((command, index) => (
        <button
          key={command.name}
          type="button"
          role="option"
          aria-selected={index === selectedIndex}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onComplete(command)}
        >
          <span>
            {command.name}
            {command.usage ? ` ${command.usage}` : ""}
          </span>
          <small>{command.description}</small>
        </button>
      ))}
    </div>
  ) : null;

  return { menu, onKeyDown };
}
