import type { StaticMessageKey } from "@duoflow/i18n";
import { ArrowLeft, ArrowUp, Sparkles } from "lucide-react";
import { type ReactNode, type RefObject, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

/**
 * Four-tab configuration model used by the native side panel. The labels are the
 * user-facing names; the keys stay stable so `SettingsView` can keep addressing
 * its sections by the same category ids.
 */
export const settingsCategories = [
  ["model", "settings.sidepanel.tabModel"],
  ["agent", "settings.sidepanel.tabAgent"],
  ["extensions", "settings.sidepanel.tabExtensions"],
  ["services", "settings.sidepanel.tabServices"],
] as const;

type SettingsCategory = (typeof settingsCategories)[number][0];

const categoryLabelKeys: Record<SettingsCategory, StaticMessageKey> = {
  model: "settings.sidepanel.tabModel",
  agent: "settings.sidepanel.tabAgent",
  extensions: "settings.sidepanel.tabExtensions",
  services: "settings.sidepanel.tabServices",
};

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

const NAVIGATION_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];

export function SidePanelSettingsLayout(props: {
  children: ReactNode;
  flow: RefObject<HTMLDivElement | null>;
  category: string;
  onCategory(value: string): void;
  onOpenFullSettings?: (() => unknown) | undefined;
  onBackToWorkbench?: (() => void) | undefined;
  onAskAgentConfig?: ((prompt: string) => void) | undefined;
  onError(message: string): void;
  saveStatus: ReactNode;
  /** Build version rendered in the footer status line; hidden when absent. */
  version?: string | undefined;
}) {
  const {
    children,
    flow,
    category,
    onCategory,
    onOpenFullSettings,
    onBackToWorkbench,
    onAskAgentConfig,
    onError,
    saveStatus,
    version,
  } = props;
  const { t } = useI18n();
  const body = useRef<HTMLDivElement>(null);
  const resolvedBody = flow ?? body;
  const tabs = useRef<HTMLElement>(null);
  const aiDockRef = useRef<HTMLDivElement>(null);
  const [aiDraft, setAiDraft] = useState("");
  const [aiExpanded, setAiExpanded] = useState(false);
  const activeTab = categoryFor(category);

  const chooseCategory = (next: string) => {
    onCategory(next);
    if (resolvedBody.current) resolvedBody.current.scrollTop = 0;
  };

  const submitAiConfig = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || !onAskAgentConfig) return;
    setAiDraft("");
    setAiExpanded(false);
    onAskAgentConfig(trimmed);
  };

  const aiChips: ReadonlyArray<{ label: string; prompt: string }> = [
    { label: t("settings.quick.aiChipUsage"), prompt: t("settings.quick.aiChipUsagePrompt") },
    { label: t("settings.quick.aiChipInspect"), prompt: t("settings.quick.aiChipInspectPrompt") },
    { label: t("settings.quick.aiChipUndo"), prompt: t("settings.quick.aiChipUndoPrompt") },
  ];

  const aiActive = aiExpanded || aiDraft.trim().length > 0;

  return (
    <div className="wa-set-layout wa-set-redesign">
      <div className="wa-set-top wa-settings-discovery">
        <div className="wa-set-top-inner">
          <div className="wa-set-topbar">
            {onBackToWorkbench ? (
              <button className="wa-set-back-workbench" type="button" onClick={onBackToWorkbench}>
                <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
                <span>{t("settings.sidepanel.backWorkbench")}</span>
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
                  aria-label={t("settings.sidepanel.openFullAria")}
                  onClick={() => {
                    void Promise.resolve()
                      .then(onOpenFullSettings)
                      .catch(() => onError(t("settings.sidepanel.openFullError")));
                  }}
                >
                  <span>{t("settings.sidepanel.openFull")}</span>
                  <span aria-hidden="true">↗</span>
                </button>
              ) : null}
            </div>
          </div>
          <div className="wa-set-heading-row">
            <h1>{t("settings.sidepanel.title")}</h1>
          </div>
          <nav
            className="wa-set-tabs wa-settings-category-nav"
            aria-label={t("settings.categoriesLabel")}
            ref={tabs}
          >
            {settingsCategories.map(([key], index) => (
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
                {t(categoryLabelKeys[key])}
              </button>
            ))}
          </nav>
        </div>
      </div>
      <div className="wa-set-scroll" ref={resolvedBody}>
        <div className="wa-set-body">{children}</div>
      </div>
      {onAskAgentConfig ? (
        <div
          ref={aiDockRef}
          className={`wa-ai-config-dock${aiActive ? " is-expanded" : ""}`}
          onFocusCapture={() => setAiExpanded(true)}
          onBlurCapture={(event) => {
            const nextFocused = event.relatedTarget as Node | null;
            if (nextFocused && aiDockRef.current?.contains(nextFocused)) return;
            if (!aiDraft.trim()) setAiExpanded(false);
          }}
        >
          <div className="wa-ai-config-tray" aria-hidden={!aiActive}>
            <div className="wa-ai-config-tray-inner">
              <div className="wa-ai-config-chips">
                {aiChips.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    className="wa-ai-config-chip"
                    tabIndex={aiActive ? 0 : -1}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => submitAiConfig(chip.prompt)}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
              <span className="wa-ai-config-hint">{t("settings.quick.aiRollbackHint")}</span>
            </div>
          </div>
          <div className="wa-ai-config-pill">
            <Sparkles
              size={14}
              strokeWidth={2}
              aria-hidden="true"
              className="wa-ai-config-sparkle"
            />
            <input
              type="text"
              className="wa-ai-config-input"
              value={aiDraft}
              placeholder={t("settings.quick.aiPlaceholder")}
              aria-label={t("settings.quick.aiPlaceholder")}
              onChange={(event) => setAiDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  submitAiConfig(aiDraft);
                } else if (event.key === "Escape") {
                  setAiDraft("");
                  setAiExpanded(false);
                  event.currentTarget.blur();
                }
              }}
            />
            <button
              type="button"
              className={`wa-ai-config-send${aiDraft.trim() ? " is-ready" : ""}`}
              aria-label={t("settings.quick.aiSendAria")}
              disabled={!aiDraft.trim()}
              onClick={() => submitAiConfig(aiDraft)}
            >
              <ArrowUp size={13} strokeWidth={2.4} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}
      <footer className="wa-set-footer">
        <span className="wa-set-footer-sync">{t("settings.sidepanel.footerSync")}</span>
        {version ? <span className="wa-set-version">v{version}</span> : null}
      </footer>
    </div>
  );
}
