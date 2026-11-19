import { useState } from "react";
import { chromeExtensionSource } from "../../src/features/shell/source";

export function ModelSetupCard({
  providerConfigured,
}: {
  providerConfigured: boolean | undefined;
}) {
  const [error, setError] = useState(false);

  function openModelSettings() {
    setError(false);
    void chromeExtensionSource.openSettings({ focus: "model" }).catch(() => setError(true));
  }

  return (
    <section className="wa-welcome-card">
      <h2>1 · 配置模型</h2>
      {providerConfigured === undefined ? (
        <p>正在读取模型配置…</p>
      ) : (
        <>
          <p>{providerConfigured ? "模型已配置。" : "连接模型后即可开始对话。"}</p>
          <button
            type="button"
            className={providerConfigured ? "wa-welcome-quiet" : "wa-welcome-primary"}
            onClick={openModelSettings}
          >
            {providerConfigured ? "管理模型" : "连接模型"}
          </button>
          {error ? <p role="alert">无法打开模型设置，请重试。</p> : null}
        </>
      )}
    </section>
  );
}
