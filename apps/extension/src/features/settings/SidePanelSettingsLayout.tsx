import { ChevronLeft, ChevronRight, ExternalLink, Search, X } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { SettingsGroup, SettingsRow, SettingsSwitchRow } from "./SettingsDesign";
import "./sidepanel-settings-r11.css";

export const settingsCategories = [
  ["model", "模型"],
  ["agent", "Agent 与安全"],
  ["interaction", "交互"],
  ["extensions", "扩展"],
  ["tasks", "任务"],
  ["services", "备份"],
] as const;
type SearchResult = {
  title: string;
  category: string;
  group: string;
  advanced: boolean;
  target: HTMLElement;
};

export function SidePanelSettingsLayout({
  children,
  flow,
  category,
  onCategory,
  showAdvanced,
  onAdvanced,
  onOpenFullSettings,
  onError,
}: {
  children: ReactNode;
  flow: RefObject<HTMLDivElement | null>;
  category: string;
  onCategory(value: string): void;
  showAdvanced: boolean;
  onAdvanced(value: boolean): void;
  onOpenFullSettings?: (() => unknown) | undefined;
  onError(message: string): void;
}) {
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [selected, setSelected] = useState(0);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [edges, setEdges] = useState({ left: false, right: false, overflow: false });
  const search = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLElement>(null);
  const searchArea = useRef<HTMLDivElement>(null);
  const resultsArea = useRef<HTMLDivElement>(null);
  const id = useId();
  const searching = focused || query.length > 0;
  const cancel = useCallback(() => {
    setQuery("");
    setFocused(false);
    search.current?.blur();
  }, []);
  useEffect(() => {
    const node = tabs.current;
    if (!node || searching) return;
    const revealActive = () => {
      const active = node.querySelector<HTMLElement>('[aria-current="page"]');
      if (!active) return;
      const left = active.offsetLeft;
      const right = left + active.offsetWidth;
      if (left < node.scrollLeft) node.scrollLeft = left;
      else if (right > node.scrollLeft + node.clientWidth)
        node.scrollLeft = right - node.clientWidth;
    };
    const updateEdges = () => {
      setEdges({
        overflow: node.scrollWidth > node.clientWidth + 1,
        left: node.scrollLeft > 1,
        right: node.scrollLeft + node.clientWidth < node.scrollWidth - 1,
      });
    };
    const measure = () => {
      revealActive();
      updateEdges();
    };
    measure();
    node.addEventListener("scroll", updateEdges);
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(node);
    return () => {
      node.removeEventListener("scroll", updateEdges);
      observer?.disconnect();
    };
  }, [searching]);
  useEffect(() => {
    if (searching) return;
    const active = tabs.current?.querySelector<HTMLElement>(
      `[aria-current="page"][data-category="${category}"]`,
    );
    const scroller = tabs.current;
    if (!active || !scroller) return;
    const left = active.offsetLeft;
    const right = left + active.offsetWidth;
    if (left < scroller.scrollLeft) scroller.scrollLeft = left;
    else if (right > scroller.scrollLeft + scroller.clientWidth)
      scroller.scrollLeft = right - scroller.clientWidth;
  }, [category, searching]);
  useEffect(() => {
    if (!searching) return;
    const document = search.current?.ownerDocument;
    const outside = (event: PointerEvent) => {
      const path = event.composedPath();
      if (
        !path.includes(searchArea.current as EventTarget) &&
        !path.includes(resultsArea.current as EventTarget)
      )
        cancel();
    };
    document?.addEventListener("pointerdown", outside, true);
    return () => document?.removeEventListener("pointerdown", outside, true);
  }, [searching, cancel]);
  useEffect(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle || !flow.current) {
      setResults([]);
      return;
    }
    const next: SearchResult[] = [];
    const seen = new Set<string>();
    for (const target of flow.current.querySelectorAll<HTMLElement>(
      "[data-settings-label],.wa-set-row,.wa-starter-settings-row,.wa-field,.wa-set-field,.wa-capability-row,.wa-switch-line,.wa-toggle-row",
    )) {
      if (
        target.parentElement?.closest(
          "[data-settings-label],.wa-set-row,.wa-starter-settings-row,.wa-field,.wa-set-field,.wa-capability-row,.wa-switch-line,.wa-toggle-row",
        )
      )
        continue;
      const title =
        target.dataset.settingsLabel ??
        target
          .querySelector(
            ".wa-set-field-head > label,.wa-field-label,:scope > label > strong,:scope > span > strong,:scope > strong,:scope > span",
          )
          ?.textContent?.trim() ??
        "";
      const clean = title.replace(/（可选）$/, "").trim();
      if (!clean.toLocaleLowerCase().includes(needle) || seen.has(clean)) continue;
      const section = target.closest<HTMLElement>("[data-settings-section]");
      const category = section?.dataset.settingsCategory ?? "model";
      const group =
        target.closest(".wa-set-group")?.querySelector(".wa-set-group-title")?.textContent ??
        section?.querySelector("h2,summary")?.textContent ??
        "设置";
      seen.add(clean);
      next.push({
        title: clean,
        category,
        group,
        advanced:
          target.dataset.settingsLevel === "advanced" ||
          Boolean(target.closest('[data-settings-level="advanced"]')),
        target,
      });
    }
    setResults(next);
    setSelected(0);
  }, [query, flow]);
  const jump = (result: SearchResult) => {
    if (result.advanced && !showAdvanced) onAdvanced(true);
    onCategory(result.category);
    cancel();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        for (const details of result.target.querySelectorAll("details")) details.open = true;
        let parent = result.target.parentElement;
        while (parent) {
          if (parent instanceof HTMLDetailsElement) parent.open = true;
          parent = parent.parentElement;
        }
        result.target.style.scrollMarginTop = `${(top.current?.offsetHeight ?? 88) + 12}px`;
        result.target.scrollIntoView?.({ block: "start", inline: "nearest" });
        result.target.animate?.(
          [{ backgroundColor: "var(--wa-accent-soft)" }, { backgroundColor: "transparent" }],
          { duration: 1200 },
        );
        const editor =
          result.target.querySelector<HTMLElement>(
            'input:not([type="hidden"]),textarea,[role="combobox"]',
          ) ?? result.target.querySelector<HTMLElement>("button:not(:disabled)");
        editor?.focus({ preventScroll: true });
      }),
    );
  };
  const highlight = (title: string) => {
    const index = title.toLocaleLowerCase().indexOf(query.trim().toLocaleLowerCase());
    return index < 0 ? (
      title
    ) : (
      <>
        {title.slice(0, index)}
        <mark>{title.slice(index, index + query.trim().length)}</mark>
        {title.slice(index + query.trim().length)}
      </>
    );
  };
  return (
    <div
      className="wa-set-layout"
      onKeyDownCapture={(event) => {
        if (event.key === "Escape" && searching) {
          event.preventDefault();
          event.stopPropagation();
          if (query) setQuery("");
          else cancel();
        }
      }}
    >
      <div className="wa-set-top wa-settings-discovery" ref={top}>
        <div className="wa-set-top-inner">
          <div className="wa-set-search-row" ref={searchArea}>
            {searching ? (
              <div className="wa-set-search">
                <Search size={16} aria-hidden="true" />
                <input
                  ref={search}
                  type="search"
                  aria-label="搜索设置"
                  placeholder="搜索设置"
                  autoComplete="off"
                  value={query}
                  aria-controls={`${id}-results`}
                  aria-activedescendant={results[selected] ? `${id}-${selected}` : undefined}
                  onFocus={() => setFocused(true)}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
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
            ) : (
              <button
                className="wa-set-icon-btn wa-set-search-trigger"
                type="button"
                aria-label="搜索设置"
                data-tip="搜索设置"
                onClick={() => {
                  setFocused(true);
                  requestAnimationFrame(() => search.current?.focus());
                }}
              >
                <Search size={18} aria-hidden="true" />
              </button>
            )}
            {searching ? (
              <button className="wa-set-cancel" type="button" onClick={cancel}>
                取消
              </button>
            ) : null}
          </div>
          {!searching ? (
            <div
              className={`wa-set-tabs-wrap${edges.overflow ? " has-overflow" : ""}${edges.left ? " has-before" : ""}${edges.right ? " has-more" : ""}`}
            >
              {edges.overflow ? (
                <>
                  <button
                    type="button"
                    className="wa-set-tabs-scroll is-before"
                    aria-label="向前滚动设置分类"
                    disabled={!edges.left}
                    onClick={() =>
                      tabs.current?.scrollBy({
                        left: -Math.round((tabs.current?.clientWidth ?? 0) * 0.8),
                        behavior: "smooth",
                      })
                    }
                  >
                    <ChevronLeft size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="wa-set-tabs-scroll is-after"
                    aria-label="向后滚动设置分类"
                    disabled={!edges.right}
                    onClick={() =>
                      tabs.current?.scrollBy({
                        left: Math.round((tabs.current?.clientWidth ?? 0) * 0.8),
                        behavior: "smooth",
                      })
                    }
                  >
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                </>
              ) : null}
              <nav
                className="wa-set-tabs wa-settings-category-nav"
                aria-label="设置分类"
                ref={tabs}
              >
                {settingsCategories.map(([key, label]) => (
                  <button
                    key={key}
                    data-category={key}
                    type="button"
                    aria-current={category === key ? "page" : undefined}
                    onFocus={(event) =>
                      event.currentTarget.scrollIntoView?.({ inline: "nearest", block: "nearest" })
                    }
                    onClick={() => {
                      onCategory(key);
                      if (body.current) body.current.scrollTop = 0;
                    }}
                    onKeyDown={(event) => {
                      if (searching || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
                      const index = settingsCategories.findIndex(
                        ([categoryKey]) => categoryKey === key,
                      );
                      const offset = event.key === "ArrowRight" ? 1 : -1;
                      const next =
                        settingsCategories[
                          (index + offset + settingsCategories.length) % settingsCategories.length
                        ];
                      if (!next) return;
                      event.preventDefault();
                      onCategory(next[0]);
                      if (body.current) body.current.scrollTop = 0;
                      requestAnimationFrame(() =>
                        tabs.current
                          ?.querySelector<HTMLButtonElement>(`[data-category="${next[0]}"]`)
                          ?.focus(),
                      );
                    }}
                  >
                    {label}
                  </button>
                ))}
              </nav>
            </div>
          ) : null}
        </div>
      </div>
      <div className="wa-set-scroll" ref={body}>
        <div className="wa-set-body" hidden={!searching} ref={resultsArea}>
          <SettingsGroup
            title={
              query.trim()
                ? results.length
                  ? `${results.length} 个结果`
                  : "没有匹配的设置"
                : "搜索设置"
            }
            note={results.length ? "↑↓ 选择，回车跳转，Esc 清除" : undefined}
          >
            {results.length ? (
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
                        {settingsCategories.find(([key]) => key === result.category)?.[1]} ›{" "}
                        {result.group}
                      </span>
                    </span>
                    <ChevronRight className="wa-set-chevron" size={16} aria-hidden="true" />
                  </button>
                ))}
              </div>
            ) : null}
          </SettingsGroup>
        </div>
        <div className="wa-set-body" hidden={searching}>
          {children}
          {["model", "agent", "interaction", "extensions"].includes(category) ? (
            <SettingsGroup>
              <div className="wa-set-advanced-tail">
                <SettingsSwitchRow
                  label="显示高级选项"
                  description={
                    category === "model" ? "翻译与视觉模型、Context 窗口等" : "显示此分类的更多配置"
                  }
                  checked={showAdvanced}
                  onChange={onAdvanced}
                />
              </div>
            </SettingsGroup>
          ) : null}
          {category === "services" && onOpenFullSettings ? (
            <SettingsGroup title="更多设置">
              <SettingsRow
                title="在新标签页打开完整设置"
                onClick={() => {
                  void Promise.resolve()
                    .then(onOpenFullSettings)
                    .catch(() => onError("无法打开完整设置，请重试"));
                }}
              >
                <ExternalLink size={16} aria-hidden="true" />
              </SettingsRow>
            </SettingsGroup>
          ) : null}
        </div>
      </div>
    </div>
  );
}
