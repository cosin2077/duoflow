import type {
  PageSourceOverlay,
  PageSourceReadResult,
  PageSourceResource,
  PageSourceSearchHit,
} from "@web-assist/contracts";
import { Code2, Download, RefreshCw, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import "../../styles/r11-data.css";
import { Select } from "../../platform/ui/Select";

import { chromePageSourceUiSource, type PageSourceUiSource } from "./ui-source";

function errorMessage(error: unknown): {
  message: string;
  protected: boolean;
  needsPermission: boolean;
} {
  const value = error as { code?: string; message?: string };
  return {
    message:
      value.code === "PERMISSION_DENIED" && /permission is disabled/iu.test(value.message ?? "")
        ? "页面源码权限未开启。开启后可采集、搜索和读取已授权网页的源码；CSS Overlay 可修改网页样式。"
        : value.message || "页面源码操作失败",
    protected: value.code === "PROTECTED_TARGET",
    needsPermission:
      value.code === "PERMISSION_DENIED" && /permission is disabled/iu.test(value.message ?? ""),
  };
}

function resourceName(resource: Pick<PageSourceResource, "url" | "kind">): string {
  try {
    return new URL(resource.url).pathname.split("/").filter(Boolean).at(-1) || resource.kind;
  } catch {
    return resource.kind;
  }
}

function unavailableLabel(reason: string | undefined): string {
  switch (reason) {
    case "child_target_not_captured":
      return "已发现子目标，本次未采集其内容";
    case "response_body_evicted":
      return "浏览器已回收或无法提供响应内容";
    case "resource_too_large":
      return "资源超过单项采集上限";
    case "capture_budget_exceeded":
      return "已达到本次采集总量上限";
    default:
      return "本次未能读取资源内容";
  }
}

export function PageSourceView({
  source = chromePageSourceUiSource,
  onOpenSettings,
}: {
  source?: PageSourceUiSource;
  onOpenSettings?: () => void;
}) {
  const [tab, setTab] = useState<{ id: number; url: string; title: string }>();
  const [resources, setResources] = useState<PageSourceResource[]>([]);
  const [hits, setHits] = useState<PageSourceSearchHit[]>([]);
  const [highlightLine, setHighlightLine] = useState<number>();
  const [selected, setSelected] = useState<PageSourceReadResult>();
  const [overlays, setOverlays] = useState<PageSourceOverlay[]>([]);
  const [query, setQuery] = useState("");
  const [overlayCode, setOverlayCode] = useState("");
  const [overlayKind, setOverlayKind] = useState<"css" | "javascript">("css");
  const [persistent, setPersistent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof errorMessage>>();

  useEffect(() => {
    let active = true;
    void source
      .activeTab()
      .then(async (current) => {
        const [stored, storedOverlays] = await Promise.all([
          source.list(current.id),
          source.listOverlays(current.id),
        ]);
        if (!active) return;
        setTab(current);
        setResources(stored);
        setOverlays(storedOverlays);
      })
      .catch((reason) => active && setError(errorMessage(reason)));
    return () => {
      active = false;
    };
  }, [source]);

  const grouped = useMemo(
    () =>
      resources.reduce<Record<string, PageSourceResource[]>>((output, resource) => {
        const group = output[resource.kind] ?? [];
        group.push(resource);
        output[resource.kind] = group;
        return output;
      }, {}),
    [resources],
  );
  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await operation();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  const read = (resourceId: string, startLine = 1) =>
    run(async () => {
      setHighlightLine(startLine > 1 ? startLine : undefined);
      setSelected(await source.read({ resourceId, startLine, lineCount: 200 }));
    });

  return (
    <main className="wa-source-workspace">
      <header className="wa-source-header">
        <span className="wa-source-mark">
          <Code2 aria-hidden="true" size={18} />
        </span>
        <span>
          <h1>页面源码</h1>
          <small title={tab?.url}>{tab?.title ?? "正在读取当前标签页"}</small>
        </span>
        <button
          type="button"
          aria-label="采集当前页源码"
          title="采集当前页源码"
          disabled={busy || !tab}
          onClick={() =>
            tab &&
            void run(async () => {
              const captured = await source.capture(tab.id);
              setResources(captured);
              setHits([]);
              setSelected(undefined);
            })
          }
        >
          <RefreshCw aria-hidden="true" size={16} />
        </button>
      </header>

      {error?.needsPermission ? (
        <div className="wa-source-empty">
          <strong>{error.message}</strong>
          <span>这是默认状态，不是错误。开启后即可采集、搜索和读取已授权网页的源码。</span>
          {onOpenSettings ? (
            <button type="button" onClick={onOpenSettings}>
              开启页面源码权限
            </button>
          ) : null}
        </div>
      ) : error ? (
        <div className="wa-source-error" role="alert">
          <strong>{error.message}</strong>
          {error.protected ? (
            <span>仍可打开、聚焦、刷新或关闭标签页，但不能注入或读取 HTML、JS、CSS。</span>
          ) : null}
        </div>
      ) : null}

      <form
        className="wa-source-search"
        onSubmit={(event) => {
          event.preventDefault();
          if (!tab || !query.trim()) return;
          void run(async () => setHits(await source.search({ tabId: tab.id, text: query.trim() })));
        }}
      >
        <input
          type="search"
          aria-label="搜索页面源码"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder="搜索 URL、文本或标识符"
        />
        <button
          type="submit"
          aria-label="搜索源码"
          title="搜索源码"
          disabled={busy || !query.trim()}
        >
          <Search aria-hidden="true" size={16} />
        </button>
      </form>

      <div className="wa-source-layout">
        <nav aria-label="源码资源">
          <h2 className="wa-r11-group">源码资源 · {resources.length}</h2>
          {hits.length > 0 ? (
            <section>
              <h2>搜索结果</h2>
              {hits.map((hit) => (
                <button
                  key={`${hit.resourceId}:${hit.line}`}
                  type="button"
                  aria-label={`打开命中 ${resourceName(hit)} 第 ${hit.line} 行`}
                  onClick={() => {
                    const original = hit.originalLocation
                      ? resources.find(
                          (resource) =>
                            resource.url === hit.originalLocation?.url &&
                            resource.availability === "available",
                        )
                      : undefined;
                    void read(
                      original?.id ?? hit.resourceId,
                      original ? hit.originalLocation?.line : hit.line,
                    );
                  }}
                >
                  <strong>{resourceName(hit)}</strong>
                  <small>
                    第 {hit.line} 行 · {hit.snippet}
                    {hit.originalLocation ? (
                      <>
                        {" "}
                        · 原始位置 {resourceName({ url: hit.originalLocation.url, kind: hit.kind })}
                        :{hit.originalLocation.line}:{hit.originalLocation.column}
                      </>
                    ) : null}
                  </small>
                </button>
              ))}
            </section>
          ) : null}
          {Object.entries(grouped).map(([kind, items]) => (
            <section key={kind}>
              <h2>{kind}</h2>
              {items.map((resource) => (
                <button
                  key={resource.id}
                  type="button"
                  onClick={() => resource.availability === "available" && void read(resource.id)}
                  disabled={resource.availability !== "available"}
                >
                  <strong>{resourceName(resource)}</strong>
                  <small>
                    {resource.source} ·{" "}
                    {resource.availability === "available"
                      ? `${resource.size} B`
                      : unavailableLabel(resource.unavailableReason)}
                  </small>
                </button>
              ))}
            </section>
          ))}
          {resources.length === 0 ? <p>尚未采集当前页面。</p> : null}
        </nav>

        <section className="wa-source-reader" aria-label="源码查看器">
          {selected ? (
            <>
              <header>
                <span>
                  {resourceName(selected.resource)} · {selected.startLine}-{selected.endLine}
                </span>
                {selected.resource.artifactId ? (
                  <button
                    type="button"
                    aria-label="下载源码 Artifact"
                    title="下载源码 Artifact"
                    onClick={() =>
                      void source.downloadArtifact(
                        selected.resource.artifactId ?? "",
                        resourceName(selected.resource),
                      )
                    }
                  >
                    <Download aria-hidden="true" size={15} />
                  </button>
                ) : null}
              </header>
              {selected.resource.sourceMapUrl ? (
                <p>
                  关联 Source Map：<code>{selected.resource.sourceMapUrl}</code>。存在
                  <code> sourcesContent </code> 时，原始文件也会作为独立资源加入列表。
                </p>
              ) : null}
              <pre className="wa-r11-code">
                {selected.text.split("\n").map((line, index) => (
                  <span
                    className={`wa-r11-code-line ${selected.startLine + index === highlightLine ? "is-highlight" : ""}`}
                    // biome-ignore lint/suspicious/noArrayIndexKey: absolute source line is the stable identity in this immutable read window.
                    key={selected.startLine + index}
                  >
                    <span aria-hidden="true" className="wa-r11-line-number">
                      {selected.startLine + index}
                    </span>
                    <code>{line || " "}</code>
                  </span>
                ))}
              </pre>
              {selected.hasMore ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void read(selected.resource.id, selected.endLine + 1)}
                >
                  读取下一段
                </button>
              ) : null}
            </>
          ) : (
            <p>选择资源查看按行读取的源码片段。</p>
          )}
        </section>
      </div>

      <section className="wa-source-overlays" aria-labelledby="source-overlays-title">
        <header>
          <h2 id="source-overlays-title">Overlay</h2>
        </header>
        <div className="wa-r11-js-permission">
          <span>
            <strong>JavaScript Overlay</strong>
            <small>需开启增强页面控制权限</small>
          </span>
          {onOpenSettings ? (
            <button type="button" onClick={onOpenSettings}>
              开启
            </button>
          ) : null}
        </div>
        <details className="wa-r11-overlay-create">
          <summary>添加源码覆盖</summary>
          <div className="wa-source-overlay-editor">
            <Select
              aria-label="Overlay 类型"
              value={overlayKind}
              onChange={(value) => setOverlayKind(value as "css" | "javascript")}
            >
              <option value="css">CSS</option>
              <option value="javascript">JavaScript</option>
            </Select>
            <label>
              <input
                type="checkbox"
                checked={persistent}
                onChange={(event) => setPersistent(event.currentTarget.checked)}
              />{" "}
              持久应用
            </label>
            <textarea
              aria-label="Overlay 代码"
              value={overlayCode}
              onChange={(event) => setOverlayCode(event.currentTarget.value)}
              placeholder={
                overlayKind === "css" ? "body { }" : "document.body.dataset.example = 'on'"
              }
            />
            <button
              type="button"
              disabled={!tab || !overlayCode.trim() || busy}
              onClick={() =>
                tab &&
                void run(async () => {
                  const overlay = await source.applyOverlay({
                    tabId: tab.id,
                    kind: overlayKind,
                    code: overlayCode,
                    persistent,
                  });
                  setOverlays((current) => [overlay, ...current]);
                  setOverlayCode("");
                })
              }
            >
              应用 Overlay
            </button>
          </div>
        </details>
        <p>停用或移除 JavaScript 不会还原已经产生的页面副作用。</p>
        <ol>
          {overlays.map((overlay) => (
            <li key={overlay.id}>
              <label>
                <input
                  type="checkbox"
                  checked={overlay.enabled}
                  onChange={(event) =>
                    void run(async () => {
                      const next = await source.setOverlayEnabled(
                        overlay.id,
                        event.currentTarget.checked,
                      );
                      setOverlays((current) =>
                        current.map((item) => (item.id === next.id ? next : item)),
                      );
                    })
                  }
                />{" "}
                {overlay.kind} · {overlay.persistent ? "持久" : "临时"}
              </label>
              <button
                type="button"
                aria-label={`移除 Overlay ${overlay.id}`}
                title="移除 Overlay"
                onClick={() =>
                  void run(async () => {
                    await source.removeOverlay(overlay.id);
                    setOverlays((current) => current.filter(({ id }) => id !== overlay.id));
                  })
                }
              >
                <Trash2 aria-hidden="true" size={15} />
              </button>
            </li>
          ))}
        </ol>
      </section>
    </main>
  );
}
