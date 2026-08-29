import type { ServiceSettings } from "@web-assist/contracts";
import { useDebouncedCommit } from "./use-debounced-commit";

export function CompanionHostField({
  settings,
  onSave,
  resetSignal,
}: {
  settings: ServiceSettings["companion"];
  onSave(settings: ServiceSettings["companion"]): void;
  resetSignal?: number;
}) {
  const { draft, setDraft, flush } = useDebouncedCommit({
    value: settings,
    onCommit: onSave,
    resetSignal,
  });
  return (
    <label className="wa-field">
      <span>Native Messaging Host</span>
      <input
        aria-label="Native Messaging Host"
        value={draft.hostName}
        onChange={(event) => setDraft({ hostName: event.currentTarget.value })}
        onBlur={flush}
      />
    </label>
  );
}
