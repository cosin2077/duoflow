import { useEffect, useState } from "react";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { WEB_ASSIST_VERSION } from "../../version";
import { SettingsGroup, SettingsRow, SettingsSection, useSettingsDesign } from "./SettingsDesign";

export function ReflectionSettings() {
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
          throw new Error("反思日志计数异常");
        if (!disposed) setCount(value);
      })
      .catch((cause: unknown) => {
        if (!disposed) setError(cause instanceof Error ? cause.message : "无法读取反思日志");
      });
    return () => {
      disposed = true;
    };
  }, []);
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
              { ...(report as object), extensionVersion: WEB_ASSIST_VERSION, exportedAt },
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
          anchor.download = `web-assist-reflections-${exportedAt.replace(/[:.]/g, "-")}.json`;
          anchor.click();
        } finally {
          URL.revokeObjectURL(url);
        }
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "导出失败"))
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
      {saving ? "正在导出…" : "导出反思 JSON"}
    </button>
  );
  if (!sidepanel) {
    return (
      <SettingsSection
        className="wa-settings-section"
        data-settings-section="reflections"
        aria-labelledby="reflection-title"
        title="反思记录"
        heading={
          <header className="wa-section-heading">
            <h2 id="reflection-title">反思记录</h2>
          </header>
        }
      >
        <p>
          Agent 记录反复受阻的目标、尝试、错误、可能原因与结果。记录是 Agent
          自述，原因仍需核实，不自动进入长期记忆。
        </p>
        <p>仅在本地保留最近 200 条，最多 1 MiB，超限移除最早记录；不包含在全量备份中。</p>
        <span role="status">{count === undefined ? "读取中…" : `${count} 条记录`}</span>
        {exportButton}
        {error ? <p role="alert">{error}</p> : null}
      </SettingsSection>
    );
  }
  return (
    <SettingsGroup
      title="反思记录"
      section="reflections"
      note="记录是 Agent 对受阻目标、尝试与结果的自述，原因仍需核实，不自动进入长期记忆。仅在本地保留最近 200 条，最多 1 MiB；超限移除最早记录，且不包含在全量备份中。"
    >
      <SettingsRow
        title="记录数量"
        description={
          <span role="status">{count === undefined ? "读取中…" : `${count} 条记录`}</span>
        }
      />
      <SettingsRow
        title="导出反思 JSON"
        description={error ? <span role="alert">{error}</span> : undefined}
      >
        {exportButton}
      </SettingsRow>
    </SettingsGroup>
  );
}
