import { type SettingsSnapshot, SettingsSnapshotSchema } from "@web-assist/contracts";
import { CloudCog, Save, Server } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type RuntimeTaskSource, RuntimeTasksView } from "../runtime/RuntimeTasksView";
import { chromeRuntimeTaskSource } from "../runtime/source";
import type { ServerSource } from "../server/source";
import { CompanionView } from "./CompanionView";
import { ConfigurationStatus } from "./ConfigurationStatus";
import { DataSettingsView } from "./DataSettingsView";
import { DriveView } from "./DriveView";
import { ExtensionsView } from "./ExtensionsView";
import { extensionVersion, findActiveProvider } from "./model";
import { PermissionsView } from "./PermissionsView";
import { ProviderForm } from "./ProviderForm";
import { SearchSettingsView } from "./SearchSettingsView";
import { ServerView } from "./ServerView";
import { SettingsHeader } from "./SettingsHeader";
import { ShortcutsView } from "./ShortcutsView";
import { chromeSettingsSource, type SettingsSource } from "./source";

const emptySettings = SettingsSnapshotSchema.parse({
  providers: { profiles: [] },
  enhancedControl: { enabled: false },
});

type SaveState = "idle" | "saving" | "saved" | "error";

export function SettingsView({
  settingsSource = chromeSettingsSource,
  serverSource,
  runtimeTaskSource = chromeRuntimeTaskSource,
  surface = "options",
  onClose,
}: {
  settingsSource?: SettingsSource;
  serverSource?: ServerSource;
  runtimeTaskSource?: RuntimeTaskSource;
  surface?: "options" | "sidepanel";
  onClose?: () => void;
}) {
  const [settings, setSettings] = useState<SettingsSnapshot>(emptySettings);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [error, setError] = useState<string>();
  const [siteKey, setSiteKey] = useState<string>();
  const [companionOpen, setCompanionOpen] = useState(false);
  const saveSequence = useRef(0);

  useEffect(() => {
    let active = true;
    void settingsSource
      .load()
      .then((loaded) => {
        if (active) setSettings(loaded);
      })
      .catch(() => {
        if (active) setError("无法读取设置，请重新加载扩展");
      });
    void settingsSource
      .loadContext()
      .then((context) => {
        if (active) setSiteKey(context.siteKey);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [settingsSource]);
  useEffect(() => {
    if (settings.services.companion.enabled) setCompanionOpen(true);
  }, [settings.services.companion.enabled]);

  const save = (optimistic: SettingsSnapshot, operation: Promise<SettingsSnapshot>) => {
    const previous = settings;
    const sequence = ++saveSequence.current;
    setSettings(optimistic);
    setSaveState("saving");
    setError(undefined);
    void operation
      .then(() => {
        if (sequence !== saveSequence.current) return;
        setSaveState("saved");
      })
      .catch((cause: unknown) => {
        if (sequence !== saveSequence.current) return;
        setSettings(previous);
        setSaveState("error");
        setError(cause instanceof Error ? cause.message : "设置保存失败");
      });
  };

  const saveRunJs = (enabled: boolean) => {
    const previous = settings;
    const capabilities = { ...settings.capabilities, runJsEnabled: enabled };
    const enhancedControl = enabled
      ? { enabled: true as const, acknowledgedAt: Date.now() }
      : {
          enabled: false as const,
          ...(settings.enhancedControl.acknowledgedAt === undefined
            ? {}
            : { acknowledgedAt: settings.enhancedControl.acknowledgedAt }),
        };
    setSettings({ ...settings, capabilities, enhancedControl });
    setSaveState("saving");
    setError(undefined);
    void settingsSource
      .saveEnhanced(enhancedControl)
      .then(() => settingsSource.saveCapabilities(capabilities))
      .then((saved) => {
        setSettings(saved);
        setSaveState("saved");
      })
      .catch((cause: unknown) => {
        setSettings(previous);
        setSaveState("error");
        setError(cause instanceof Error ? cause.message : "无法保存 run_js 设置");
      });
  };

  const profile = findActiveProvider(settings);
  return (
    <main className={`wa-surface wa-settings-view wa-settings-${surface}`}>
      <SettingsHeader
        surface={surface}
        version={extensionVersion()}
        {...(onClose === undefined ? {} : { onClose })}
      />
      <div className="wa-settings-flow">
        <ConfigurationStatus settings={settings} />
        <section
          className="wa-settings-section"
          aria-labelledby="provider-title"
          data-settings-section="provider"
        >
          <header className="wa-section-heading">
            <CloudCog aria-hidden="true" />
            <h2 id="provider-title">模型与 API</h2>
            <span className={profile ? "wa-status-pill is-ready" : "wa-status-pill"}>
              {profile ? "已配置" : "未配置"}
            </span>
          </header>
          <ProviderForm
            {...(profile === undefined ? {} : { profile })}
            agent={settings.agent}
            onTest={(nextProfile) => settingsSource.testProvider(nextProfile)}
            onAgentChange={(agent) => save({ ...settings, agent }, settingsSource.saveAgent(agent))}
            onSave={(nextProfile) => {
              const profiles = settings.providers.profiles.filter(
                (item) => item.id !== nextProfile.id,
              );
              save(
                {
                  ...settings,
                  providers: {
                    profiles: [...profiles, nextProfile],
                    activeProfileId: nextProfile.id,
                  },
                },
                settingsSource.saveProvider(nextProfile),
              );
            }}
          />
        </section>
        <PermissionsView
          capabilities={settings.capabilities}
          enhancedControl={settings.enhancedControl}
          agent={settings.agent}
          onCapabilitiesChange={(capabilities) =>
            save({ ...settings, capabilities }, settingsSource.saveCapabilities(capabilities))
          }
          onRunJsChange={saveRunJs}
          onAgentChange={(agent) => save({ ...settings, agent }, settingsSource.saveAgent(agent))}
        />
        <ShortcutsView
          settings={settings.shortcuts}
          {...(siteKey === undefined ? {} : { siteKey })}
          onSave={(shortcuts) =>
            save({ ...settings, shortcuts }, settingsSource.saveShortcuts(shortcuts))
          }
        />
        <ExtensionsView
          settings={settings.extensions}
          {...(siteKey === undefined ? {} : { siteKey })}
          onSave={(extensions) =>
            save({ ...settings, extensions }, settingsSource.saveExtensions(extensions))
          }
        />
        <section
          className="wa-settings-section"
          aria-labelledby="services-title"
          data-settings-section="services"
        >
          <header className="wa-section-heading wa-section-heading-disclosure">
            <Server aria-hidden="true" />
            <h2 id="services-title">服务与备份</h2>
            <details className="wa-heading-disclosure">
              <summary>本地数据与诊断</summary>
              <div className="wa-heading-disclosure-body">
                <DataSettingsView />
              </div>
            </details>
          </header>
          <div className="wa-service-stack">
            <SearchSettingsView
              settings={settings.services.search}
              onSave={(search) => {
                const services = { ...settings.services, search };
                save({ ...settings, services }, settingsSource.saveServices(services));
              }}
            />
            <ServerView
              settings={settings.services}
              {...(serverSource === undefined ? {} : { source: serverSource })}
              onSave={(services) =>
                save({ ...settings, services }, settingsSource.saveServices(services))
              }
              onRestore={(restored) => {
                setSettings(restored);
                setSaveState("saved");
                setError(undefined);
              }}
            />
            <details className="wa-service-block wa-service-disclosure">
              <summary>
                <span>
                  <strong>浏览器后台任务</strong>
                  <small>Service Worker 与 Chrome Alarms 的持久任务</small>
                </span>
                <span className="wa-status-pill">诊断</span>
              </summary>
              <div className="wa-service-body">
                <RuntimeTasksView source={runtimeTaskSource} />
              </div>
            </details>
            <details
              className="wa-service-block wa-service-disclosure"
              open={companionOpen}
              onToggle={(event) => setCompanionOpen(event.currentTarget.open)}
            >
              <summary>
                <span>
                  <strong>Native Companion</strong>
                  <small>本地文件、系统 TTS、加密备份与浏览器外后台能力</small>
                </span>
                <span className="wa-status-pill">
                  {settings.services.companion.enabled ? "已启用" : "未启用"}
                </span>
              </summary>
              <div className="wa-service-body">
                <div className="wa-service-companion-grid">
                  <label className="wa-switch-line wa-service-toggle">
                    <span>
                      <strong>浏览器外后台</strong>
                      <small>连接本机 Companion</small>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label="启用 Native Companion"
                      aria-checked={settings.services.companion.enabled}
                      checked={settings.services.companion.enabled}
                      onChange={(event) => {
                        const services = {
                          ...settings.services,
                          companion: {
                            ...settings.services.companion,
                            enabled: event.currentTarget.checked,
                          },
                        };
                        save({ ...settings, services }, settingsSource.saveServices(services));
                      }}
                    />
                  </label>
                  <label className="wa-field">
                    <span>Native Messaging Host</span>
                    <input
                      value={settings.services.companion.hostName}
                      onChange={(event) => {
                        const services = {
                          ...settings.services,
                          companion: {
                            ...settings.services.companion,
                            hostName: event.currentTarget.value,
                          },
                        };
                        save({ ...settings, services }, settingsSource.saveServices(services));
                      }}
                    />
                  </label>
                  <CompanionView hostName={settings.services.companion.hostName} />
                </div>
              </div>
            </details>
            <DriveView
              settings={settings.services}
              onSave={(services) =>
                save({ ...settings, services }, settingsSource.saveServices(services))
              }
            />
          </div>
        </section>
      </div>
      <footer className={`wa-save-footer is-${saveState}`}>
        <span>
          <span className="wa-save-dot" />
          {saveState === "saving"
            ? "正在保存更改"
            : saveState === "error"
              ? "部分更改未保存"
              : saveState === "saved"
                ? "所有更改已保存"
                : "所有更改都会实时保存"}
        </span>
        {error ? <strong role="alert">{error}</strong> : null}
        <Save aria-hidden="true" size={17} />
      </footer>
    </main>
  );
}
