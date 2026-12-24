import { Search, X } from "lucide-react";
import { type ReactNode, type RefObject, useMemo, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

/** Options 参考稿外壳：顶栏在 SettingsHeader 内，这里负责左侧导航 + 搜索 + 摘要卡 + 内容列。 */
export type OptionsSettingsCategory = {
  /** 内部 key，与 SettingsView 的 activeCategory 一致。 */
  key: string;
  /** 导航显示名。 */
  label: string;
  /** 16px 图标（lucide 组件），容器统一 aria-hidden。 */
  icon: ReactNode;
};

export type OptionsSearchItem = {
  id: string;
  label: string;
  categoryLabel: string;
  description?: string;
  keywords: readonly string[];
  onSelect: () => void;
};

type ResolvedDomMatch = {
  id: string;
  label: string;
  categoryLabel: string;
  description?: string;
  onSelect: () => void;
};

const DOM_SEARCH_ITEM_SELECTOR = [
  ".wa-set-row",
  ".wa-set-field",
  ".wa-capability-row",
  ".wa-switch-line",
  ".wa-field",
  ".wa-service-box",
  ".wa-ref-backup",
  ".wa-ref-output",
].join(",");

const TITLE_PRIORITY_SELECTORS = [
  ":scope > summary strong",
  ":scope > .wa-capability-copy > .wa-capability-title",
  ":scope > .wa-capability-copy > strong",
  ":scope > .wa-set-row-copy > .wa-set-row-title",
  ":scope > .wa-set-row-copy > strong",
  ":scope > .wa-set-row-main > .wa-set-row-title",
  ":scope > label > strong",
  ":scope > .wa-set-field-head > label",
  ":scope > span > strong",
  ":scope > .wa-field-label",
  ":scope > .wa-service-head .wa-service-title",
  ":scope > h2",
  ":scope > h3",
  ":scope > strong",
  ":scope > label",
] as const;

function extractItemTitle(element: HTMLElement): string {
  for (const selector of TITLE_PRIORITY_SELECTORS) {
    const titleNode = element.querySelector<HTMLElement>(selector);
    const raw = titleNode?.textContent?.replace(/\s+/gu, " ").trim() ?? "";
    if (raw) return raw.slice(0, 80);
  }
  return "";
}

const SEARCH_EXCLUDED_SELECTOR =
  "button, select, input, textarea, [role='alert'], .wa-badge, .wa-tag, .wa-opt-version-pill, svg";

function extractCleanElementText(element: HTMLElement): string {
  const parts: string[] = [];
  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest(SEARCH_EXCLUDED_SELECTOR)) continue;
    const text = node.textContent?.replace(/\s+/gu, " ").trim();
    if (text) parts.push(text);
  }
  return parts.join(" · ");
}

function extractDescriptionSnippet(
  element: HTMLElement,
  title: string,
  firstToken: string,
): string {
  const descNodes = element.querySelectorAll<HTMLElement>(
    ":scope > .wa-set-row-copy > small, :scope > .wa-set-row-copy > p, :scope > .wa-set-row-copy > span, :scope > .wa-set-row-main > .wa-set-row-desc, :scope > .wa-capability-copy > .wa-capability-description, :scope > .wa-capability-copy > small, :scope > .wa-capability-copy > p, :scope > label > span:not(.wa-switch-track), :scope > .wa-field-hint, :scope > small:not([role='alert']), :scope > p:not([role='alert'])",
  );
  const directDesc = [...descNodes]
    .filter((node) => !node.closest(SEARCH_EXCLUDED_SELECTOR))
    .map((node) => node.textContent?.replace(/\s+/gu, " ").trim() ?? "")
    .filter(Boolean)
    .join(" · ");
  const source = directDesc || extractCleanElementText(element);
  const cleaned = source
    .replace(title, "")
    .replace(/^[·\s]+|[·\s]+$/gu, "")
    .trim();
  if (!cleaned) return "";
  const lower = cleaned.toLowerCase();
  const idx = lower.indexOf(firstToken);
  if (idx < 0 || cleaned.length <= 68) return cleaned.slice(0, 68);
  const start = Math.max(0, idx - 18);
  const slice = cleaned.slice(start, start + 68).trim();
  return `${start > 0 ? "…" : ""}${slice}${start + 68 < cleaned.length ? "…" : ""}`;
}

export type OptionsSummaryRow = {
  label: string;
  value: ReactNode;
  /** accent = 品牌色强调；success/warning = 状态色；muted = 弱化提示；neutral = 正文色。 */
  tone?: "accent" | "neutral" | "success" | "warning" | "muted";
  /** 等宽 + tabular-nums，用于模型 id、计数等。 */
  mono?: boolean;
  /** 悬停完整提示，适合较长模型名。 */
  title?: string | undefined;
  /** 点击摘要行跳转对应配置分组。 */
  onClick?: (() => void) | undefined;
};

const NAV_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"] as const;

export function OptionsSettingsLayout(props: {
  categories: readonly OptionsSettingsCategory[];
  category: string;
  onCategory(key: string): void;
  title: string;
  description?: string;
  summary?: readonly OptionsSummaryRow[];
  searchItems?: readonly OptionsSearchItem[];
  resolveSectionCategoryLabel?: (sectionId: string) => string | undefined;
  onSelectSearchElement?: (sectionId: string, element: HTMLElement) => void;
  showAdvanced?: boolean;
  onAdvanced?(value: boolean): void;
  showAdvancedControl?: boolean;
  advancedCount?: number;
  flowRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const {
    categories,
    category,
    onCategory,
    title,
    description,
    summary,
    searchItems,
    resolveSectionCategoryLabel,
    onSelectSearchElement,
    showAdvanced = false,
    onAdvanced,
    showAdvancedControl = false,
    advancedCount = 0,
    flowRef,
    children,
  } = props;
  const { t } = useI18n();
  const scroll = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  const resolvedFlow = flowRef ?? scroll;
  const [searchQuery, setSearchQuery] = useState("");
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const matchedSearchItems = useMemo<readonly ResolvedDomMatch[]>(() => {
    if (!normalizedQuery) return [];
    const tokens = normalizedQuery.split(/\s+/u).filter(Boolean);
    const results: ResolvedDomMatch[] = [];
    const seen = new Set<string>();
    const seenStaticIds = new Set<string>();
    const seenNormalizedByCategory = new Map<string, string[]>();
    const normalizeTitle = (value: string) => value.toLowerCase().replace(/[\s()（）·\-_/]+/gu, "");

    if (searchItems) {
      for (const item of searchItems) {
        const haystack = [item.label, item.categoryLabel, item.description ?? "", ...item.keywords]
          .join(" ")
          .toLowerCase();
        if (!tokens.every((token) => haystack.includes(token))) continue;
        const key = `${item.categoryLabel}::${item.label.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        seenStaticIds.add(item.id);
        const norm = normalizeTitle(item.label);
        if (norm) {
          const list = seenNormalizedByCategory.get(item.categoryLabel) ?? [];
          list.push(norm);
          seenNormalizedByCategory.set(item.categoryLabel, list);
        }
        results.push(item);
      }
    }

    const container = resolvedFlow.current?.querySelector<HTMLElement>(".wa-opt-content");
    if (container && onSelectSearchElement) {
      const candidates = container.querySelectorAll<HTMLElement>(DOM_SEARCH_ITEM_SELECTOR);
      for (const element of candidates) {
        if (results.length >= 12) break;
        if (element.matches(".wa-service-box") && element.closest(".wa-service-disclosure")) {
          continue;
        }
        const cleanText = extractCleanElementText(element);
        if (!cleanText) continue;
        const lowerText = cleanText.toLowerCase();
        if (!tokens.every((token) => lowerText.includes(token))) continue;
        const sectionEl = element.closest<HTMLElement>("[data-settings-section]");
        const sectionId = sectionEl?.dataset.settingsSection;
        if (!sectionId) continue;
        const title = extractItemTitle(element);
        if (!title) continue;
        const categoryLabel = resolveSectionCategoryLabel?.(sectionId) ?? sectionId;
        // Avoid duplicating items already represented by static search registry entries.
        if (
          (element.matches(".wa-server-toggle-field") &&
            seenStaticIds.has("server-trajectory-upload")) ||
          (element.matches("[data-server-config-sync]") && seenStaticIds.has("cloud-sync")) ||
          (element.matches("[data-archive-settings]") && seenStaticIds.has("archive-v5")) ||
          (element.matches(".wa-server-remote-field") && seenStaticIds.has("remote-control")) ||
          (element.matches(".wa-service-box") &&
            !element.matches("[data-server-view]") &&
            element.querySelector(".wa-github-sync-head") !== null &&
            seenStaticIds.has("github-sync"))
        ) {
          continue;
        }
        const key = `${categoryLabel}::${title.toLowerCase()}`;
        if (seen.has(key)) continue;
        const normalizedDomTitle = normalizeTitle(title);
        const existingNormalized = seenNormalizedByCategory.get(categoryLabel) ?? [];
        if (
          normalizedDomTitle.length >= 5 &&
          existingNormalized.some(
            (existing) =>
              existing.length >= 5 &&
              (existing.includes(normalizedDomTitle) || normalizedDomTitle.includes(existing)),
          )
        ) {
          continue;
        }
        seen.add(key);
        if (normalizedDomTitle) {
          existingNormalized.push(normalizedDomTitle);
          seenNormalizedByCategory.set(categoryLabel, existingNormalized);
        }
        const titleLower = title.toLowerCase();
        const matchedInTitle = tokens.every((token) => titleLower.includes(token));
        const snippet = matchedInTitle
          ? undefined
          : extractDescriptionSnippet(element, title, tokens[0] ?? normalizedQuery);
        results.push({
          id: `dom-${sectionId}-${results.length}-${title}`,
          label: title,
          categoryLabel,
          ...(snippet ? { description: snippet } : {}),
          onSelect: () => onSelectSearchElement(sectionId, element),
        });
      }
    }

    return results.slice(0, 12);
  }, [
    normalizedQuery,
    searchItems,
    resolvedFlow,
    onSelectSearchElement,
    resolveSectionCategoryLabel,
  ]);

  const choose = (key: string) => {
    onCategory(key);
    const body = resolvedFlow.current;
    if (body) body.scrollTop = 0;
  };

  const move = (event: React.KeyboardEvent<HTMLElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    if (!NAV_KEYS.includes(event.key as (typeof NAV_KEYS)[number])) return;
    event.preventDefault();
    const count = categories.length;
    const step = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
    const nextIndex =
      event.key === "Home" ? 0 : event.key === "End" ? count - 1 : (index + step + count) % count;
    const next = categories[nextIndex];
    if (!next) return;
    choose(next.key);
    nav.current?.querySelector<HTMLButtonElement>(`[data-category="${next.key}"]`)?.focus();
  };

  return (
    <div className="wa-opt-shell">
      <div className="wa-opt-scroll" ref={resolvedFlow}>
        <div className="wa-opt-body">
          <aside className="wa-opt-aside" aria-label={t("settings.navLabel")}>
            <div className="wa-opt-aside-inner">
              {searchItems && searchItems.length > 0 ? (
                <div className="wa-opt-search">
                  <div className="wa-opt-search-input-wrap">
                    <Search size={14} className="wa-opt-search-icon" aria-hidden="true" />
                    <input
                      type="search"
                      className="wa-opt-search-input"
                      aria-label={t("settings.searchLabel")}
                      placeholder={t("settings.searchPlaceholder")}
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape" && searchQuery) {
                          event.preventDefault();
                          event.stopPropagation();
                          setSearchQuery("");
                        } else if (event.key === "Enter" && matchedSearchItems.length > 0) {
                          event.preventDefault();
                          matchedSearchItems[0]?.onSelect();
                          setSearchQuery("");
                        }
                      }}
                    />
                    {searchQuery ? (
                      <button
                        type="button"
                        className="wa-opt-search-clear"
                        aria-label={t("settings.searchClear")}
                        onClick={() => setSearchQuery("")}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                  {normalizedQuery ? (
                    <section
                      className="wa-opt-search-results"
                      aria-label={t("settings.searchLabel")}
                    >
                      {matchedSearchItems.length > 0 ? (
                        matchedSearchItems.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className="wa-opt-search-item"
                            onClick={() => {
                              item.onSelect();
                              setSearchQuery("");
                            }}
                          >
                            <span>{item.label}</span>
                            {item.description ? <small>{item.description}</small> : null}
                            <small>{item.categoryLabel}</small>
                          </button>
                        ))
                      ) : (
                        <p className="wa-opt-search-empty">{t("settings.searchEmpty")}</p>
                      )}
                    </section>
                  ) : null}
                </div>
              ) : null}
              <nav className="wa-opt-nav" aria-label={t("settings.categoriesLabel")} ref={nav}>
                {categories.map((item, index) => (
                  <button
                    key={item.key}
                    type="button"
                    className="wa-opt-nav-item"
                    data-category={item.key}
                    aria-current={category === item.key ? "true" : undefined}
                    tabIndex={category === item.key ? 0 : -1}
                    onClick={() => choose(item.key)}
                    onKeyDown={(event) => move(event, index)}
                  >
                    <span className="wa-opt-nav-icon" aria-hidden="true">
                      {item.icon}
                    </span>
                    <span>{item.label}</span>
                  </button>
                ))}
              </nav>
              {summary && summary.length > 0 ? (
                <section className="wa-opt-summary" aria-label={t("settings.summaryTitle")}>
                  <h2 className="wa-opt-summary-title">{t("settings.summaryTitle")}</h2>
                  <dl className="wa-opt-summary-list">
                    {summary.map((row) => {
                      const content = (
                        <>
                          <dt className="wa-opt-summary-label">{row.label}</dt>
                          <dd
                            className="wa-opt-summary-value"
                            data-tone={row.tone ?? "neutral"}
                            data-mono={row.mono === true ? "true" : undefined}
                            title={row.title}
                          >
                            {row.value}
                          </dd>
                        </>
                      );
                      return row.onClick ? (
                        <button
                          key={row.label}
                          type="button"
                          className="wa-opt-summary-row is-interactive"
                          onClick={row.onClick}
                        >
                          {content}
                        </button>
                      ) : (
                        <div key={row.label} className="wa-opt-summary-row">
                          {content}
                        </div>
                      );
                    })}
                  </dl>
                </section>
              ) : null}
            </div>
          </aside>
          <div className="wa-opt-main">
            <header className="wa-opt-page-head">
              <h1>{title}</h1>
              {description ? <p>{description}</p> : null}
            </header>
            {showAdvancedControl && onAdvanced ? (
              <div className="wa-opt-advanced">
                <label className="wa-opt-advanced-control">
                  <input
                    type="checkbox"
                    aria-label={t("settings.showAdvanced")}
                    checked={showAdvanced}
                    onChange={(event) => onAdvanced(event.currentTarget.checked)}
                  />
                  <span>
                    {advancedCount > 0
                      ? t("settings.showAdvancedWithCount", { count: advancedCount })
                      : t("settings.showAdvanced")}
                  </span>
                </label>
              </div>
            ) : null}
            <div className="wa-opt-content">{children}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
