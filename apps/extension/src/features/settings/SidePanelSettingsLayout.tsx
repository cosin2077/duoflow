import { ArrowLeft } from "lucide-react";
import { type ReactNode, type RefObject, useRef } from "react";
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
  } = props;
  const body = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLElement>(null);
  const categoryLabel = settingsCategories.find(([key]) => key === category)?.[1] ?? "设置";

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
          <div className="wa-set-context">
            <span className="wa-set-context-description">{categoryDescriptions[category]}</span>
          </div>
        </div>
      </div>
      <div className="wa-set-scroll" ref={body}>
        <div className="wa-set-body">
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
