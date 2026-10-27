import type { ServiceSettings } from "@web-assist/contracts";
import { useDebouncedCommit } from "./use-debounced-commit";

const HOST_PATTERN = /^[a-z0-9._-]+$/i;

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
    isValid: (candidate) => HOST_PATTERN.test(candidate.hostName.trim()),
    resetSignal,
  });
  const valid = HOST_PATTERN.test(draft.hostName.trim());
  return (
    <label className={`wa-field${valid ? "" : " is-invalid"}`}>
      <span>Native Messaging Host</span>
      <input
        aria-label="Native Messaging Host"
        aria-invalid={!valid}
        aria-describedby={valid ? undefined : "wa-companion-host-error"}
        value={draft.hostName}
        onChange={(event) => setDraft({ hostName: event.currentTarget.value })}
        onBlur={flush}
      />
      {!valid ? (
        <small id="wa-companion-host-error" role="alert">
          Host 不能为空，只能包含字母、数字、点、下划线或连字符。
        </small>
      ) : null}
    </label>
  );
}
