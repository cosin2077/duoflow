import { Box } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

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
  return (
    <section
      className="wa-settings-section wa-settings-about"
      aria-labelledby="wa-about-title"
      data-settings-section="about"
    >
      <header className="wa-section-heading">
        <Box size={16} strokeWidth={1.75} aria-hidden="true" />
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
        <div>
          <dt>{t("settings.about.source")}</dt>
          <dd>
            <a
              href="https://github.com/cosin2077/duoflow"
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub
            </a>
          </dd>
        </div>
        <div>
          <dt>{t("settings.about.license")}</dt>
          <dd>
            <a
              href="https://github.com/cosin2077/duoflow/blob/main/LICENSE"
              target="_blank"
              rel="noopener noreferrer"
            >
              MIT
            </a>
            {" · "}
            <a
              href="https://github.com/cosin2077/duoflow/blob/main/THIRD_PARTY_NOTICES.md"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("settings.about.thirdParty")}
            </a>
          </dd>
        </div>
      </dl>
    </section>
  );
}
