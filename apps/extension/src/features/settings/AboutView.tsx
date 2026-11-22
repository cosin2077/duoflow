import { useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import { SettingsGroup, SettingsRow, useSettingsDesign } from "./SettingsDesign";

interface BuildInfo {
  buildId?: string;
  sourceCommit?: string;
}

async function defaultLoadBuildInfo(): Promise<BuildInfo | undefined> {
  if (typeof chrome === "undefined" || !chrome.runtime?.getURL) return undefined;
  try {
    const response = await fetch(chrome.runtime.getURL("build-info.json"));
    if (!response.ok) return undefined;
    return (await response.json()) as BuildInfo;
  } catch {
    return undefined;
  }
}

// 「关于」展示构建指纹（WA-039）：buildId 与 commit 来自构建期生成的
// build-info.json；读取失败时只显示版本号，不报错。
export function AboutView({
  version,
  loadBuildInfo = defaultLoadBuildInfo,
}: {
  version: string;
  loadBuildInfo?: () => Promise<BuildInfo | undefined>;
}) {
  const { t } = useI18n();
  const sidepanel = useSettingsDesign();
  const [build, setBuild] = useState<BuildInfo>();
  useEffect(() => {
    let active = true;
    void loadBuildInfo().then((info) => {
      if (active && info) setBuild(info);
    });
    return () => {
      active = false;
    };
  }, [loadBuildInfo]);
  if (sidepanel)
    return (
      <SettingsGroup title={t("settings.about.title")} id="wa-about-title" section="about">
        <SettingsRow title={t("settings.about.version")}>
          <span className="wa-set-row-value">{version}</span>
        </SettingsRow>
        <div data-settings-level="advanced">
          {" "}
          {build?.buildId ? (
            <SettingsRow title="Build ID">
              <span className="wa-set-row-value" title={build.buildId}>
                {build.buildId}
              </span>
            </SettingsRow>
          ) : null}
          {build?.sourceCommit ? (
            <SettingsRow title="Commit">
              <span className="wa-set-row-value">{build.sourceCommit.slice(0, 12)}</span>
            </SettingsRow>
          ) : null}
        </div>{" "}
      </SettingsGroup>
    );
  return (
    <section
      className="wa-settings-section wa-settings-about"
      aria-labelledby="wa-about-title"
      data-settings-section="about"
    >
      <header className="wa-section-heading">
        <WebAssistIcon name="cube" aria-hidden="true" />
        <h2 id="wa-about-title">{t("settings.about.title")}</h2>
      </header>
      <dl className="wa-settings-about-facts">
        <div>
          <dt>{t("settings.about.version")}</dt>
          <dd>v{version}</dd>
        </div>
        {build?.buildId ? (
          <div>
            <dt>Build ID</dt>
            <dd>{build.buildId}</dd>
          </div>
        ) : null}
        {build?.sourceCommit ? (
          <div>
            <dt>Commit</dt>
            <dd>{build.sourceCommit.slice(0, 12)}</dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}
