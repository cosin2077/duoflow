import { PRODUCT_NAME } from "@duoflow/brand";
import { useEffect, useState } from "react";

import { findActiveProvider } from "../../src/features/settings/model";
import { chromeSettingsSource } from "../../src/features/settings/source";
import { chromeExtensionSource } from "../../src/features/shell/source";
import { useI18n } from "../../src/platform/i18n/I18nContext";
import { chromeSidePanelIntentSource } from "../../src/platform/side-panel-intent";
import { ModelSetupCard } from "./ModelSetupCard";

export function WelcomeApp() {
  const { t } = useI18n();
  useEffect(() => {
    document.title = t("pageTitle.welcome", { product: PRODUCT_NAME });
  }, [t]);
  const exampleTasks = [
    {
      title: t("welcome.task1Title"),
      badge: t("welcome.task1Badge"),
      description: t("welcome.task1Desc"),
      prompt: t("welcome.task1Prompt"),
    },
    {
      title: t("welcome.task2Title"),
      badge: t("welcome.task2Badge"),
      description: t("welcome.task2Desc"),
      prompt: t("welcome.task2Prompt"),
    },
    {
      title: t("welcome.task3Title"),
      badge: t("welcome.task3Badge"),
      description: t("welcome.task3Desc"),
      prompt: t("welcome.task3Prompt"),
    },
    {
      title: t("welcome.task4Title"),
      badge: t("welcome.task4Badge"),
      description: t("welcome.task4Desc"),
      prompt: t("welcome.task4Prompt"),
    },
    {
      title: t("welcome.task5Title"),
      badge: t("welcome.task5Badge"),
      description: t("welcome.task5Desc"),
      prompt: t("welcome.task5Prompt"),
    },
  ];
  const [providerConfigured, setProviderConfigured] = useState<boolean>();
  const [copied, setCopied] = useState<number>();
  const [sidebarError, setSidebarError] = useState<string>();
  const [settingsError, setSettingsError] = useState(false);

  useEffect(() => {
    let active = true;
    let receivedUpdate = false;
    const unsubscribe = chromeSettingsSource.subscribe?.((settings) => {
      receivedUpdate = true;
      setProviderConfigured(Boolean(findActiveProvider(settings)));
    });
    void chromeSettingsSource
      .load()
      .then((settings) => {
        if (active && !receivedUpdate) setProviderConfigured(Boolean(findActiveProvider(settings)));
      })
      .catch(() => {
        if (active && !receivedUpdate) setProviderConfigured(false);
      });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  const runExample = async (index: number) => {
    const prompt = exampleTasks[index]?.prompt;
    if (prompt === undefined) return;
    let copiedPrompt = false;
    try {
      await navigator.clipboard.writeText(prompt);
      copiedPrompt = true;
    } catch {
      // 剪贴板不可用时仍然尝试打开目标网页与侧栏。
    }
    try {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const normalTab = tabs.find((tab) => tab.url?.startsWith("http"));
      const targetTab =
        normalTab?.id !== undefined
          ? normalTab
          : await chrome.tabs.create({ url: "https://example.com", active: true });
      if (targetTab.id === undefined) {
        setSidebarError(t("welcome.sidebarError"));
        return;
      }
      await chromeSidePanelIntentSource
        .write({
          view: "chat",
          action: "compose_context",
          intentId: crypto.randomUUID(),
          createdAt: Date.now(),
          sourceTabId: targetTab.id,
          ...(targetTab.url ? { sourceUrl: targetTab.url } : {}),
          ...(targetTab.title ? { sourceTitle: targetTab.title } : {}),
          context: { kind: "page", presetPrompt: prompt },
        })
        .catch(() => undefined);
      if (normalTab?.id !== undefined) {
        await chrome.tabs.update(targetTab.id, { active: true });
      }
      await chrome.sidePanel.open({ tabId: targetTab.id });
      setCopied(index);
      setSidebarError(undefined);
    } catch {
      if (copiedPrompt) setCopied(index);
      setSidebarError(t("welcome.sidebarError"));
    }
  };

  return (
    <main className="wa-welcome">
      <header className="wa-welcome-hero">
        <img src={chrome.runtime.getURL("icons/duoflow-logo.png")} alt="" width={72} height={72} />
        <div>
          <h1>{PRODUCT_NAME}</h1>
          <p>{t("welcome.heroDesc")}</p>
        </div>
        <button type="button" className="wa-welcome-quiet" onClick={() => window.close()}>
          {t("welcome.start")}
        </button>
      </header>

      <ModelSetupCard providerConfigured={providerConfigured} />

      <section className="wa-welcome-card">
        <h2>{t("welcome.step2Title")}</h2>
        <div
          className={`wa-welcome-tasks${providerConfigured === false ? " is-pending-setup" : ""}`}
        >
          {exampleTasks.map((task, index) => (
            <article key={task.title} className="wa-welcome-task">
              <div className="wa-welcome-task-head">
                <h3>{task.title}</h3>
                <span className="wa-welcome-badge">{task.badge}</span>
              </div>
              <p>{task.description}</p>
              <button type="button" onClick={() => void runExample(index)}>
                {copied === index ? t("welcome.copiedOpened") : t("welcome.copyAndOpen")}
              </button>
            </article>
          ))}
        </div>
        <p className="wa-welcome-note">{t("welcome.step2Note")}</p>
        {sidebarError ? <p role="alert">{sidebarError}</p> : null}
      </section>

      <section className="wa-welcome-card">
        <h2>{t("welcome.step3Title")}</h2>
        <p>{t("welcome.step3Desc")}</p>
      </section>

      <footer>
        <button
          type="button"
          className="wa-welcome-quiet"
          onClick={() => {
            setSettingsError(false);
            void chromeExtensionSource.openSettings().catch(() => setSettingsError(true));
          }}
        >
          {t("welcome.openFullSettings")}
        </button>
        {settingsError ? <p role="alert">{t("welcome.openSettingsError")}</p> : null}
      </footer>
    </main>
  );
}
