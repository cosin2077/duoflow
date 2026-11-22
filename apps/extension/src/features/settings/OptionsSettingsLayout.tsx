import { type ReactNode, type RefObject, useRef } from "react";

/** Options 参考稿外壳：顶栏在 SettingsHeader 内，这里负责左侧导航 + 摘要卡 + 内容列。 */
export type OptionsSettingsCategory = {
  /** 内部 key，与 SettingsView 的 activeCategory 一致。 */
  key: string;
  /** 导航显示名。 */
  label: string;
  /** 16px 图标（lucide 组件），容器统一 aria-hidden。 */
  icon: ReactNode;
};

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
  showAdvanced?: boolean;
  onAdvanced?(value: boolean): void;
  showAdvancedControl?: boolean;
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
    showAdvanced = false,
    onAdvanced,
    showAdvancedControl = false,
    flowRef,
    children,
  } = props;
  const scroll = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  const resolvedFlow = flowRef ?? scroll;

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
          <aside className="wa-opt-aside" aria-label="设置导航">
            <div className="wa-opt-aside-inner">
              <nav className="wa-opt-nav" aria-label="设置分类" ref={nav}>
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
                <section className="wa-opt-summary" aria-label="当前激活配置摘要">
                  <h2 className="wa-opt-summary-title">当前激活配置摘要</h2>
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
                    aria-label="显示高级选项"
                    checked={showAdvanced}
                    onChange={(event) => onAdvanced(event.currentTarget.checked)}
                  />
                  <span>显示高级选项</span>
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
