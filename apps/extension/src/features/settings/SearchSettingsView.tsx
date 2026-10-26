import type { ServiceSettings } from "@web-assist/contracts";
import { Search } from "lucide-react";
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
            value={draft.apiKey}
            placeholder="as_sk_...，多个 Key 用逗号分隔"
            onChange={(event) => {
              const next = event.currentTarget.value;
              setDraft({ apiKey: next });
            }}
            onBlur={() => flush()}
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
