import { useState } from "react";
import { chromeExtensionSource } from "../../src/features/shell/source";
import { useI18n } from "../../src/platform/i18n/I18nContext";
import { Spinner } from "../../src/platform/ui/Spinner";

export function ModelSetupCard({
  providerConfigured,
}: {
  providerConfigured: boolean | undefined;
}) {
  const { t } = useI18n();
  const [error, setError] = useState(false);

  function openModelSettings() {
    setError(false);
    void chromeExtensionSource.openSettings({ focus: "model" }).catch(() => setError(true));
  }

  return (
    <section className="wa-welcome-card">
      <h2>{t("welcome.step1Title")}</h2>
      {providerConfigured === undefined ? (
        <p className="wa-loading-inline" role="status">
          <Spinner size={14} />
          <span>{t("welcome.step1Loading")}</span>
        </p>
      ) : (
        <>
          <p>
            {providerConfigured ? t("welcome.step1Configured") : t("welcome.step1Unconfigured")}
          </p>
          <button
            type="button"
            className={providerConfigured ? "wa-welcome-quiet" : "wa-welcome-primary"}
            onClick={openModelSettings}
          >
            {providerConfigured ? t("welcome.step1Manage") : t("welcome.step1Connect")}
          </button>
          {error ? <p role="alert">{t("welcome.step1Error")}</p> : null}
        </>
      )}
    </section>
  );
}
