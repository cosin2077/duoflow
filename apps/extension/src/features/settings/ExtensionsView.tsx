import { CustomToolSchema, type ExtensionSettings } from "@web-assist/contracts";
import { Info, Puzzle } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type ExtensionSection = "prompt" | "tools" | "memory";

function validCustomTools(value: string): boolean {
  if (!value.trim()) return true;
  try {
    return CustomToolSchema.array().safeParse(JSON.parse(value)).success;
  } catch {
    return false;
  }
}

function CustomToolsEditor({
  label,
  value,
  disabled = false,
  onSave,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  onSave(value: string): void;
}) {
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => setDraft(value), [value]);
  return (
    <label className="wa-field">
      <span>{label}</span>
      <textarea
        className="wa-code-field wa-tools-field"
        disabled={disabled}
        value={draft}
        placeholder='[{"name":"my_tool","description":"工具说明","parameters":{"type":"object","properties":{}},"implementation":"async (args) => ({ ok: true })"}]'
        onChange={(event) => {
          const next = event.currentTarget.value;
          setDraft(next);
          const valid = validCustomTools(next);
          setInvalid(!valid);
          if (valid) onSave(next);
        }}
      />
      {invalid ? <small role="alert">工具 JSON 未完成或格式不正确</small> : null}
    </label>
  );
}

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
  const [activeSection, setActiveSection] = useState<ExtensionSection>("prompt");
  const promptRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const memoryRef = useRef<HTMLDivElement>(null);
  const sectionRefs = { prompt: promptRef, tools: toolsRef, memory: memoryRef };
  const navigate = (section: ExtensionSection) => {
    setActiveSection(section);
    const target = sectionRefs[section].current;
    if (typeof target?.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };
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
      <div className="wa-extension-tabs">
        <nav aria-label="自定义扩展分类">
          <button
            type="button"
            aria-current={activeSection === "prompt" ? "location" : undefined}
            onClick={() => navigate("prompt")}
          >
            Prompt
          </button>
          <button
            type="button"
            aria-current={activeSection === "tools" ? "location" : undefined}
            onClick={() => navigate("tools")}
          >
            工具
          </button>
          <button
            type="button"
            aria-current={activeSection === "memory" ? "location" : undefined}
            onClick={() => navigate("memory")}
          >
            记忆
          </button>
        </nav>
        <div ref={promptRef} id="wa-extension-prompt" className="wa-extension-block wa-tab-content">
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
        </div>
        <div ref={toolsRef} id="wa-extension-tools" className="wa-extension-block">
          <div className="wa-extension-block-title">
            <strong>工具（JSON）</strong>
            <span>保存后立即生效</span>
          </div>
          <div className="wa-tab-content">
            <CustomToolsEditor
              label="全局工具 JSON"
              value={settings.globalToolsRaw}
              onSave={(globalToolsRaw) => onSave({ ...settings, globalToolsRaw })}
            />
            <CustomToolsEditor
              label="本站工具 JSON"
              disabled={!siteKey}
              value={siteKey ? (settings.siteToolsRaw[siteKey] ?? "") : ""}
              onSave={(value) => saveSite("siteToolsRaw", value)}
            />
          </div>
        </div>
        <div ref={memoryRef} id="wa-extension-memory" className="wa-extension-block">
          <div className="wa-tab-content">
            <label className="wa-field">
              <span>全局长期记忆</span>
              <textarea
                className="wa-memory-field"
                value={settings.globalMemory}
                onChange={(event) =>
                  onSave({ ...settings, globalMemory: event.currentTarget.value })
                }
              />
            </label>
            <label className="wa-field">
              <span>本站长期记忆</span>
              <textarea
                className="wa-memory-field"
                disabled={!siteKey}
                value={siteKey ? (settings.siteMemory[siteKey] ?? "") : ""}
                onChange={(event) => saveSite("siteMemory", event.currentTarget.value)}
              />
            </label>
          </div>
        </div>
      </div>
      <p className="wa-info-band">
        <Info aria-hidden="true" />
        Agent 可在流程中使用记忆与自定义工具；动态代码只通过 Chrome User Scripts 执行。
      </p>
    </section>
  );
}
