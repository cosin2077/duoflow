import { PRODUCT_NAME } from "@duoflow/brand";
import type { SettingsSnapshot } from "@duoflow/contracts";
import { useCallback, useEffect, useState } from "react";

import { findActiveProvider } from "../../src/features/settings/model";
import {
  buildRecommendedPermissions,
  missingRecommendedPermissions,
  openExtensionDetailsPage,
} from "../../src/features/settings/permission-state";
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
  const [settingsSnapshot, setSettingsSnapshot] = useState<SettingsSnapshot>();
  const [providerConfigured, setProviderConfigured] = useState<boolean>();
  const [userScriptsAvailable, setUserScriptsAvailable] = useState<boolean>();
  const [enablingRecommended, setEnablingRecommended] = useState(false);
  const [unlockError, setUnlockError] = useState<string>();
  const [copied, setCopied] = useState<number>();
  const [sidebarError, setSidebarError] = useState<string>();
  const [needsModelPrompt, setNeedsModelPrompt] = useState(false);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [settingsError, setSettingsError] = useState(false);

  const checkUserScriptsAvailability = useCallback(async () => {
    if (!chromeSettingsSource.loadPermissionAvailability) {
      setUserScriptsAvailable(undefined);
      return;
    }
    try {
      const availability = await chromeSettingsSource.loadPermissionAvailability();
      setUserScriptsAvailable(availability.enhancedControl.available);
    } catch {
      setUserScriptsAvailable(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let receivedUpdate = false;
    const applySettings = (settings: SettingsSnapshot) => {
      setSettingsSnapshot(settings);
      setProviderConfigured(Boolean(findActiveProvider(settings)));
    };
    const unsubscribe = chromeSettingsSource.subscribe?.((settings) => {
      receivedUpdate = true;
      applySettings(settings);
    });
    void chromeSettingsSource
      .load()
      .then((settings) => {
        if (active && !receivedUpdate) applySettings(settings);
      })
      .catch(() => {
        if (active && !receivedUpdate) setProviderConfigured(false);
      });
    void checkUserScriptsAvailability();
    const onFocus = () => {
      void checkUserScriptsAvailability();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void checkUserScriptsAvailability();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      unsubscribe?.();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [checkUserScriptsAvailability]);

  const missingRecommended = settingsSnapshot
    ? missingRecommendedPermissions(settingsSnapshot.permissions, userScriptsAvailable === true)
    : [];
  const searchConfigured = Boolean(settingsSnapshot?.services?.search?.apiKey?.trim());
  const cognitiveMemoryEnabled = settingsSnapshot?.agent?.reasoningBankEnabled !== false;

  const handleOpenExtensionDetails = async () => {
    setUnlockError(undefined);
    const opened = await openExtensionDetailsPage();
    if (!opened) {
      setUnlockError(t("welcome.unlockOpenDetailsError"));
    }
  };

  const handleEnableRecommended = async () => {
    if (!settingsSnapshot || enablingRecommended) return;
    setUnlockError(undefined);
    setEnablingRecommended(true);
    try {
      const nextPermissions = buildRecommendedPermissions(
        settingsSnapshot.permissions,
        userScriptsAvailable === true,
      );
      const saved = await chromeSettingsSource.savePermissions(nextPermissions);
      setSettingsSnapshot(saved);
    } catch {
      setUnlockError(t("welcome.unlockEnableError"));
    } finally {
      setEnablingRecommended(false);
    }
  };

  const runExample = async (index: number) => {
    const prompt = exampleTasks[index]?.prompt;
    if (prompt === undefined) return;
    let configured = providerConfigured;
    if (configured === undefined) {
      const loaded = await chromeSettingsSource.load().catch(() => undefined);
      configured = Boolean(loaded && findActiveProvider(loaded));
      setProviderConfigured(configured);
    }
    if (!configured) {
      setNeedsModelPrompt(true);
      setSidebarError(t("welcome.connectFirstHint"));
      const connectBtn = document.querySelector<HTMLButtonElement>(
        ".wa-welcome-card .wa-welcome-primary",
      );
      connectBtn?.scrollIntoView({ behavior: "smooth", block: "center" });
      connectBtn?.focus();
      return;
    }
    setNeedsModelPrompt(false);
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

  const optionalPendingCount =
    (userScriptsAvailable === false ? 1 : 0) +
    (missingRecommended.length > 0 ? 1 : 0) +
    (!searchConfigured ? 1 : 0);

  return (
    <main className="wa-welcome">
      <header className="wa-welcome-hero">
        <img src={chrome.runtime.getURL("icons/duoflow-logo.png")} alt="" width={72} height={72} />
        <div>
          <h1>{PRODUCT_NAME}</h1>
          <p>{t("welcome.heroDesc")}</p>
        </div>
        <button
          type="button"
          className={providerConfigured ? "wa-welcome-primary" : "wa-welcome-quiet"}
          onClick={() => {
            if (!providerConfigured) {
              setSettingsError(false);
              void chromeExtensionSource.openSettings().catch(() => setSettingsError(true));
              return;
            }
            window.close();
          }}
        >
          {t("welcome.start")}
        </button>
      </header>

      <ModelSetupCard providerConfigured={providerConfigured} />

      <details
        className="wa-welcome-card wa-welcome-unlock"
        open={unlockOpen}
        onToggle={(event) => setUnlockOpen(event.currentTarget.open)}
      >
        <summary className="wa-welcome-unlock-summary">
          <span className="wa-welcome-unlock-summary-copy">
            <strong id="wa-welcome-unlock-h">{t("welcome.unlockTitle")}</strong>
            <span className="wa-welcome-status">
              {unlockOpen
                ? t("welcome.unlockCollapseHint")
                : optionalPendingCount > 0
                  ? t("welcome.unlockToggleHint", { count: optionalPendingCount })
                  : t("welcome.unlockAllReady")}
            </span>
          </span>
        </summary>
        <div className="wa-welcome-unlock-body">
          <p>{t("welcome.unlockDesc")}</p>
          <ul className="wa-welcome-checklist">
            <li
              className={`wa-welcome-check-item${userScriptsAvailable === true ? " is-ready" : ""}`}
            >
              <div className="wa-welcome-check-copy">
                <div className="wa-welcome-check-head">
                  <h3>{t("welcome.unlockUserScriptsTitle")}</h3>
                  <span
                    className={`wa-welcome-status${userScriptsAvailable === true ? " is-ready" : ""}`}
                  >
                    {userScriptsAvailable === true
                      ? t("welcome.unlockStatusReady")
                      : t("welcome.unlockStatusOptional")}
                  </span>
                </div>
                <p>
                  {userScriptsAvailable === true
                    ? t("welcome.unlockUserScriptsReady")
                    : userScriptsAvailable === false
                      ? t("welcome.unlockUserScriptsMissing")
                      : t("welcome.unlockUserScriptsChecking")}
                </p>
              </div>
              {userScriptsAvailable !== true ? (
                <div className="wa-welcome-check-actions">
                  <button
                    type="button"
                    className="wa-welcome-quiet"
                    onClick={() => void handleOpenExtensionDetails()}
                  >
                    {t("welcome.unlockOpenDetails")}
                  </button>
                  <button
                    type="button"
                    className="wa-welcome-quiet"
                    onClick={() => void checkUserScriptsAvailability()}
                  >
                    {t("welcome.unlockRecheck")}
                  </button>
                </div>
              ) : null}
            </li>

            <li
              className={`wa-welcome-check-item${missingRecommended.length === 0 && settingsSnapshot ? " is-ready" : ""}`}
            >
              <div className="wa-welcome-check-copy">
                <div className="wa-welcome-check-head">
                  <h3>{t("welcome.unlockPermsTitle")}</h3>
                  <span
                    className={`wa-welcome-status${missingRecommended.length === 0 && settingsSnapshot ? " is-ready" : " is-pending"}`}
                  >
                    {missingRecommended.length === 0 && settingsSnapshot
                      ? t("welcome.unlockStatusReady")
                      : t("welcome.unlockStatusPending")}
                  </span>
                </div>
                <p>
                  {missingRecommended.length === 0 && settingsSnapshot
                    ? t("welcome.unlockPermsReady")
                    : t("welcome.unlockPermsPartial")}
                </p>
              </div>
              {missingRecommended.length > 0 ? (
                <div className="wa-welcome-check-actions">
                  <button
                    type="button"
                    className="wa-welcome-quiet"
                    disabled={enablingRecommended}
                    onClick={() => void handleEnableRecommended()}
                  >
                    {enablingRecommended
                      ? t("welcome.unlockEnabling")
                      : t("welcome.unlockEnableAll")}
                  </button>
                </div>
              ) : null}
            </li>

            <li className={`wa-welcome-check-item${cognitiveMemoryEnabled ? " is-ready" : ""}`}>
              <div className="wa-welcome-check-copy">
                <div className="wa-welcome-check-head">
                  <h3>{t("welcome.unlockMemoryTitle")}</h3>
                  <span className={`wa-welcome-status${cognitiveMemoryEnabled ? " is-ready" : ""}`}>
                    {cognitiveMemoryEnabled
                      ? t("welcome.unlockStatusReady")
                      : t("welcome.unlockStatusOptional")}
                  </span>
                </div>
                <p>
                  {cognitiveMemoryEnabled
                    ? t("welcome.unlockMemoryReady")
                    : t("welcome.unlockMemoryDisabled")}
                </p>
              </div>
              <div className="wa-welcome-check-actions">
                <button
                  type="button"
                  className="wa-welcome-quiet"
                  onClick={() => {
                    setSettingsError(false);
                    void chromeExtensionSource
                      .openSettings({ focus: "memory" })
                      .catch(() => setSettingsError(true));
                  }}
                >
                  {t("welcome.unlockMemoryManage")}
                </button>
              </div>
            </li>

            <li className={`wa-welcome-check-item${searchConfigured ? " is-ready" : ""}`}>
              <div className="wa-welcome-check-copy">
                <div className="wa-welcome-check-head">
                  <h3>{t("welcome.unlockSearchTitle")}</h3>
                  <span className={`wa-welcome-status${searchConfigured ? " is-ready" : ""}`}>
                    {searchConfigured
                      ? t("welcome.unlockStatusReady")
                      : t("welcome.unlockStatusOptional")}
                  </span>
                </div>
                <p>
                  {searchConfigured
                    ? t("welcome.unlockSearchReady")
                    : t("welcome.unlockSearchMissing")}
                </p>
              </div>
              {!searchConfigured ? (
                <div className="wa-welcome-check-actions">
                  <button
                    type="button"
                    className="wa-welcome-quiet"
                    onClick={() => {
                      setSettingsError(false);
                      void chromeExtensionSource
                        .openSettings({ focus: "search" })
                        .catch(() => setSettingsError(true));
                    }}
                  >
                    {t("welcome.unlockConfigSearch")}
                  </button>
                </div>
              ) : null}
            </li>
          </ul>
          <p className="wa-welcome-note">{t("welcome.unlockFileUrlsNote")}</p>
          {unlockError ? <p role="alert">{unlockError}</p> : null}
        </div>
      </details>

      <section className="wa-welcome-card">
        <h2>{t("welcome.step2Title")}</h2>
        <div
          className={`wa-welcome-tasks${providerConfigured === false ? " is-pending-setup" : ""}`}
        >
          {exampleTasks.map((task, index) => {
            const permsReady = missingRecommended.length === 0 && Boolean(settingsSnapshot);
            const displayBadge =
              providerConfigured === false
                ? t("welcome.badgeNeedsModel")
                : (index === 0 || index === 2) && permsReady && userScriptsAvailable !== false
                  ? t("welcome.unlockStatusReady")
                  : index === 3 && searchConfigured
                    ? t("welcome.unlockStatusReady")
                    : task.badge;
            return (
              <article key={task.title} className="wa-welcome-task">
                <div className="wa-welcome-task-head">
                  <h3>{task.title}</h3>
                  <span className="wa-welcome-badge">{displayBadge}</span>
                </div>
                <p>{task.description}</p>
                <button type="button" onClick={() => void runExample(index)}>
                  {copied === index ? t("welcome.copiedOpened") : t("welcome.copyAndOpen")}
                </button>
              </article>
            );
          })}
        </div>
        <p className="wa-welcome-note">{t("welcome.step2Note")}</p>
        {sidebarError ? (
          <div className="wa-welcome-inline-hint" role="alert">
            <span>{sidebarError}</span>
            {needsModelPrompt ? (
              <button
                type="button"
                className="wa-welcome-quiet"
                onClick={() => {
                  setSettingsError(false);
                  void chromeExtensionSource
                    .openSettings({ focus: "model" })
                    .catch(() => setSettingsError(true));
                }}
              >
                {t("welcome.connectNowAction")}
              </button>
            ) : null}
          </div>
        ) : null}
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
