import { ChevronRight, ExternalLink, Search, X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { SettingsGroup } from "./SettingsDesign";
import "./sidepanel-settings-r11.css";

export const settingsCategories = [
  ["model", "模型"],
  ["agent", "Agent 与安全"],
  ["interaction", "交互"],
  ["extensions", "扩展"],
  ["tasks", "任务"],
  ["services", "备份"],
] as const;

const categoryDescriptions: Record<string, string> = {
  model: "模型连接、联网搜索与首屏模板",
  agent: "执行权限、自动运行与浏览器能力",
  interaction: "界面外观、快捷键与阅读体验",
  extensions: "自定义工具、脚本与页面扩展",
  tasks: "查看定时任务与下次运行时间",
  services: "连接服务、管理备份与本机数据",
};

type SearchResult = {
  title: string;
  category: string;
  group: string;
  advanced: boolean;
  target: HTMLElement;
};
const searchUnitSelector =
  "[data-settings-label],.wa-set-row,.wa-starter-settings-row,.wa-field,.wa-set-field,.wa-capability-row,.wa-switch-line,.wa-toggle-row";

export function SidePanelSettingsLayout({
  children,
  flow,
  category,
  onCategory,
  showAdvanced,
  onAdvanced,
  onOpenFullSettings,
  onError,
  saveStatus,
}: {
  children: ReactNode;
  flow: RefObject<HTMLDivElement | null>;
  category: string;
  onCategory(value: string): void;
  showAdvanced: boolean;
  onAdvanced(value: boolean): void;
  onOpenFullSettings?: (() => unknown) | undefined;
  onError(message: string): void;
  saveStatus: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [results, setResults] = useState<SearchResult[]>([]);
  const search = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLElement>(null);
  const id = useId();
  const needle = query.trim().toLocaleLowerCase();
  const searching = needle.length > 0;
  const categoryLabel = settingsCategories.find(([key]) => key === category)?.[1] ?? "设置";

  useEffect(() => {
    if (!needle || !flow.current) {
      setResults([]);
      return;
    }
    const content = flow.current;
    const scan = () => {
      const next: SearchResult[] = [];
      const seen = new Set<string>();
      for (const target of content.querySelectorAll<HTMLElement>(searchUnitSelector)) {
        if (target.parentElement?.closest(searchUnitSelector)) continue;
        const title = (
          target.dataset.settingsLabel ??
          target
            .querySelector(
              ".wa-set-field-head > label,.wa-field-label,:scope > label > strong,:scope > span > strong,:scope > strong,:scope > span",
            )
            ?.textContent?.trim() ??
          ""
        )
          .replace(/（可选）$/, "")
          .trim();
        const section = target.closest<HTMLElement>("[data-settings-section]");
        const category = section?.dataset.settingsCategory ?? "model";
        const identity = `${category}:${title}`;
        if (!title.toLocaleLowerCase().includes(needle) || seen.has(identity)) continue;
        seen.add(identity);
        next.push({
          title,
          category,
          group:
            target.closest(".wa-set-group")?.querySelector(".wa-set-group-title")?.textContent ??
            section?.querySelector("h2,summary")?.textContent ??
            "设置",
          advanced:
            target.dataset.settingsLevel === "advanced" ||
            Boolean(target.closest('[data-settings-level="advanced"]')),
          target,
        });
      }
      setResults(next);
      setSelected(0);
    };
    scan();
    const observer = new MutationObserver(scan);
    observer.observe(content, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, [needle, flow]);

  const chooseCategory = (next: string) => {
    setQuery("");
    onCategory(next);
    if (body.current) body.current.scrollTop = 0;
  };
  const jump = (result: SearchResult) => {
    if (result.advanced && !showAdvanced) onAdvanced(true);
    chooseCategory(result.category);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (!result.target.isConnected) return;
        for (const details of result.target.querySelectorAll("details")) details.open = true;
        for (let parent = result.target.parentElement; parent; parent = parent.parentElement) {
          if (parent instanceof HTMLDetailsElement) parent.open = true;
        }
        result.target.scrollIntoView?.({ block: "center", inline: "nearest" });
        const editor =
          result.target.querySelector<HTMLElement>(
            'input:not([type="hidden"]):not(:disabled),textarea:not(:disabled),[role="combobox"]:not([aria-disabled="true"])',
          ) ??
          result.target.querySelector<HTMLElement>(
            "button:not(:disabled):not(.wa-settings-help-button)",
          );
        editor?.focus({ preventScroll: true });
      }),
    );
  };
  const highlight = (title: string) => {
    const index = title.toLocaleLowerCase().indexOf(needle);
    return index < 0 ? (
      title
    ) : (
      <>
        {title.slice(0, index)}
        <mark>{title.slice(index, index + needle.length)}</mark>
        {title.slice(index + needle.length)}
      </>
    );
  };

  return (
    <div
      className="wa-set-layout wa-set-redesign"
      onKeyDownCapture={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        if (searching || event.target === search.current) {
          event.preventDefault();
          event.stopPropagation();
          if (query) setQuery("");
          else search.current?.blur();
        }
      }}
    >
      <div className="wa-set-top wa-settings-discovery">
        <div className="wa-set-top-inner">
          <div className="wa-set-search-row">
            <div className="wa-set-search">
              <Search size={16} aria-hidden="true" />
              <input
                ref={search}
                type="search"
                aria-label="搜索设置"
                placeholder="搜索全部设置"
                autoComplete="off"
                value={query}
                aria-controls={searching ? `${id}-results` : undefined}
                aria-activedescendant={
                  searching && results[selected] ? `${id}-${selected}` : undefined
                }
                onChange={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (["ArrowDown", "ArrowUp"].includes(event.key) && results.length) {
                    event.preventDefault();
                    setSelected(
                      (value) =>
                        (value + (event.key === "ArrowDown" ? 1 : -1) + results.length) %
                        results.length,
                    );
                  }
                  if (event.key === "Enter" && results[selected]) {
                    event.preventDefault();
                    jump(results[selected]);
                  }
                }}
              />
              {query ? (
                <button
                  className="wa-set-search-clear"
                  type="button"
                  aria-label="清除搜索"
                  onClick={() => {
                    setQuery("");
                    search.current?.focus();
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              ) : null}
            </div>
            {onOpenFullSettings ? (
              <button
                className="wa-set-icon-btn wa-set-open-full"
                type="button"
                aria-label="在新标签页打开完整设置"
                data-tip="打开完整设置"
                onClick={() => {
                  void Promise.resolve()
                    .then(onOpenFullSettings)
                    .catch(() => onError("无法打开完整设置，请重试"));
                }}
              >
                <ExternalLink size={16} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <nav className="wa-set-tabs wa-settings-category-nav" aria-label="设置分类" ref={tabs}>
            {settingsCategories.map(([key, label], index) => (
              <button
                key={key}
                data-category={key}
                type="button"
                aria-current={category === key ? "page" : undefined}
                tabIndex={category === key ? 0 : -1}
                onClick={() => chooseCategory(key)}
                onKeyDown={(event) => {
                  if (
                    event.altKey ||
                    event.ctrlKey ||
                    event.metaKey ||
                    event.nativeEvent.isComposing
                  )
                    return;
                  if (
                    !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(
                      event.key,
                    )
                  )
                    return;
                  event.preventDefault();
                  const offset =
                    event.key === "ArrowUp"
                      ? -3
                      : event.key === "ArrowDown"
                        ? 3
                        : event.key === "ArrowLeft"
                          ? -1
                          : 1;
                  const nextIndex =
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? settingsCategories.length - 1
                        : (index + offset + settingsCategories.length) % settingsCategories.length;
                  const next = settingsCategories[nextIndex];
                  if (!next) return;
                  chooseCategory(next[0]);
                  tabs.current
                    ?.querySelector<HTMLButtonElement>(`[data-category="${next[0]}"]`)
                    ?.focus();
                }}
              >
                {label}
              </button>
            ))}
          </nav>
          <div className="wa-set-context">
            <span className="wa-set-context-description">
              {searching
                ? `搜索所有分类 · ${results.length} 个结果`
                : categoryDescriptions[category]}
            </span>
            {saveStatus}
          </div>
        </div>
      </div>
      <div className="wa-set-scroll" ref={body}>
        <div className="wa-set-body" hidden={!searching}>
          <SettingsGroup title={results.length ? `${results.length} 个结果` : "没有匹配的设置"}>
            <div id={`${id}-results`} role="listbox" aria-label="搜索结果">
              {results.map((result, index) => (
                <button
                  id={`${id}-${index}`}
                  key={`${result.category}:${result.title}`}
                  type="button"
                  role="option"
                  aria-selected={selected === index}
                  className={`wa-set-row wa-set-result${index === selected ? " is-active" : ""}`}
                  onClick={() => jump(result)}
                >
                  <span className="wa-set-row-main">
                    <span className="wa-set-row-title">
                      {highlight(result.title)}
                      {result.advanced ? <span className="wa-set-tag">高级</span> : null}
                    </span>
                    <span className="wa-set-row-desc">
                      {settingsCategories.find(([key]) => key === result.category)?.[1]} ·{" "}
                      {result.group}
                    </span>
                  </span>
                  <ChevronRight className="wa-set-chevron" size={16} aria-hidden="true" />
                </button>
              ))}
            </div>
            {!results.length ? (
              <p className="wa-set-search-note">换个关键词试试，或选择上方分类继续浏览。</p>
            ) : null}
          </SettingsGroup>
        </div>
        <div className="wa-set-body" hidden={searching}>
          <div className="wa-set-category-heading">
            <h2>{categoryLabel}</h2>
            {["model", "agent", "interaction", "extensions"].includes(category) ? (
              <button
                type="button"
                role="switch"
                className="wa-set-advanced-toggle"
                aria-label="显示高级选项"
                aria-checked={showAdvanced}
                onClick={() => onAdvanced(!showAdvanced)}
              >
                高级选项
                <span className="wa-set-toggle-track" aria-hidden="true" />
              </button>
            ) : null}
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}
