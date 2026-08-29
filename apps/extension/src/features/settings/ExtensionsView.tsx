import {
  CustomToolSchema,
  type ExtensionSettings,
  ExtensionSettingsSchema,
} from "@web-assist/contracts";
import { Info, Puzzle } from "lucide-react";
import { useRef, useState } from "react";
import { useDebouncedCommit } from "./use-debounced-commit";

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
  onChange,
  onBlur,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  onChange(value: string): void;
  onBlur(): void;
}) {
  const invalid = !validCustomTools(value);
  return (
    <label className="wa-field">
      <span>{label}</span>
      <textarea
        className="wa-code-field wa-tools-field"
        disabled={disabled}
        value={value}
        placeholder='[{"name":"my_tool","description":"工具说明","parameters":{"type":"object","properties":{}},"implementation":"async (args) => ({ ok: true })"}]'
        onChange={(event) => {
          const next = event.currentTarget.value;
          onChange(next);
        }}
        onBlur={onBlur}
      />
      {invalid ? <small role="alert">工具 JSON 未完成或格式不正确</small> : null}
    </label>
  );
}

export function ExtensionsView({
  settings,
  siteKey,
  onSave,
  resetSignal,
}: {
  settings: ExtensionSettings;
  siteKey?: string;
  onSave(settings: ExtensionSettings): void;
  resetSignal?: number;
}) {
  const siteLabel = siteKey ?? "当前网页";
  const { draft, setDraft, flush } = useDebouncedCommit({
    value: settings,
    onCommit: onSave,
    isValid: (candidate) => ExtensionSettingsSchema.safeParse(candidate).success,
    resetSignal,
  });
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
    setDraft({ ...draft, [domain]: { ...draft[domain], [siteKey]: value } });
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
              value={draft.systemPrompt}
              placeholder="例如：回答时先列要点再展开"
              onChange={(event) => setDraft({ ...draft, systemPrompt: event.currentTarget.value })}
              onBlur={flush}
            />
          </label>
          <label className="wa-field">
            <span>站点配置 · {siteLabel}</span>
            <textarea
              disabled={!siteKey}
              value={siteKey ? (draft.sitePrompts[siteKey] ?? "") : ""}
              placeholder="本网站点提示"
              onChange={(event) => saveSite("sitePrompts", event.currentTarget.value)}
              onBlur={flush}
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
              value={draft.globalToolsRaw}
              onChange={(globalToolsRaw) => setDraft({ ...draft, globalToolsRaw })}
              onBlur={flush}
            />
            <CustomToolsEditor
              label="本站工具 JSON"
              disabled={!siteKey}
              value={siteKey ? (draft.siteToolsRaw[siteKey] ?? "") : ""}
              onChange={(value) => saveSite("siteToolsRaw", value)}
              onBlur={flush}
            />
          </div>
        </div>
        <div ref={memoryRef} id="wa-extension-memory" className="wa-extension-block">
          <div className="wa-tab-content">
            <label className="wa-field">
              <span>全局长期记忆</span>
              <textarea
                className="wa-memory-field"
                value={draft.globalMemory}
                onChange={(event) =>
                  setDraft({ ...draft, globalMemory: event.currentTarget.value })
                }
                onBlur={flush}
              />
            </label>
            <label className="wa-field">
              <span>本站长期记忆</span>
              <textarea
                className="wa-memory-field"
                disabled={!siteKey}
                value={siteKey ? (draft.siteMemory[siteKey] ?? "") : ""}
                onChange={(event) => saveSite("siteMemory", event.currentTarget.value)}
                onBlur={flush}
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
