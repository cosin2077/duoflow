import { useEffect, useState } from "react";
import { type ProviderId, type SearchSettings, switchSearchProvider } from "../search/config";
import { configured, probeSearch, readHealth, type SearchHealth } from "../search/router";
import { WEB_SEARCH_PROVIDERS } from "../search/web-search";

const names = {
  anysearch: "AnySearch",
  deepseek: "DeepSeek",
  brave: "Brave",
  tavily: "Tavily",
  searxng: "SearXNG",
};
const failures = {
  disabled: "账号停用",
  credentials: "鉴权失败",
  limited: "请求限流",
  timeout: "请求超时",
  network: "网络错误",
  unavailable: "服务错误",
  configuration: "配置不完整",
  unsupported: "不支持",
};
export function SearchRouting({
  search,
  save,
  onSelectPrimary,
  zh,
}: {
  search: SearchSettings;
  save: (s: SearchSettings) => void;
  onSelectPrimary?: (id: ProviderId) => void;
  zh: boolean;
}) {
  const [health, setHealth] = useState<Partial<Record<ProviderId, SearchHealth>>>({});
  const [testing, setTesting] = useState<ProviderId>();
  const [dragging, setDragging] = useState<ProviderId>();
  const primary = search.provider;
  const order = [...new Set(search.fallbackProviders ?? [])].filter((id) => id !== primary);
  const remaining = WEB_SEARCH_PROVIDERS.filter((id) => id !== primary && !order.includes(id));
  function reorder(id: ProviderId, index: number) {
    const next = order.filter((item) => item !== id);
    if (index >= 0) next.splice(index, 0, id);
    save({ ...search, fallbackProviders: next });
  }
  function makePrimary(id: ProviderId) {
    if (id === primary) return;
    if (onSelectPrimary) {
      onSelectPrimary(id);
      return;
    }
    const switched = switchSearchProvider(search, id);
    const fallbackProviders = (switched.fallbackProviders ?? []).filter((item) => item !== id);
    save({ ...switched, fallbackProviders });
  }
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const entries = await Promise.all(
        WEB_SEARCH_PROVIDERS.map(async (id) => [id, await readHealth(search, id)] as const),
      );
      if (active) setHealth(Object.fromEntries(entries));
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    const change = (changes: Record<string, unknown>, area: string) => {
      if (
        area === "session" &&
        Object.keys(changes).some((key) => key.startsWith("duoflow.search."))
      )
        void refresh();
    };
    const listener = typeof chrome !== "undefined" ? chrome.storage?.onChanged : undefined;
    listener?.addListener(change);
    return () => {
      active = false;
      window.clearInterval(timer);
      listener?.removeListener(change);
    };
  }, [search]);
  return (
    <div className="wa-search-routing">
      <div className="wa-search-routing-head">
        <label className="wa-search-fallback">
          <input
            type="checkbox"
            checked={search.fallbackEnabled ?? false}
            onChange={(e) => save({ ...search, fallbackEnabled: e.target.checked })}
          />
          {zh ? "主搜索失败时使用备用服务" : "Use backups when the primary fails"}
        </label>
        <small>
          {zh
            ? "任意服务均可设为主服务；开启后，失败请求将按顺序发送给勾选的备用服务（可拖动或用箭头排序）。"
            : "Any provider can be set as primary. When enabled, failed requests fall back to checked backups in order (drag or use arrows)."}
        </small>
      </div>
      {search.fallbackEnabled ? (
        <div className="wa-search-route-list">
          {[primary, ...order, ...remaining].map((id) => {
            const status = health[id];
            const index = order.indexOf(id);
            const ready = configured(search, id);
            const reason = status?.failure;
            const summary = reason
              ? zh
                ? failures[reason]
                : reason
              : status
                ? zh
                  ? "可用"
                  : "Healthy"
                : ready
                  ? zh
                    ? "已配置"
                    : "Configured"
                  : zh
                    ? "未配置"
                    : "Not configured";
            const lastSuccessTime = status?.lastSuccess
              ? new Date(status.lastSuccess).toLocaleTimeString()
              : undefined;
            const test = async () => {
              setTesting(id);
              try {
                const result = await probeSearch(search, id, AbortSignal.timeout(12000));
                setHealth((prev) => ({ ...prev, [id]: result }));
              } finally {
                setTesting(undefined);
              }
            };
            return (
              <fieldset
                aria-label={names[id]}
                key={id}
                className="wa-search-route"
                data-primary={id === primary ? "true" : undefined}
                draggable={index >= 0}
                onDragStart={() => setDragging(id)}
                onDragEnd={() => setDragging(undefined)}
                onDragOver={(e) => {
                  if (index >= 0) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragging && index >= 0) reorder(dragging, index);
                  setDragging(undefined);
                }}
              >
                <div className="wa-search-route-info">
                  {id === primary ? (
                    <span className="wa-search-route-name">
                      <span className="wa-search-primary-badge">{zh ? "主" : "Primary"}</span>
                      <strong>{names[id]}</strong>
                    </span>
                  ) : (
                    <label className="wa-search-route-name">
                      <input
                        type="checkbox"
                        aria-label={(zh ? "备用 " : "Backup ") + names[id]}
                        checked={index >= 0}
                        disabled={!ready && index < 0}
                        onChange={(e) => reorder(id, e.target.checked ? order.length : -1)}
                      />
                      <span>
                        {names[id]}
                        {index >= 0 ? ` · ${index + 1}` : ""}
                      </span>
                    </label>
                  )}
                  <small
                    data-failed={!!reason}
                    title={
                      lastSuccessTime
                        ? `${zh ? "上次成功" : "Last success"} ${lastSuccessTime}`
                        : undefined
                    }
                  >
                    {summary}
                    {reason && status?.until && status.until > Date.now()
                      ? status.until === Number.MAX_SAFE_INTEGER
                        ? zh
                          ? " · 已暂停，请复测"
                          : " · Paused, retest"
                        : zh
                          ? " · 冷却中"
                          : " · Cooling down"
                      : ""}
                    {status ? ` · ${status.latencyMs} ms` : ""}
                    {lastSuccessTime ? ` · ${lastSuccessTime}` : ""}
                  </small>
                </div>
                {id !== primary ? (
                  <div className="wa-search-route-actions">
                    <button
                      type="button"
                      className="wa-outline-command"
                      aria-label={zh ? `设为主服务 ${names[id]}` : `Set ${names[id]} as primary`}
                      onClick={() => makePrimary(id)}
                    >
                      {zh ? "设为主" : "Set primary"}
                    </button>
                    {index >= 0 ? (
                      <>
                        <button
                          type="button"
                          className="wa-outline-command wa-search-route-icon-btn"
                          aria-label={(zh ? "上移 " : "Move up ") + names[id]}
                          disabled={!index}
                          onClick={() => reorder(id, index - 1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="wa-outline-command wa-search-route-icon-btn"
                          aria-label={(zh ? "下移 " : "Move down ") + names[id]}
                          disabled={index === order.length - 1}
                          onClick={() => reorder(id, index + 1)}
                        >
                          ↓
                        </button>
                      </>
                    ) : null}
                    <button
                      type="button"
                      className="wa-outline-command"
                      disabled={!ready || !!testing}
                      aria-label={(zh ? "测试 " : "Test ") + names[id]}
                      onClick={() => void test()}
                    >
                      {testing === id ? "…" : zh ? "测试" : "Test"}
                    </button>
                  </div>
                ) : null}
              </fieldset>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
