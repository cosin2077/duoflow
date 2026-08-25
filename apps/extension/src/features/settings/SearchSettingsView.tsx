import type { ServiceSettings } from "@web-assist/contracts";
import { Search } from "lucide-react";
import { useEffect, useState } from "react";

export function SearchSettingsView({
  settings,
  onSave,
}: {
  settings: ServiceSettings["search"];
  onSave(settings: ServiceSettings["search"]): void;
}) {
  const [value, setValue] = useState(settings.apiKey);

  useEffect(() => {
    setValue(settings.apiKey);
  }, [settings.apiKey]);

  return (
    <details className="wa-service-block wa-service-disclosure" open>
      <summary>
        <span>
          <strong>AnySearch 联网搜索</strong>
          <small>{settings.apiKey ? "已配置" : "未配置"}</small>
        </span>
        <span className={settings.apiKey ? "wa-dot is-ready" : "wa-dot"} />
      </summary>
      <div className="wa-service-body">
        <label className="wa-field">
          <span>AnySearch API Key</span>
          <input
            aria-label="AnySearch API Key"
            type="password"
            autoComplete="new-password"
            value={value}
            placeholder="as_sk_..."
            onChange={(event) => {
              const next = event.currentTarget.value;
              setValue(next);
              onSave({ apiKey: next });
            }}
          />
        </label>
        <p className="wa-service-help">
          <Search aria-hidden="true" size={15} />
          <span>密钥只保存在扩展受信任存储中，用于联网搜索、批量检索与网页正文提取。</span>
        </p>
      </div>
    </details>
  );
}
