import { ArrowLeft } from "lucide-react";
import { type ReactNode, type RefObject, useRef } from "react";
import "./sidepanel-settings-r11.css";

/**
 * Four-tab configuration model used by the native side panel. The labels are the
 * user-facing names; the keys stay stable so `SettingsView` can keep addressing
 * its sections by the same category ids.
 */
export const settingsCategories = [
  ["model", "模型与接口"],
  ["agent", "Agent 安全"],
  ["extensions", "快捷指令"],
  ["services", "自动化通用"],
] as const;

type SettingsCategory = (typeof settingsCategories)[number][0];

/**
 * `SettingsView` still owns a finer taxonomy (overview / interaction / tasks …)
 * because the options page keeps a full navigation. The side panel folds those
 * extra sections into the closest of its four tabs so both surfaces can share
 * one `category` prop without duplicating state.
 */
const categoryAliases: Record<string, SettingsCategory> = {
  overview: "model",
  interaction: "services",
  tasks: "services",
};

const categoryFor = (category: string): SettingsCategory =>
  (settingsCategories.find(([key]) => key === category)?.[0] ??
    categoryAliases[category] ??
    "model") as SettingsCategory;

/**
 * Every visible tab has real advanced fields — `services` folds in the tasks,
 * services and Chrome-native sections — so all four keep the disclosure.
 */
const advancedCategories = new Set<string>(["model", "agent", "extensions", "services"]);

const NAVIGATION_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];

export function SidePanelSettingsLayout(props: {
  children: ReactNode;
  flow: RefObject<HTMLDivElement | null>;
  category: string;
  onCategory(value: string): void;
  showAdvanced: boolean;
  onAdvanced(value: boolean): void;
  onOpenFullSettings?: (() => unknown) | undefined;
  onBackToWorkbench?: (() => void) | undefined;
  onError(message: string): void;
  saveStatus: ReactNode;
  /** Build version rendered next to the heading; hidden when absent. */
  version?: string | undefined;
  /** Current default model, mirrored in the footer status line. */
  activeModel?: string | undefined;
}) {
  const {
    children,
    category,
    onCategory,
    showAdvanced,
    onAdvanced,
    onOpenFullSettings,
    onBackToWorkbench,
    onError,
    saveStatus,
    version,
    activeModel,
  } = props;
  const body = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLElement>(null);
  const activeTab = categoryFor(category);

  const chooseCategory = (next: string) => {
    onCategory(next);
    if (body.current) body.current.scrollTop = 0;
  };

  return (
    <div className="wa-set-layout wa-set-redesign">
      <div className="wa-set-top wa-settings-discovery">
        <div className="wa-set-top-inner">
          <div className="wa-set-topbar">
            {onBackToWorkbench ? (
              <button className="wa-set-back-workbench" type="button" onClick={onBackToWorkbench}>
                <ArrowLeft size={14} aria-hidden="true" />
                <span>返回工作台</span>
              </button>
            ) : (
              <span className="wa-set-topbar-spacer" aria-hidden="true" />
            )}
            <div className="wa-set-heading-actions">
              {saveStatus}
              {onOpenFullSettings ? (
                <button
                  className="wa-set-open-full"
                  type="button"
                  aria-label="在新标签页打开完整设置"
                  onClick={() => {
                    void Promise.resolve()
                      .then(onOpenFullSettings)
                      .catch(() => onError("无法打开完整设置，请重试"));
                  }}
                >
                  <span>完整设置</span>
                  <span aria-hidden="true">↗</span>
                </button>
              ) : null}
            </div>
          </div>
          <div className="wa-set-heading-row">
            <h1>快捷配置</h1>
            <div className="wa-set-heading-meta">
              {advancedCategories.has(category) ? (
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
              {version ? <span className="wa-set-version">v{version}</span> : null}
            </div>
          </div>
          <nav className="wa-set-tabs wa-settings-category-nav" aria-label="设置分类" ref={tabs}>
            {settingsCategories.map(([key, label], index) => (
              <button
                key={key}
                data-category={key}
                type="button"
                aria-current={activeTab === key ? "page" : undefined}
                tabIndex={activeTab === key ? 0 : -1}
                onClick={() => chooseCategory(key)}
                onKeyDown={(event) => {
                  if (
                    event.altKey ||
                    event.ctrlKey ||
                    event.metaKey ||
                    event.nativeEvent.isComposing
                  )
                    return;
                  if (!NAVIGATION_KEYS.includes(event.key)) return;
                  event.preventDefault();
                  const offset = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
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
        </div>
      </div>
      <div className="wa-set-scroll" ref={body}>
        <div className="wa-set-body">{children}</div>
      </div>
      <footer className="wa-set-footer">
        <span className="wa-set-footer-sync">Sync: chrome.storage.local</span>
        {activeModel ? <span className="wa-set-footer-model">{activeModel}</span> : null}
      </footer>
    </div>
  );
}
