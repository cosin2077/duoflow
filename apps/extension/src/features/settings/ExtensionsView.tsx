import {
  CustomToolSchema,
  type ExtensionSettings,
  ExtensionSettingsSchema,
} from "@web-assist/contracts";
import { useRef, useState } from "react";
import { preferredScrollBehavior } from "../../platform/ui/reduced-motion";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import { buildCustomToolApproval, customToolApprovalSummary } from "./custom-tool-approval";
import { LifecycleHooksView } from "./LifecycleHooksView";
import { SiteOverrideButton } from "./SiteOverrideButton";
import { useDebouncedCommit } from "./use-debounced-commit";

type ExtensionSection = "prompt" | "tools" | "scripts" | "memory";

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
  accessibleLabel,
  placeholder,
  value,
  disabled = false,
  onChange,
  onBlur,
}: {
  label: string;
  accessibleLabel: string;
  placeholder: string;
  value: string;
  disabled?: boolean;
  onChange(value: string): void;
  onBlur(): void;
}) {
  const invalid = !validCustomTools(value);
  return (
    <label className="wa-extension-field">
      <span>{label}</span>
      <textarea
        className="wa-input-f wa-textarea wa-tools-textarea"
        aria-label={accessibleLabel}
        aria-invalid={invalid}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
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
  initialSection,
  onSave,
  resetSignal,
  onPendingSiteDraftChange,
}: {
  settings: ExtensionSettings;
  siteKey?: string;
  initialSection?: "tools";
  onSave(settings: ExtensionSettings): void;
  resetSignal?: number;
  onPendingSiteDraftChange?(pending: boolean): void;
}) {
  const siteLabel = siteKey ?? "当前网页";
  const [approvalResetRevision, setApprovalResetRevision] = useState(0);
  const approvalSequence = useRef(0);
  const pendingPromptDraftRef = useRef<string | undefined>(undefined);
  const [pendingPromptDraft, setPendingPromptDraftState] = useState<string | undefined>(undefined);
  const setPendingPromptDraft = (value: string | undefined) => {
    pendingPromptDraftRef.current = value;
    setPendingPromptDraftState(value);
    onPendingSiteDraftChange?.(value !== undefined);
  };
  const { draft, setDraft, flush, commitNow } = useDebouncedCommit({
    value: settings,
    onCommit: (candidate) => {
      const sequence = ++approvalSequence.current;
      void (async () => {
        const configurations = [
          {
            scope: "global" as const,
            host: "*",
            current: settings.globalToolsRaw,
            next: candidate.globalToolsRaw,
          },
          ...[
            ...new Set([
              ...Object.keys(settings.siteToolsRaw),
              ...Object.keys(candidate.siteToolsRaw),
            ]),
          ]
            .sort()
            .map((host) => ({
              scope: "site" as const,
              host,
              current: settings.siteToolsRaw[host] ?? "",
              next: candidate.siteToolsRaw[host] ?? "",
            })),
        ];
        for (const configuration of configurations) {
          const [current, next] = await Promise.all([
            buildCustomToolApproval(configuration.current, configuration.scope, configuration.host),
            buildCustomToolApproval(configuration.next, configuration.scope, configuration.host),
          ]);
          if (sequence !== approvalSequence.current) return;
          if (
            next.manifest.tools.length > 0 &&
            current.capabilityHash !== next.capabilityHash &&
            !window.confirm(customToolApprovalSummary(next))
          ) {
            setApprovalResetRevision((revision) => revision + 1);
            return;
          }
        }
        if (sequence === approvalSequence.current) onSave(candidate);
      })();
    },
    isValid: (candidate) => ExtensionSettingsSchema.safeParse(candidate).success,
    resetSignal: (resetSignal ?? 0) * 1_000_000 + approvalResetRevision,
  });
  const [activeSection, setActiveSection] = useState<ExtensionSection>(initialSection ?? "prompt");
  const promptRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const scriptsRef = useRef<HTMLDivElement>(null);
  const memoryRef = useRef<HTMLDivElement>(null);
  const sectionRefs = {
    prompt: promptRef,
    tools: toolsRef,
    scripts: scriptsRef,
    memory: memoryRef,
  };
  const navigate = (section: ExtensionSection) => {
    setActiveSection(section);
    const target = sectionRefs[section].current;
    if (typeof target?.scrollIntoView === "function") {
      target.scrollIntoView({
        behavior: preferredScrollBehavior(window),
        block: "nearest",
      });
    }
  };
  const saveSite = (domain: "sitePrompts" | "siteToolsRaw" | "siteMemory", value: string) => {
    if (!siteKey) return;
    setDraft({ ...draft, [domain]: { ...draft[domain], [siteKey]: value } });
  };
  const promptOverrideActive =
    siteKey !== undefined && Object.hasOwn(draft.systemPromptOverrides, siteKey);
  const promptValue =
    pendingPromptDraft !== undefined
      ? pendingPromptDraft
      : promptOverrideActive && siteKey !== undefined
        ? (draft.systemPromptOverrides[siteKey] ?? "")
        : draft.systemPrompt;
  const updatePrompt = (value: string) => {
    if (promptOverrideActive && siteKey !== undefined) {
      setDraft({
        ...draft,
        systemPromptOverrides: { ...draft.systemPromptOverrides, [siteKey]: value },
      });
      return;
    }
    if (siteKey !== undefined) {
      setPendingPromptDraft(value);
      return;
    }
    setDraft({ ...draft, systemPrompt: value });
  };
  const togglePromptOverride = () => {
    if (siteKey === undefined) return;
    const systemPromptOverrides = { ...draft.systemPromptOverrides };
    if (promptOverrideActive) delete systemPromptOverrides[siteKey];
    else systemPromptOverrides[siteKey] = promptValue;
    setPendingPromptDraft(undefined);
    commitNow({ ...draft, systemPromptOverrides });
  };
  const resumePromptGlobalSave = () => {
    const systemPrompt = pendingPromptDraftRef.current;
    if (systemPrompt === undefined) return;
    setPendingPromptDraft(undefined);
    setDraft({ ...draft, systemPrompt });
  };
  return (
    <section
      className="wa-settings-section"
      aria-labelledby="extensions-title"
      data-settings-section="extensions"
    >
      <header className="wa-section-heading">
        <WebAssistIcon name="puzzle" aria-hidden="true" />
        <h2 id="extensions-title">自定义扩展</h2>
      </header>
      <nav className="wa-settings-tabs" aria-label="扩展配置导航">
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
          aria-current={activeSection === "scripts" ? "location" : undefined}
          onClick={() => navigate("scripts")}
        >
          JS 脚本
        </button>
        <button
          type="button"
          aria-current={activeSection === "memory" ? "location" : undefined}
          onClick={() => navigate("memory")}
        >
          记忆
        </button>
      </nav>
      <div ref={promptRef} id="wa-extension-prompt" className="wa-extension-block">
        <div className="wa-extension-grid">
          <label className="wa-extension-field">
            <span>自定义 System Prompt</span>
            <textarea
              className="wa-input-f wa-textarea wa-site-aware"
              value={promptValue}
              data-site-draft-pending={pendingPromptDraft !== undefined ? "1" : undefined}
              placeholder="例如：回答时先列要点再展开；操作页面先说明影响…"
              spellCheck={false}
              onChange={(event) => updatePrompt(event.currentTarget.value)}
              onBlur={(event) => {
                const relatedTarget = event.relatedTarget;
                const relatedSiteKey =
                  relatedTarget instanceof HTMLElement
                    ? relatedTarget.closest<HTMLElement>(".wa-site-toggle")?.dataset.siteKey
                    : undefined;
                if (
                  pendingPromptDraftRef.current !== undefined &&
                  relatedSiteKey === "systemPrompt"
                ) {
                  return;
                }
                if (pendingPromptDraftRef.current !== undefined) {
                  const systemPrompt = pendingPromptDraftRef.current;
                  setPendingPromptDraft(undefined);
                  commitNow({ ...draft, systemPrompt });
                  return;
                }
                flush();
              }}
            />
            <SiteOverrideButton
              active={promptOverrideActive}
              disabled={siteKey === undefined}
              label="自定义 System Prompt"
              scopeKey="systemPrompt"
              onActivationCancel={resumePromptGlobalSave}
              onClick={togglePromptOverride}
            />
          </label>
          <label className="wa-extension-field">
            <span>站点配置 · {siteLabel}</span>
            <textarea
              className="wa-input-f wa-textarea"
              disabled={!siteKey}
              value={siteKey ? (draft.sitePrompts[siteKey] ?? "") : ""}
              placeholder="例如：本站回答必须引用页面内数据…"
              spellCheck={false}
              onChange={(event) => saveSite("sitePrompts", event.currentTarget.value)}
              onBlur={flush}
            />
          </label>
        </div>
      </div>
      <div ref={toolsRef} id="wa-extension-tools" className="wa-extension-block">
        <div className="wa-extension-block-title">
          <strong>工具（JSON）</strong>
          <span className="wa-extension-count">保存后立即生效</span>
        </div>
        <div className="wa-extension-grid">
          <CustomToolsEditor
            label="全局工具"
            accessibleLabel="全局工具 JSON"
            placeholder='[{"name":"my_global_tool","description":"全局工具说明","implementation":"async (args) => ({ ok: true })"}]'
            value={draft.globalToolsRaw}
            onChange={(globalToolsRaw) => setDraft({ ...draft, globalToolsRaw })}
            onBlur={flush}
          />
          <CustomToolsEditor
            label="本站工具"
            accessibleLabel="本站工具 JSON"
            placeholder='[{"name":"my_site_tool","description":"本站工具说明","implementation":"async (args) => ({ ok: true })"}]'
            disabled={!siteKey}
            value={siteKey ? (draft.siteToolsRaw[siteKey] ?? "") : ""}
            onChange={(value) => saveSite("siteToolsRaw", value)}
            onBlur={flush}
          />
        </div>
      </div>
      <div ref={scriptsRef} id="wa-extension-scripts" className="wa-extension-block">
        <LifecycleHooksView
          {...(siteKey === undefined ? {} : { siteOrigin: `https://${siteKey}` })}
        />
        <div className="wa-info-band" role="note">
          <WebAssistIcon name="messageSquare" aria-hidden="true" />
          <span>
            JS 生命周期脚本自动执行；可调用函数通过 call_script 按需执行，由 Agent
            根据结果推进任务。源码不是安全沙箱，提供页面、网络、GM、存储与工具能力；保存前进行静态预检，执行受现有权限与中止规则约束。
          </span>
        </div>
      </div>
      <div ref={memoryRef} id="wa-extension-memory" className="wa-extension-block">
        <div className="wa-extension-grid">
          <label className="wa-extension-field">
            <span>长期记忆 · 全局</span>
            <textarea
              className="wa-input-f wa-textarea wa-memory-textarea"
              aria-label="全局长期记忆"
              value={draft.globalMemory}
              placeholder={"- 用户偏好：TypeScript + pnpm\n- 全局常用流程说明…"}
              spellCheck={false}
              onChange={(event) => setDraft({ ...draft, globalMemory: event.currentTarget.value })}
              onBlur={flush}
            />
          </label>
          <label className="wa-extension-field">
            <span>长期记忆 · 本站</span>
            <textarea
              className="wa-input-f wa-textarea wa-memory-textarea"
              aria-label="本站长期记忆"
              disabled={!siteKey}
              value={siteKey ? (draft.siteMemory[siteKey] ?? "") : ""}
              placeholder="- 本站操作流程：定位回复区域后插入…"
              spellCheck={false}
              onChange={(event) => saveSite("siteMemory", event.currentTarget.value)}
              onBlur={flush}
            />
          </label>
        </div>
      </div>
      <div className="wa-extension-help">
        <WebAssistIcon name="messageSquare" aria-hidden="true" />
        <span>
          Agent 可在流程层及后用 memorize 自动追加，也可直接在此编辑。设置页 implementation 默认使用
          Web Assist 全权限，可操作页面、使用 GM API 与 runtime 辅助函数；仅保存可信代码。
        </span>
      </div>
    </section>
  );
}
