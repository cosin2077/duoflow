import type { ServiceSettings } from "@web-assist/contracts";
import { Search } from "lucide-react";
import { useState } from "react";
import { defaultSearchEndpoint, type WebSearchProviderId } from "../search/web-search";
import { SecretInput } from "./SecretInput";
import { useDebouncedCommit } from "./use-debounced-commit";

const PROVIDERS: Array<{ id: WebSearchProviderId; label: string; keyHint: string }> = [
  { id: "tavily", label: "Tavily", keyHint: "tvly-..." },
  { id: "brave", label: "Brave", keyHint: "BSA..." },
  { id: "anysearch", label: "AnySearch", keyHint: "多个 Key 用逗号分隔" },
  { id: "searxng", label: "SearXNG", keyHint: "可选，自建实例通常不需要" },
];

export function SearchSettingsView({
  settings,
  onSave,
  onTest,
  resetSignal,
}: {
  settings: ServiceSettings["search"];
  onSave(settings: ServiceSettings["search"]): void;
  onTest?(settings: ServiceSettings["search"]): Promise<void>;
  resetSignal?: number;
}) {
  const { draft, setDraft, flush } = useDebouncedCommit({
    value: settings,
    onCommit: onSave,
    resetSignal,
  });
  const [testing, setTesting] = useState(false);
  const [testStatus, setTestStatus] = useState<string>();
  const selected = PROVIDERS.find((item) => item.id === draft.provider) ?? PROVIDERS[0];

  return (
    <details className="wa-service-block wa-service-disclosure" open>
      <summary>
        <span>
          <strong>联网搜索</strong>
          <small>
            {selected?.label ?? "搜索"}
            {draft.apiKey || (draft.provider === "searxng" && draft.endpoint)
              ? " · 已配置"
              : " · 未配置"}
          </small>
        </span>
        <span className={draft.apiKey ? "wa-dot is-ready" : "wa-dot"} />
      </summary>
      <div className="wa-service-body">
        <fieldset className="wa-settings-shell-density" aria-label="搜索源">
          <legend>搜索源</legend>
          {PROVIDERS.map((item) => (
            <label key={item.id}>
              <input
                type="radio"
                name="wa-search-provider"
                value={item.id}
                checked={draft.provider === item.id}
                onChange={() => {
                  const next = { ...draft, provider: item.id, endpoint: draft.endpoint };
                  setDraft(next);
                  onSave(next);
                }}
              />
              {item.label}
            </label>
          ))}
        </fieldset>
        {draft.provider === "searxng" ? (
          <label className="wa-field" htmlFor="wa-search-endpoint">
            <span>实例地址</span>
            <input
              id="wa-search-endpoint"
              aria-label="SearXNG 地址"
              value={draft.endpoint}
              placeholder="https://searx.example"
              onChange={(event) => setDraft({ ...draft, endpoint: event.currentTarget.value })}
              onBlur={() => flush()}
            />
          </label>
        ) : (
          <small>默认接口 {defaultSearchEndpoint(draft.provider)}</small>
        )}
        <label className="wa-field" htmlFor="wa-search-api-key">
          <span>API Key{draft.provider === "searxng" ? "（可选）" : ""}</span>
          <SecretInput
            id="wa-search-api-key"
            label="搜索 API Key"
            autoComplete="new-password"
            configured={Boolean(draft.apiKey)}
            value={draft.apiKey}
            placeholder={selected?.keyHint ?? ""}
            onChange={(event) => setDraft({ ...draft, apiKey: event.currentTarget.value })}
            onBlur={() => flush()}
          />
        </label>
        {onTest ? (
          <div className="wa-provider-actions">
            <button
              type="button"
              className="wa-outline-command"
              disabled={testing}
              onClick={() => {
                setTesting(true);
                setTestStatus(undefined);
                void onTest(draft)
                  .then(() => setTestStatus("搜索可用"))
                  .catch(() => setTestStatus("搜索测试失败，请检查地址和密钥"))
                  .finally(() => setTesting(false));
              }}
            >
              {testing ? "测试中…" : "测试搜索"}
            </button>
            {testStatus ? <output>{testStatus}</output> : null}
          </div>
        ) : null}
        <p className="wa-service-help">
          <Search aria-hidden="true" size={15} />
          <span>密钥只保存在扩展受信任存储中。AnySearch 可填多个 Key，限流时按序切换。</span>
        </p>
      </div>
    </details>
  );
}
