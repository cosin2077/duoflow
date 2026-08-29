import {
  type PermissionSettings,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
} from "@web-assist/contracts";
import { CloudCog, Save, Server } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type RuntimeTaskSource, RuntimeTasksView } from "../runtime/RuntimeTasksView";
import { chromeRuntimeTaskSource } from "../runtime/source";
import type { ServerSource } from "../server/source";
import { BrowserControlView } from "./BrowserControlView";
import { CompanionHostField } from "./CompanionHostField";
import { CompanionView } from "./CompanionView";
import { ConfigurationStatus } from "./ConfigurationStatus";
import { DataSettingsView } from "./DataSettingsView";
import { DriveView } from "./DriveView";
import { ExtensionsView } from "./ExtensionsView";
import { extensionVersion, findActiveProvider } from "./model";
import { PageExtensionsView } from "./PageExtensionsView";
import { PageSourceControlView } from "./PageSourceControlView";
import { PermissionsView } from "./PermissionsView";
import { ProviderForm } from "./ProviderForm";
import {
  availablePermissions,
  type PermissionAvailability,
  type PermissionName,
  permissionUpdate,
} from "./permission-state";
import { SearchSettingsView } from "./SearchSettingsView";
import { ServerView } from "./ServerView";
import { SettingsHeader } from "./SettingsHeader";
import { ShortcutsView } from "./ShortcutsView";
import { chromeSettingsSource, type SettingsSource } from "./source";

const emptySettings = SettingsSnapshotSchema.parse({
  providers: { profiles: [] },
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
  const [formResetRevision, setFormResetRevision] = useState(0);
  const [error, setError] = useState<string>();
  const [siteKey, setSiteKey] = useState<string>();
  const [companionOpen, setCompanionOpen] = useState(false);
  const [permissionAvailability, setPermissionAvailability] =
    useState<PermissionAvailability>(availablePermissions);
  const saveSequence = useRef(0);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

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
    if (settingsSource.loadPermissionAvailability === undefined) return;
    let active = true;
    void settingsSource
      .loadPermissionAvailability()
      .then((availability) => {
        if (active) setPermissionAvailability(availability);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [settingsSource]);
  useEffect(() => {
    if (settings.permissions.companion.enabled) setCompanionOpen(true);
  }, [settings.permissions.companion.enabled]);

  const save = (optimistic: SettingsSnapshot, operation: Promise<SettingsSnapshot>) => {
    const previous = settingsRef.current;
    const sequence = ++saveSequence.current;
    settingsRef.current = optimistic;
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
        settingsRef.current = previous;
        setSettings(previous);
        setFormResetRevision((revision) => revision + 1);
        setSaveState("error");
        setError(cause instanceof Error ? cause.message : "设置保存失败");
      });
  };

  const saveServices = (patch: Partial<SettingsSnapshot["services"]>) => {
    const current = settingsRef.current;
    const services = { ...current.services, ...patch };
    const operation = settingsSource.saveServices(services);
    save({ ...current, services }, operation);
    return operation;
  };

  const savePermission = (name: PermissionName, enabled: boolean) => {
    const permissions: PermissionSettings = {
      ...settings.permissions,
      [name]:
        name === "remoteControl"
          ? {
              ...permissionUpdate(enabled, settings.permissions.remoteControl),
              clientName: settings.permissions.remoteControl.clientName,
            }
          : permissionUpdate(enabled, settings.permissions[name]),
    };
    save({ ...settings, permissions }, settingsSource.savePermissions(permissions));
  };

  const profile = findActiveProvider(settings);
  return (
    <main
      className={`wa-surface wa-settings-view wa-settings-${surface}`}
      data-settings-density={settings.agent.settingsDensity}
    >
      <SettingsHeader
        surface={surface}
        version={extensionVersion()}
        density={settings.agent.settingsDensity}
        onDensityChange={(settingsDensity) => {
          const agent = { ...settings.agent, settingsDensity };
          save({ ...settings, agent }, settingsSource.saveAgent(agent));
        }}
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
              const operation = settingsSource.saveProvider(nextProfile);
              save(
                {
                  ...settings,
                  providers: {
                    profiles: [...profiles, nextProfile],
                    activeProfileId: nextProfile.id,
                  },
                },
                operation,
              );
              return operation;
            }}
          />
        </section>
        <PermissionsView
          capabilities={settings.capabilities}
          permissions={settings.permissions}
          permissionAvailability={permissionAvailability}
          agent={settings.agent}
          onCapabilitiesChange={(capabilities) =>
            save({ ...settings, capabilities }, settingsSource.saveCapabilities(capabilities))
          }
          onPermissionChange={savePermission}
          onRemoteClientNameChange={(clientName) => {
            const permissions: PermissionSettings = {
              ...settings.permissions,
              remoteControl: {
                ...settings.permissions.remoteControl,
                clientName: clientName.trim(),
              },
            };
            save({ ...settings, permissions }, settingsSource.savePermissions(permissions));
          }}
          onAgentChange={(agent) => save({ ...settings, agent }, settingsSource.saveAgent(agent))}
        />
        <BrowserControlView
          permission={settings.permissions.browserControl}
          availability={permissionAvailability.browserControl}
          onChange={(enabled) => savePermission("browserControl", enabled)}
        />
        <PageSourceControlView
          permission={settings.permissions.pageSource}
          availability={permissionAvailability.pageSource}
          onChange={(enabled) => savePermission("pageSource", enabled)}
        />
        <PageExtensionsView
          permission={settings.permissions.pageExtensions}
          availability={permissionAvailability.pageExtensions}
          onChange={(enabled) => savePermission("pageExtensions", enabled)}
        />
        <ShortcutsView
          settings={settings.shortcuts}
          resetSignal={formResetRevision}
          {...(siteKey === undefined ? {} : { siteKey })}
          onSave={(shortcuts) =>
            save({ ...settings, shortcuts }, settingsSource.saveShortcuts(shortcuts))
          }
        />
        <ExtensionsView
          settings={settings.extensions}
          resetSignal={formResetRevision}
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
              resetSignal={formResetRevision}
              onSave={(search) => saveServices({ search })}
            />
            <ServerView
              settings={settings.services.server}
              resetSignal={formResetRevision}
              {...(serverSource === undefined ? {} : { source: serverSource })}
              onSave={(server) => saveServices({ server })}
              onRestore={(restored) => {
                saveSequence.current += 1;
                settingsRef.current = restored;
                setSettings(restored);
                setFormResetRevision((revision) => revision + 1);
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
                  {settings.permissions.companion.enabled ? "已授权" : "未授权"}
                </span>
              </summary>
              <div className="wa-service-body">
                <div className="wa-service-companion-grid">
                  <CompanionHostField
                    settings={settings.services.companion}
                    resetSignal={formResetRevision}
                    onSave={(companion) => saveServices({ companion })}
                  />
                  <CompanionView hostName={settings.services.companion.hostName} />
                </div>
              </div>
            </details>
            <DriveView
              settings={settings.services.drive}
              resetSignal={formResetRevision}
              onSave={(drive) => saveServices({ drive })}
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
