import type {
  PageSourceOverlay,
  PageSourceReadResult,
  PageSourceResource,
  PageSourceSearchHit,
} from "@duoflow/contracts";
import { Code2, Download, File, RefreshCw, Search, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../platform/i18n/I18nContext";
import { Select } from "../../platform/ui/Select";

import { chromeSettingsSource, type SettingsSource } from "../settings/source";
import { chromePageSourceUiSource, type PageSourceUiSource } from "./ui-source";

function errorMessage(
  error: unknown,
  isZh = true,
): {
  message: string;
  protected: boolean;
  needsPermission: boolean;
} {
  const value = error as { code?: string; message?: string };
  const raw = value.message ?? "";
  const needsPermission =
    value.code === "PERMISSION_DENIED" && /permission is disabled/iu.test(raw);
  const message = needsPermission
    ? isZh
      ? "页面源码权限未开启"
      : "Page source permission is off"
    : /The RPC handler failed/iu.test(raw)
      ? isZh
        ? "读取页面源码失败，请确认当前标签页已加载完成或点击重试"
        : "Failed to read page source. Ensure the tab finished loading and retry."
      : /no bound document/iu.test(raw)
        ? isZh
          ? "当前标签页尚未绑定文档，请刷新页面后重试"
          : "No document bound to the current tab. Reload the page and retry."
        : raw || (isZh ? "页面源码操作失败" : "Page source operation failed");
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

function unavailableLabel(reason: string | undefined, isZh = true): string {
  switch (reason) {
    case "child_target_not_captured":
      return isZh ? "已发现子目标，本次未采集其内容" : "Child target found; body not captured";
    case "response_body_evicted":
      return isZh ? "浏览器已回收或无法提供响应内容" : "Response body unavailable or evicted";
    case "resource_too_large":
      return isZh ? "资源超过单项采集上限" : "Resource exceeds per-item capture limit";
    case "capture_budget_exceeded":
      return isZh ? "已达到本次采集总量上限" : "Capture size budget exceeded";
    default:
      return isZh ? "本次未能读取资源内容" : "Unable to read resource content";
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
  const { locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  const L = (zh: string, en: string) => (isZh ? zh : en);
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
      .catch((reason) => active && setError(errorMessage(reason, isZh)));
    return () => {
      active = false;
    };
  }, [source, pageSourceEnabled, reloadNonce, isZh]);

  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await operation();
    } catch (reason) {
      setError(errorMessage(reason, isZh));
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
        aria-label={L("采集当前页源码", "Capture page source")}
        data-tip={L("采集当前页源码", "Capture page source")}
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
          aria-label={L("下载源码 Artifact", "Download source artifact")}
          data-tip={L("下载源码 Artifact", "Download source artifact")}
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
          <h1>{L("页面源码", "Page source")}</h1>
          <small title={tab?.url}>
            {tab?.title ?? L("正在读取当前标签页", "Reading current tab")}
          </small>
        </span>
        {!actionsTarget ? actions : null}
      </header>

      {error?.needsPermission ? (
        <div className="wa-source-empty wa-source-permission-gate">
          <strong>{error.message}</strong>
          <span>
            {L(
              "默认关闭，并非错误。开启后可采集、搜索和读取已授权网页源码，并支持 CSS Overlay 样式调整。",
              "Off by default (not an error). Enable to capture, search, and read authorized page source and apply CSS overlays.",
            )}
          </span>
          {onOpenSettings ? (
            <button type="button" className="wa-source-primary-btn" onClick={onOpenSettings}>
              {L("开启页面源码权限", "Enable page source permission")}
            </button>
          ) : null}
        </div>
      ) : error ? (
        <div className="wa-source-error" role="alert">
          <div className="wa-source-error-copy">
            <strong>{error.message}</strong>
            {error.protected ? (
              <span>
                {L(
                  "仍可打开、聚焦、刷新或关闭标签页，但不能注入或读取 HTML、JS、CSS。",
                  "Tabs can still be opened, focused, reloaded, or closed, but HTML/JS/CSS cannot be read or injected.",
                )}
              </span>
            ) : null}
          </div>
          {!error.protected ? (
            <button
              type="button"
              className="wa-source-retry-btn"
              disabled={busy}
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              {L("重试", "Retry")}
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
              aria-label={L("搜索页面源码", "Search page source")}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder={L("搜索 URL 或源码内容", "Search URL or source code")}
            />
            <button
              type="submit"
              aria-label={L("搜索源码", "Search source")}
              data-tip={L("搜索源码", "Search source")}
              disabled={busy || !query.trim()}
            >
              <Search aria-hidden="true" size={16} />
            </button>
          </form>

          <div className="wa-source-layout">
            <nav aria-label={L("源码资源", "Source resources")}>
              <h2 className="wa-r11-group wa-r11-resource-title">
                <span>
                  {L(`源码资源 · ${resources.length}`, `Resources · ${resources.length}`)}
                </span>
                {capturedHost && captureAge !== undefined ? (
                  <small>
                    {capturedHost} ·{" "}
                    {isZh
                      ? `${captureAge === 0 ? "刚刚" : `${captureAge} 分钟前`}采集`
                      : captureAge === 0
                        ? "Captured just now"
                        : `Captured ${captureAge}m ago`}
                  </small>
                ) : null}
              </h2>
              {hits.length > 0 ? (
                <section>
                  <h2>{L("搜索结果", "Search results")}</h2>
                  {hits.map((hit) => (
                    <button
                      key={`${hit.resourceId}:${hit.line}`}
                      type="button"
                      aria-label={
                        isZh
                          ? `打开命中 ${resourceName(hit)} 第 ${hit.line} 行`
                          : `Open match in ${resourceName(hit)} line ${hit.line}`
                      }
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
                        {isZh ? `第 ${hit.line} 行` : `Line ${hit.line}`} · {hit.snippet}
                        {hit.originalLocation ? (
                          <>
                            {" "}
                            · {L("原始位置", "Original")}{" "}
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
                          dom: L("文档", "Document"),
                          html: L("文档", "Document"),
                          script: L("脚本", "Script"),
                          stylesheet: L("样式", "Stylesheet"),
                          "source-map": L("映射", "Source map"),
                          response: L("响应", "Response"),
                        }[resource.kind]
                      }{" "}
                      ·{" "}
                      {resource.availability === "available"
                        ? resource.size >= 1_000_000
                          ? `${(resource.size / 1_000_000).toFixed(1)} MB`
                          : `${Math.round(resource.size / 1000)} KB`
                        : unavailableLabel(resource.unavailableReason, isZh)}
                    </small>
                  </button>
                ))}
              </section>
              {resources.length === 0 ? (
                <div className="wa-source-empty-card">
                  <p>{L("尚未采集当前页面。", "Page source not captured yet.")}</p>
                  <span>
                    {L(
                      "点击下方按钮采集当前标签页的 HTML、脚本与样式资源。",
                      "Capture HTML, scripts, and stylesheets from the current tab.",
                    )}
                  </span>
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
                    <span>{L("立即采集", "Capture now")}</span>
                  </button>
                </div>
              ) : null}
            </nav>

            {resources.length > 0 || selected ? (
              <section className="wa-source-reader" aria-label={L("源码查看器", "Source viewer")}>
                {selected ? (
                  <>
                    <header>
                      <span>
                        {L("源码查看器", "Source viewer")} · {resourceName(selected.resource)}
                      </span>
                    </header>
                    {selected.resource.sourceMapUrl ? (
                      <p>
                        {isZh ? (
                          <>
                            关联 Source Map：<code>{selected.resource.sourceMapUrl}</code>。存在
                            <code> sourcesContent </code> 时，原始文件也会作为独立资源加入列表。
                          </>
                        ) : (
                          <>
                            Linked Source Map: <code>{selected.resource.sourceMapUrl}</code>. When
                            <code> sourcesContent </code> is present, original files are listed
                            separately.
                          </>
                        )}
                      </p>
                    ) : null}
                    <pre className="wa-r11-code">
                      {selected.text.split("\n").map((line, index) => (
                        <button
                          type="button"
                          aria-label={
                            isZh
                              ? `选择第 ${selected.startLine + index} 行`
                              : `Select line ${selected.startLine + index}`
                          }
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
                        {L(
                          "当前片段超过读取上限，末行仅显示前缀。可下载完整源码；下一段将跳过这一行。",
                          "Chunk exceeds read limit; the last line is truncated. Download full source or load the next chunk.",
                        )}
                      </p>
                    ) : null}
                    {selected.hasMore ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void read(selected.resource.id, selected.endLine + 1)}
                      >
                        {selected.truncated
                          ? L("跳过截断行，读取下一段", "Skip truncated line & load next")
                          : L("读取下一段", "Load next chunk")}
                      </button>
                    ) : null}
                  </>
                ) : (
                  <p>
                    {L(
                      "选择资源查看按行读取的源码片段。",
                      "Select a resource to inspect its source.",
                    )}
                  </p>
                )}
              </section>
            ) : null}
          </div>

          <section className="wa-source-overlays" aria-labelledby="source-overlays-title">
            <header>
              <h2 id="source-overlays-title">{L("源码覆盖 Overlay", "Source overlays")}</h2>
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
                        aria-label={`${overlay.kind} · ${overlay.persistent ? L("持久", "Persistent") : L("临时", "Temporary")}`}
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
                        {overlay.persistent ? L("持久", "Persistent") : L("临时", "Temporary")}
                        <small>
                          {L("已应用到", "Applied to")} {new URL(overlay.origin).hostname}
                        </small>
                      </span>
                    </label>
                    <button
                      type="button"
                      aria-label={L(`移除 Overlay ${overlay.id}`, `Remove overlay ${overlay.id}`)}
                      data-tip={L("移除 Overlay", "Remove overlay")}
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
                      ? L("增强页面控制权限已开启", "Enhanced page control enabled")
                      : enhancedEnabled === false
                        ? L("需开启增强页面控制权限", "Requires enhanced page control permission")
                        : L(
                            "正在检查增强页面控制权限",
                            "Checking enhanced page control permission",
                          )}
                  </small>
                </span>
                {onOpenSettings && enhancedEnabled !== true ? (
                  <button type="button" onClick={onOpenSettings}>
                    {enhancedEnabled === false ? L("开启", "Enable") : L("查看权限", "Permissions")}
                  </button>
                ) : null}
              </div>
            </div>
            <details className="wa-r11-overlay-create">
              <summary>{L("添加源码覆盖", "Add source overlay")}</summary>
              <div className="wa-source-overlay-editor">
                <Select
                  aria-label={L("Overlay 类型", "Overlay type")}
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
                  {L("持久应用", "Persist across reloads")}
                </label>
                <textarea
                  aria-label={L("Overlay 代码", "Overlay code")}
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
                  {L("应用 Overlay", "Apply overlay")}
                </button>
              </div>
              <p>
                {L(
                  "停用或移除 JavaScript 不会还原已经产生的页面副作用。",
                  "Disabling or removing JavaScript does not undo side effects already applied to the page.",
                )}
              </p>
            </details>
          </section>
        </>
      )}
    </main>
  );
}
