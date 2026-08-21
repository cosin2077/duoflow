import { type SettingsSnapshot, SettingsSnapshotSchema } from "@web-assist/contracts";
import { CloudCog, Save, Server } from "lucide-react";
import { useEffect, useState } from "react";

import { CompanionView } from "./CompanionView";
import { ConfigurationStatus } from "./ConfigurationStatus";
import { DataSettingsView } from "./DataSettingsView";
import { DriveView } from "./DriveView";
import { ExtensionsView } from "./ExtensionsView";
import { extensionVersion, findActiveProvider } from "./model";
import { PermissionsView } from "./PermissionsView";
import { ProviderForm } from "./ProviderForm";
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
  surface = "options",
}: {
  settingsSource?: SettingsSource;
  surface?: "options" | "sidepanel";
}) {
  const [settings, setSettings] = useState<SettingsSnapshot>(emptySettings);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [error, setError] = useState<string>();
  const [siteKey, setSiteKey] = useState<string>();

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

  const save = (optimistic: SettingsSnapshot, operation: Promise<SettingsSnapshot>) => {
    setSettings(optimistic);
    setSaveState("saving");
    setError(undefined);
    void operation
      .then((saved) => {
        setSettings(saved);
        setSaveState("saved");
      })
      .catch((cause: unknown) => {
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
      <SettingsHeader surface={surface} version={extensionVersion()} />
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
            key={profile?.id ?? "new-provider"}
            {...(profile === undefined ? {} : { profile })}
            onTest={(nextProfile) => settingsSource.testProvider(nextProfile)}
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
          onCapabilitiesChange={(capabilities) =>
            save({ ...settings, capabilities }, settingsSource.saveCapabilities(capabilities))
          }
          onRunJsChange={saveRunJs}
        />
        <ShortcutsView
          settings={settings.shortcuts}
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
          <header className="wa-section-heading">
            <Server aria-hidden="true" />
            <h2 id="services-title">服务与备份</h2>
          </header>
          <div className="wa-service-block">
            <label className="wa-switch-line">
              <span>
                <strong>Native Companion</strong>
                <small>本地文件、系统 TTS、加密备份与浏览器外后台能力</small>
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
            <CompanionView />
          </div>
          <DriveView
            settings={settings.services}
            onSave={(services) =>
              save({ ...settings, services }, settingsSource.saveServices(services))
            }
          />
          <DataSettingsView />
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
