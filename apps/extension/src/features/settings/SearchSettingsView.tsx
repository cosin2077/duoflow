import type { ServiceSettings } from "@web-assist/contracts";
import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SecretInput } from "./SecretInput";
import { useDebouncedCommit } from "./use-debounced-commit";

export function SearchSettingsView({
  settings,
  onSave,
  resetSignal,
}: {
  settings: ServiceSettings["search"];
  onSave(settings: ServiceSettings["search"]): void;
  resetSignal?: number;
}) {
  const { draft, setDraft, flush } = useDebouncedCommit({
    value: settings,
    onCommit: onSave,
    resetSignal,
  });
  const [secretDraft, setSecretDraft] = useState("");
  const secretResetSignalRef = useRef(resetSignal);
  useEffect(() => {
    if (secretResetSignalRef.current === resetSignal) return;
    secretResetSignalRef.current = resetSignal;
    setSecretDraft("");
  }, [resetSignal]);
  const clearSecret = () => {
    if (!window.confirm("确认清除 AnySearch API Key？搜索功能将停止工作。")) return;
    setSecretDraft("");
    setDraft({ apiKey: "" });
    flush();
  };

  return (
    <details className="wa-service-block wa-service-disclosure" open>
      <summary>
        <span>
          <strong>AnySearch 联网搜索</strong>
          <small>{draft.apiKey ? "已配置" : "未配置"}</small>
        </span>
        <span className={draft.apiKey ? "wa-dot is-ready" : "wa-dot"} />
      </summary>
      <div className="wa-service-body">
        <label className="wa-field" htmlFor="wa-anysearch-api-key">
          <span>AnySearch API Key</span>
          <SecretInput
            id="wa-anysearch-api-key"
            label="AnySearch API Key"
            autoComplete="new-password"
            configured={Boolean(draft.apiKey)}
            onClear={clearSecret}
            value={secretDraft}
            placeholder={draft.apiKey ? "已配置，留空保持原值" : "as_sk_...，多个 Key 用逗号分隔"}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setSecretDraft(next);
              if (next) setDraft({ apiKey: next });
            }}
            onBlur={() => {
              if (secretDraft) {
                flush();
                setSecretDraft("");
              }
            }}
          />
        </label>
        <p className="wa-service-help">
          <Search aria-hidden="true" size={15} />
          <span>
            可用逗号分隔多个 Key；鉴权失败、配额不足或限流时按序切换。密钥只保存在扩展受信任存储中。
          </span>
        </p>
      </div>
    </details>
  );
}
