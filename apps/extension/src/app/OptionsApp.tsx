import * as Tabs from "@radix-ui/react-tabs";
import {
  type EnhancedControlSettings,
  ProviderProfileSchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
} from "@web-assist/contracts";
import { useEffect, useState } from "react";
import { CompanionView } from "../features/settings/CompanionView";
import { DataSettingsView } from "../features/settings/DataSettingsView";
import { PermissionsView } from "../features/settings/PermissionsView";
import { ProviderForm } from "../features/settings/ProviderForm";
import { chromeSettingsSource, type SettingsSource } from "../features/settings/source";

const fallbackProfile = ProviderProfileSchema.parse({
  id: "primary",
  name: "主模型",
  kind: "openai-compatible",
  baseUrl: "https://api.example.com/v1",
  model: "agent-model",
});
const fallbackSettings = SettingsSnapshotSchema.parse({
  providers: { profiles: [fallbackProfile], activeProfileId: fallbackProfile.id },
  enhancedControl: { enabled: false },
});

function activeProfile(settings: SettingsSnapshot) {
  return (
    settings.providers.profiles.find(
      (profile) => profile.id === settings.providers.activeProfileId,
    ) ??
    settings.providers.profiles[0] ??
    fallbackProfile
  );
}

export function OptionsApp({
  settingsSource,
  surface = "options",
}: {
  settingsSource?: SettingsSource;
  surface?: "options" | "sidepanel";
}) {
  const source = settingsSource ?? chromeSettingsSource;
  const [settings, setSettings] = useState(fallbackSettings);
  const [enhancedControlError, setEnhancedControlError] = useState<string>();
  useEffect(() => {
    let active = true;
    void source
      .load()
      .then((loaded) => {
        if (active) setSettings(loaded);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [source]);
  const profile = activeProfile(settings);
  const saveEnhanced = (enhancedControl: EnhancedControlSettings) => {
    const previous = settings;
    setEnhancedControlError(undefined);
    setSettings((current) => ({ ...current, enhancedControl }));
    void source
      .saveEnhanced(enhancedControl)
      .then(setSettings)
      .catch((error: unknown) => {
        setSettings(previous);
        setEnhancedControlError(
          error instanceof Error ? error.message : "无法保存 Enhanced Page Control 设置",
        );
      });
  };
  return (
    <main className={`wa-surface wa-options wa-options-${surface}`}>
      <header className="wa-options-heading">
        <span>WEB ASSIST / SETTINGS</span>
        <h1>浏览器 Agent 控制台</h1>
        <p>模型、授权与本机能力均在此处管理。</p>
      </header>
      <Tabs.Root defaultValue="providers">
        <Tabs.List aria-label="设置分类">
          <Tabs.Trigger value="providers">模型服务</Tabs.Trigger>
          <Tabs.Trigger value="permissions">权限与控制</Tabs.Trigger>
          <Tabs.Trigger value="data">数据</Tabs.Trigger>
          <Tabs.Trigger value="companion">Companion</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="providers">
          <section className="wa-settings-section">
            <header>
              <span>01</span>
              <div>
                <h2>模型服务</h2>
                <p>密钥仅保存在 trusted extension context，不会发送到网页。</p>
              </div>
            </header>
            <ProviderForm
              key={`${profile.id}:${profile.name}:${profile.kind}:${profile.baseUrl}:${profile.model}`}
              profile={profile}
              onSave={async (nextProfile) => setSettings(await source.saveProvider(nextProfile))}
            />
          </section>
        </Tabs.Content>
        <Tabs.Content value="permissions">
          {enhancedControlError ? (
            <p className="wa-agent-error" role="alert">
              {enhancedControlError}
            </p>
          ) : null}
          <PermissionsView
            settings={settings.enhancedControl}
            onAcknowledgementChange={(acknowledged) =>
              saveEnhanced(
                acknowledged ? { enabled: false, acknowledgedAt: Date.now() } : { enabled: false },
              )
            }
            onEnabledChange={(enabled) =>
              saveEnhanced({
                enabled,
                ...(settings.enhancedControl.acknowledgedAt === undefined
                  ? {}
                  : { acknowledgedAt: settings.enhancedControl.acknowledgedAt }),
              })
            }
          />
        </Tabs.Content>
        <Tabs.Content value="data">
          <DataSettingsView />
        </Tabs.Content>
        <Tabs.Content value="companion">
          <CompanionView />
        </Tabs.Content>
      </Tabs.Root>
    </main>
  );
}
