import { useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { DUOFLOW_VERSION } from "../../version";
import { SettingsGroup, SettingsRow, SettingsSection, useSettingsDesign } from "./SettingsDesign";

export function ReflectionSettings() {
  const { t } = useI18n();
  const sidepanel = useSettingsDesign();
  const [count, setCount] = useState<number>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let disposed = false;
    void createChromeRpcClient()
      .call("agent.reflections.count", {})
      .then((value) => {
        if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
          throw new Error(t("settings.reflection.countInvalid"));
        if (!disposed) setCount(value);
      })
      .catch((cause: unknown) => {
        if (!disposed)
          setError(cause instanceof Error ? cause.message : t("settings.reflection.loadError"));
      });
    return () => {
      disposed = true;
    };
  }, [t]);
  const exportReflections = () => {
    setSaving(true);
    setError(undefined);
    void createChromeRpcClient()
      .call("agent.reflections.export", {})
      .then((report) => {
        const exportedAt = new Date().toISOString();
        const blob = new Blob(
          [
            JSON.stringify(
              { ...(report as object), extensionVersion: DUOFLOW_VERSION, exportedAt },
              null,
              2,
            ),
          ],
          { type: "application/json;charset=utf-8" },
        );
        const url = URL.createObjectURL(blob);
        try {
          const anchor = document.createElement("a");
          anchor.href = url;
          anchor.download = `duoflow-reflections-${exportedAt.replace(/[:.]/g, "-")}.json`;
          anchor.click();
        } finally {
          URL.revokeObjectURL(url);
        }
      })
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : t("settings.reflection.exportError")),
      )
      .finally(() => setSaving(false));
  };
  const exportButton = (
    <button
      className={sidepanel ? "wa-set-btn" : undefined}
      type="button"
      disabled={saving || !count}
      aria-busy={saving}
      onClick={exportReflections}
    >
      {saving ? t("settings.reflection.exporting") : t("settings.reflection.exportBtn")}
    </button>
  );
  const countLabel =
    count === undefined ? t("common.loading") : t("settings.reflection.countValue", { count });
  if (!sidepanel) {
    return (
      <SettingsSection
        className="wa-settings-section"
        data-settings-section="reflections"
        aria-labelledby="reflection-title"
        title={t("settings.reflection.title")}
        heading={
          <header className="wa-section-heading">
            <h2 id="reflection-title">{t("settings.reflection.title")}</h2>
          </header>
        }
      >
        <p>{t("settings.reflection.desc1")}</p>
        <p>{t("settings.reflection.desc2")}</p>
        <div className="wa-reflection-footer">
          <span role="status">{countLabel}</span>
          {exportButton}
        </div>
        {error ? <p role="alert">{error}</p> : null}
      </SettingsSection>
    );
  }
  return (
    <SettingsGroup
      title={t("settings.reflection.title")}
      section="reflections"
      note={t("settings.reflection.sideNote")}
    >
      <SettingsRow
        title={t("settings.reflection.countLabel")}
        description={<span role="status">{countLabel}</span>}
      />
      <SettingsRow
        title={t("settings.reflection.exportBtn")}
        description={error ? <span role="alert">{error}</span> : undefined}
      >
        {exportButton}
      </SettingsRow>
    </SettingsGroup>
  );
}
