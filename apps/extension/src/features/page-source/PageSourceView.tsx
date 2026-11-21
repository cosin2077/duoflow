import type {
  PageSourceOverlay,
  PageSourceReadResult,
  PageSourceResource,
  PageSourceSearchHit,
} from "@web-assist/contracts";
import { Code2, Download, File, RefreshCw, Search, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import "../../styles/r11-data.css";
import { createPortal } from "react-dom";
import { Select } from "../../platform/ui/Select";

import { chromeSettingsSource, type SettingsSource } from "../settings/source";
import { chromePageSourceUiSource, type PageSourceUiSource } from "./ui-source";

function errorMessage(error: unknown): {
  message: string;
  protected: boolean;
  needsPermission: boolean;
} {
  const value = error as { code?: string; message?: string };
  const raw = value.message ?? "";
  const needsPermission =
    value.code === "PERMISSION_DENIED" && /permission is disabled/iu.test(raw);
  const message = needsPermission
    ? "页面源码权限未开启"
    : /The RPC handler failed/iu.test(raw)
      ? "读取页面源码失败，请确认当前标签页已加载完成或点击重试"
      : /no bound document/iu.test(raw)
        ? "当前标签页尚未绑定文档，请刷新页面后重试"
        : raw || "页面源码操作失败";
  return {
    message,
    protected: value.code === "PROTECTED_TARGET",
    needsPermission,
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
  settingsSource = chromeSettingsSource,
}: {
  source?: PageSourceUiSource;
  onOpenSettings?: () => void;
  settingsSource?: Pick<SettingsSource, "load" | "subscribe">;
}) {
  const workspace = useRef<HTMLElement>(null);
  const [actionsTarget, setActionsTarget] = useState<Element | null>(null);
  useEffect(() => {
    const root = workspace.current?.getRootNode();
    if (root instanceof Document || root instanceof ShadowRoot)
      setActionsTarget(root.querySelector("[data-r11-source-actions]"));
  }, []);
  const [enhancedEnabled, setEnhancedEnabled] = useState<boolean>();
  const [pageSourceEnabled, setPageSourceEnabled] = useState<boolean>();
  useEffect(() => {
    let active = true;
    const apply = (enhanced: boolean, pageSource: boolean) => {
      if (!active) return;
      setEnhancedEnabled(enhanced);
      setPageSourceEnabled(pageSource);
    };
    void settingsSource
      .load()
      .then((settings) =>
        apply(
          settings.permissions.enhancedControl.enabled,
          settings.permissions.pageSource.enabled,
        ),
      )
      .catch(() => undefined);
    const unsubscribe = settingsSource.subscribe?.((settings) =>
      apply(settings.permissions.enhancedControl.enabled, settings.permissions.pageSource.enabled),
    );
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [settingsSource]);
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
  const [reloadNonce, setReloadNonce] = useState(0);

  // pageSourceEnabled 只在开启/关闭页面源码权限时变化；虽然 effect 内部不读取它，但它变化时
  // 必须重新读取资源（权限刚开启的页面此前是空的），所以刻意保留在依赖数组里。
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the page-source permission toggles or user retries
  useEffect(() => {
    let active = true;
    void source
      .activeTab()
      .then(async (current) => {
        if (!active) return;
        setTab(current);
        const [stored, storedOverlays] = await Promise.all([
          source.list(current.id),
          source.listOverlays(current.id),
        ]);
        if (!active) return;
        setResources(stored);
        setOverlays(storedOverlays);
        setError(undefined);
      })
      .catch((reason) => active && setError(errorMessage(reason)));
    return () => {
      active = false;
    };
  }, [source, pageSourceEnabled, reloadNonce]);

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

  const captureAge = resources.length
    ? Math.max(
        0,
        Math.floor(
          (Date.now() - Math.max(...resources.map((resource) => resource.capturedAt))) / 60000,
        ),
      )
    : undefined;
  let capturedHost = "";
  try {
    capturedHost = tab?.url ? new URL(tab.url).hostname : "";
  } catch {
    /* The page title remains available for unsupported URLs. */
  }
  const actions = (
    <div className="wa-r11-source-actions">
      {" "}
      <button
        type="button"
        aria-label="采集当前页源码"
        data-tip="采集当前页源码"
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
      </button>{" "}
      {selected?.resource.artifactId ? (
        <button
          type="button"
          aria-label="下载源码 Artifact"
          data-tip="下载源码 Artifact"
          onClick={() =>
            void source.downloadArtifact(
              selected?.resource.artifactId ?? "",
              resourceName(selected.resource),
            )
          }
        >
          <Download aria-hidden="true" size={15} />
        </button>
      ) : null}
    </div>
  );
  return (
    <main ref={workspace} className="wa-source-workspace">
      {actionsTarget && !error?.needsPermission ? createPortal(actions, actionsTarget) : null}
      <header className={`wa-source-header ${actionsTarget ? "is-portaled" : ""}`}>
        <span className="wa-source-mark">
          <Code2 aria-hidden="true" size={18} />
        </span>
        <span>
          <h1>页面源码</h1>
          <small title={tab?.url}>{tab?.title ?? "正在读取当前标签页"}</small>
        </span>
        {!actionsTarget ? actions : null}
      </header>

      {error?.needsPermission ? (
        <div className="wa-source-empty wa-source-permission-gate">
          <strong>{error.message}</strong>
          <span>
            默认关闭，并非错误。开启后可采集、搜索和读取已授权网页源码，并支持 CSS Overlay
            样式调整。
          </span>
          {onOpenSettings ? (
            <button type="button" className="wa-source-primary-btn" onClick={onOpenSettings}>
              开启页面源码权限
            </button>
          ) : null}
        </div>
      ) : error ? (
        <div className="wa-source-error" role="alert">
          <div className="wa-source-error-copy">
            <strong>{error.message}</strong>
            {error.protected ? (
              <span>仍可打开、聚焦、刷新或关闭标签页，但不能注入或读取 HTML、JS、CSS。</span>
            ) : null}
          </div>
          {!error.protected ? (
            <button
              type="button"
              className="wa-source-retry-btn"
              disabled={busy}
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              重试
            </button>
          ) : null}
        </div>
      ) : null}

      {error?.needsPermission ? null : (
        <>
          <form
            className="wa-source-search"
            onSubmit={(event) => {
              event.preventDefault();
              if (!tab || !query.trim()) return;
              void run(async () =>
                setHits(await source.search({ tabId: tab.id, text: query.trim() })),
              );
            }}
          >
            <input
              type="search"
              aria-label="搜索页面源码"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder="搜索 URL 或源码内容"
            />
            <button
              type="submit"
              aria-label="搜索源码"
              data-tip="搜索源码"
              disabled={busy || !query.trim()}
            >
              <Search aria-hidden="true" size={16} />
            </button>
          </form>

          <div className="wa-source-layout">
            <nav aria-label="源码资源">
              <h2 className="wa-r11-group wa-r11-resource-title">
                <span>源码资源 · {resources.length}</span>
                {capturedHost && captureAge !== undefined ? (
                  <small>
                    {capturedHost} · {captureAge === 0 ? "刚刚" : `${captureAge} 分钟前`}采集
                  </small>
                ) : null}
              </h2>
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
                            · 原始位置{" "}
                            {resourceName({ url: hit.originalLocation.url, kind: hit.kind })}:
                            {hit.originalLocation.line}:{hit.originalLocation.column}
                          </>
                        ) : null}
                      </small>
                    </button>
                  ))}
                </section>
              ) : null}
              <section className="wa-r11-resources">
                {resources.map((resource) => (
                  <button
                    key={resource.id}
                    type="button"
                    onClick={() => resource.availability === "available" && void read(resource.id)}
                    disabled={resource.availability !== "available"}
                  >
                    <File aria-hidden="true" size={16} />
                    <strong>{resourceName(resource)}</strong>
                    <small>
                      {
                        {
                          dom: "文档",
                          html: "文档",
                          script: "脚本",
                          stylesheet: "样式",
                          "source-map": "映射",
                          response: "响应",
                        }[resource.kind]
                      }{" "}
                      ·{" "}
                      {resource.availability === "available"
                        ? resource.size >= 1_000_000
                          ? `${(resource.size / 1_000_000).toFixed(1)} MB`
                          : `${Math.round(resource.size / 1000)} KB`
                        : unavailableLabel(resource.unavailableReason)}
                    </small>
                  </button>
                ))}
              </section>
              {resources.length === 0 ? (
                <div className="wa-source-empty-card">
                  <p>尚未采集当前页面。</p>
                  <span>点击下方按钮采集当前标签页的 HTML、脚本与样式资源。</span>
                  <button
                    type="button"
                    className="wa-source-primary-btn"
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
                    <RefreshCw aria-hidden="true" size={14} />
                    <span>立即采集</span>
                  </button>
                </div>
              ) : null}
            </nav>

            {resources.length > 0 || selected ? (
              <section className="wa-source-reader" aria-label="源码查看器">
                {selected ? (
                  <>
                    <header>
                      <span>源码查看器 · {resourceName(selected.resource)}</span>
                    </header>
                    {selected.resource.sourceMapUrl ? (
                      <p>
                        关联 Source Map：<code>{selected.resource.sourceMapUrl}</code>。存在
                        <code> sourcesContent </code> 时，原始文件也会作为独立资源加入列表。
                      </p>
                    ) : null}
                    <pre className="wa-r11-code">
                      {selected.text.split("\n").map((line, index) => (
                        <button
                          type="button"
                          aria-label={`选择第 ${selected.startLine + index} 行`}
                          aria-pressed={selected.startLine + index === highlightLine}
                          onClick={() => setHighlightLine(selected.startLine + index)}
                          className={`wa-r11-code-line ${selected.startLine + index === highlightLine ? "is-highlight" : ""}`}
                          // biome-ignore lint/suspicious/noArrayIndexKey: absolute source line is the stable identity in this immutable read window.
                          key={selected.startLine + index}
                        >
                          <span aria-hidden="true" className="wa-r11-line-number">
                            {selected.startLine + index}
                          </span>
                          <code>{line || " "}</code>
                        </button>
                      ))}
                    </pre>
                    {selected.truncated ? (
                      <p className="wa-source-truncated" role="status">
                        当前片段超过读取上限，末行仅显示前缀。可下载完整源码；下一段将跳过这一行。
                      </p>
                    ) : null}
                    {selected.hasMore ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void read(selected.resource.id, selected.endLine + 1)}
                      >
                        {selected.truncated ? "跳过截断行，读取下一段" : "读取下一段"}
                      </button>
                    ) : null}
                  </>
                ) : (
                  <p>选择资源查看按行读取的源码片段。</p>
                )}
              </section>
            ) : null}
          </div>

          <section className="wa-source-overlays" aria-labelledby="source-overlays-title">
            <header>
              <h2 id="source-overlays-title">源码覆盖 Overlay</h2>
            </header>
            <div className="wa-r11-overlay-card">
              <ol>
                {overlays.map((overlay) => (
                  <li key={overlay.id}>
                    <label>
                      <input
                        type="checkbox"
                        role="switch"
                        aria-checked={overlay.enabled}
                        aria-label={`${overlay.kind} · ${overlay.persistent ? "持久" : "临时"}`}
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
                      <span>
                        {overlay.kind === "css" ? "CSS" : "JavaScript"} Overlay ·{" "}
                        {overlay.persistent ? "持久" : "临时"}
                        <small>已应用到 {new URL(overlay.origin).hostname}</small>
                      </span>
                    </label>
                    <button
                      type="button"
                      aria-label={`移除 Overlay ${overlay.id}`}
                      data-tip="移除 Overlay"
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
              <div className="wa-r11-js-permission">
                <span>
                  <strong>JavaScript Overlay</strong>
                  <small>
                    {enhancedEnabled === true
                      ? "增强页面控制权限已开启"
                      : enhancedEnabled === false
                        ? "需开启增强页面控制权限"
                        : "正在检查增强页面控制权限"}
                  </small>
                </span>
                {onOpenSettings && enhancedEnabled !== true ? (
                  <button type="button" onClick={onOpenSettings}>
                    {enhancedEnabled === false ? "开启" : "查看权限"}
                  </button>
                ) : null}
              </div>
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
              <p>停用或移除 JavaScript 不会还原已经产生的页面副作用。</p>
            </details>
          </section>
        </>
      )}
    </main>
  );
}
