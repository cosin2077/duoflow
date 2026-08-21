import * as Tabs from "@radix-ui/react-tabs";
import type { ExtensionSettings } from "@web-assist/contracts";
import { Info, Puzzle } from "lucide-react";

export function ExtensionsView({
  settings,
  siteKey,
  onSave,
}: {
  settings: ExtensionSettings;
  siteKey?: string;
  onSave(settings: ExtensionSettings): void;
}) {
  const siteLabel = siteKey ?? "当前网页";
  const saveSite = (domain: "sitePrompts" | "siteToolsRaw" | "siteMemory", value: string) => {
    if (!siteKey) return;
    onSave({ ...settings, [domain]: { ...settings[domain], [siteKey]: value } });
  };
  return (
    <section
      className="wa-settings-section"
      aria-labelledby="extensions-title"
      data-settings-section="extensions"
    >
      <header className="wa-section-heading">
        <Puzzle aria-hidden="true" />
        <h2 id="extensions-title">自定义扩展</h2>
      </header>
      <Tabs.Root defaultValue="prompt" className="wa-extension-tabs">
        <Tabs.List aria-label="自定义扩展分类">
          <Tabs.Trigger value="prompt">Prompt</Tabs.Trigger>
          <Tabs.Trigger value="tools">工具</Tabs.Trigger>
          <Tabs.Trigger value="memory">记忆</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="prompt" className="wa-tab-content">
          <label className="wa-field">
            <span>自定义 System Prompt</span>
            <textarea
              value={settings.systemPrompt}
              placeholder="例如：回答时先列要点再展开"
              onChange={(event) => onSave({ ...settings, systemPrompt: event.currentTarget.value })}
            />
          </label>
          <label className="wa-field">
            <span>站点配置 · {siteLabel}</span>
            <textarea
              disabled={!siteKey}
              value={siteKey ? (settings.sitePrompts[siteKey] ?? "") : ""}
              placeholder="本网站点提示"
              onChange={(event) => saveSite("sitePrompts", event.currentTarget.value)}
            />
          </label>
        </Tabs.Content>
        <Tabs.Content value="tools" className="wa-tab-content">
          <label className="wa-field">
            <span>全局工具 JSON</span>
            <textarea
              className="wa-code-field"
              value={settings.globalToolsRaw}
              placeholder='[{"name":"my_tool","description":"工具说明"}]'
              onChange={(event) =>
                onSave({ ...settings, globalToolsRaw: event.currentTarget.value })
              }
            />
          </label>
          <label className="wa-field">
            <span>本站工具 JSON</span>
            <textarea
              className="wa-code-field"
              disabled={!siteKey}
              value={siteKey ? (settings.siteToolsRaw[siteKey] ?? "") : ""}
              onChange={(event) => saveSite("siteToolsRaw", event.currentTarget.value)}
            />
          </label>
        </Tabs.Content>
        <Tabs.Content value="memory" className="wa-tab-content">
          <label className="wa-field">
            <span>全局长期记忆</span>
            <textarea
              value={settings.globalMemory}
              onChange={(event) => onSave({ ...settings, globalMemory: event.currentTarget.value })}
            />
          </label>
          <label className="wa-field">
            <span>本站长期记忆</span>
            <textarea
              disabled={!siteKey}
              value={siteKey ? (settings.siteMemory[siteKey] ?? "") : ""}
              onChange={(event) => saveSite("siteMemory", event.currentTarget.value)}
            />
          </label>
        </Tabs.Content>
      </Tabs.Root>
      <p className="wa-info-band">
        <Info aria-hidden="true" />
        Agent 可在流程中使用记忆与自定义工具；动态代码只通过 Chrome User Scripts 执行。
      </p>
    </section>
  );
}
