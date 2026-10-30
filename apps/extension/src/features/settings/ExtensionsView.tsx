import {
  CustomToolSchema,
  type ExtensionSettings,
  ExtensionSettingsSchema,
} from "@web-assist/contracts";
import { type ReactNode, type Ref, useId, useRef, useState } from "react";
import { preferredScrollBehavior } from "../../platform/ui/reduced-motion";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import { buildCustomToolApproval, customToolApprovalSummary } from "./custom-tool-approval";
import { LifecycleHooksView } from "./LifecycleHooksView";
import { SettingsGroup, SettingsRow, SettingsSection, useSettingsDesign } from "./SettingsDesign";
import { SettingsSelect } from "./SettingsSelect";
import { SkillGuidesEditor } from "./SkillGuidesEditor";
import { useDebouncedCommit } from "./use-debounced-commit";

type ExtensionSection = "prompt" | "tools" | "skills" | "scripts" | "memory";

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
  const [focused, setFocused] = useState(false);
  return (
    <label className="wa-extension-field">
      <span>{label}</span>
      <textarea
        className="wa-input-f wa-textarea wa-tools-textarea"
        aria-label={accessibleLabel}
        aria-invalid={invalid}
        disabled={disabled}
        value={focused ? value : value || "[]"}
        placeholder={placeholder}
        onFocus={() => setFocused(true)}
        spellCheck={false}
        onChange={(event) => {
          const next = event.currentTarget.value;
          onChange(next);
        }}
        onBlur={() => {
          setFocused(false);
          onBlur();
        }}
      />
      {invalid ? <small role="alert">工具 JSON 未完成或格式不正确</small> : null}
    </label>
  );
}

export function ExtensionsView({
  settings,
  siteKey,
  initialSection,
  siteOrigin,
  onSave,
  resetSignal,
}: {
  settings: ExtensionSettings;
  siteKey?: string;
  siteOrigin?: string;
  initialSection?: "tools";
  onSave(settings: ExtensionSettings): void;
  resetSignal?: number;
}) {
  const sidepanel = useSettingsDesign();
  const siteLabel = siteKey ?? "当前网页";
  const memorySiteKey = siteKey ? new URL(`https://${siteKey}`).hostname : undefined;
  const [approvalResetRevision, setApprovalResetRevision] = useState(0);
  const approvalSequence = useRef(0);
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
  const [activeSection, setActiveSection] = useState<ExtensionSection>(initialSection ?? "tools");
  const promptRef = useRef<HTMLElement>(null);
  const toolsRef = useRef<HTMLElement>(null);
  const skillsRef = useRef<HTMLElement>(null);
  const scriptsRef = useRef<HTMLDivElement>(null);
  const memoryRef = useRef<HTMLElement>(null);
  const sectionRefs = {
    prompt: promptRef,
    tools: toolsRef,
    skills: skillsRef,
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
  const updateSitePrompt = (value: string) => {
    if (!siteKey) return;
    const systemPromptOverrides = { ...draft.systemPromptOverrides };
    delete systemPromptOverrides[siteKey];
    setDraft({
      ...draft,
      systemPromptOverrides,
      sitePrompts: { ...draft.sitePrompts, [siteKey]: value },
    });
  };
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="extensions-title"
      data-settings-section="extensions"
      title="自定义扩展"
      groupedChildren={sidepanel}
      note={
        sidepanel
          ? "仅保存可信脚本，执行受权限和中止规则约束；长期记忆可由 Agent 追加或在此编辑。"
          : undefined
      }
      heading={
        <header className="wa-section-heading">
          <WebAssistIcon name="puzzle" aria-hidden="true" />
          <h2 id="extensions-title">自定义扩展</h2>
        </header>
      }
    >
      {sidepanel ? (
        <SettingsGroup>
          <SettingsRow title="扩展类型">
            <SettingsSelect
              ariaLabel="扩展配置导航"
              triggerClassName="wa-set-select"
              value={activeSection}
              options={[
                { value: "tools", label: "Tools" },
                { value: "skills", label: "Skills" },
                { value: "prompt", label: "System Prompt" },
                { value: "scripts", label: "JS 脚本" },
                { value: "memory", label: "记忆" },
              ]}
              onChange={(value) => navigate(value as ExtensionSection)}
            />
          </SettingsRow>
        </SettingsGroup>
      ) : (
        <>
          {" "}
          <nav className="wa-settings-tabs" aria-label="扩展配置导航">
            {(
              [
                ["tools", "Tools"],
                ["skills", "Skills"],
                ["prompt", "System Prompt"],
                ["scripts", "JS 脚本"],
                ["memory", "记忆"],
              ] as const
            ).map(([section, label]) => (
              <button
                key={section}
                type="button"
                aria-current={activeSection === section ? "location" : undefined}
                onClick={() => navigate(section)}
              >
                {label}
              </button>
            ))}
          </nav>
        </>
      )}
      {siteKey && Object.hasOwn(draft.systemPromptOverrides, siteKey) ? (
        <div className="wa-hint" role="note">
          历史本站替代指令：{draft.systemPromptOverrides[siteKey]}
          。编辑本站指令将迁移为全局与本站叠加。
        </div>
      ) : null}
      <ExtensionBlock ref={promptRef} id="wa-extension-prompt" title="用户指令">
        <div className="wa-extension-grid">
          <label className="wa-extension-field">
            <span>全局用户指令</span>
            <textarea
              className="wa-input-f wa-textarea"
              aria-label="全局用户指令"
              value={draft.systemPrompt}
              placeholder="例如：回答时先列要点再展开；操作页面先说明影响…"
              spellCheck={false}
              onChange={(event) => setDraft({ ...draft, systemPrompt: event.currentTarget.value })}
              onBlur={flush}
            />
          </label>
          <label className="wa-extension-field">
            <span>站点配置 · {siteLabel}</span>
            <textarea
              className="wa-input-f wa-textarea"
              disabled={!siteKey}
              value={
                siteKey
                  ? [draft.systemPromptOverrides[siteKey], draft.sitePrompts[siteKey]]
                      .filter((value) => value !== undefined && value !== "")
                      .join("\n\n")
                  : ""
              }
              placeholder="例如：本站回答必须引用页面内数据…"
              spellCheck={false}
              onChange={(event) => updateSitePrompt(event.currentTarget.value)}
              onBlur={flush}
            />
          </label>
        </div>
      </ExtensionBlock>
      <ExtensionBlock
        ref={toolsRef}
        id="wa-extension-tools"
        title="Tools"
        badge="下一次 Agent run 生效"
      >
        {!sidepanel ? (
          <div className="wa-extension-block-title">
            <strong>Tools · 具名可调用能力</strong>
            <span className="wa-extension-count">下一次Agent run生效</span>
          </div>
        ) : null}
        <div className="wa-extension-hint">
          JS implementation 属于 Tool 实现。Agent 通过 manage_tools 读取与管理；保存这里仅替换
          Tools，保留现有 Skills。执行自定义 Tool 前，请先在 Chrome
          扩展详情开启“允许用户脚本”，并在“Agent 与安全 → Chrome
          原生授权与通知”中启用“增强页面控制”。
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
      </ExtensionBlock>
      <ExtensionBlock
        ref={skillsRef}
        id="wa-extension-skills"
        title="Skills · 流程指南"
        badge="草稿与发布"
        note="组合能力的步骤、前置条件与成功判据。Agent 通过 manage_skills 创建草稿、检查和发布；流程变更后需重新发布。保存仅替换 Skills，保留 Tools。"
      >
        <SkillGuidesEditor {...(siteKey === undefined ? {} : { siteKey })} />
      </ExtensionBlock>
      <div
        ref={scriptsRef}
        id="wa-extension-scripts"
        className={sidepanel ? "wa-set-hook-section" : "wa-extension-block"}
      >
        <LifecycleHooksView {...(siteOrigin === undefined ? {} : { siteOrigin })} />
        {!sidepanel ? (
          <div className="wa-info-band" role="note">
            <WebAssistIcon name="messageSquare" aria-hidden="true" />
            <span>
              生命周期脚本自动执行；可调用函数通过 call_script 按需执行，由 Agent
              根据结果推进任务。源码不是安全沙箱，提供页面、网络、GM、存储与工具能力；保存前进行静态预检，执行受现有权限与中止规则约束。
            </span>
          </div>
        ) : null}
      </div>
      <ExtensionBlock ref={memoryRef} id="wa-extension-memory" title="长期记忆">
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
              value={memorySiteKey ? (draft.siteMemory[memorySiteKey] ?? "") : ""}
              placeholder="- 本站操作流程：定位回复区域后插入…"
              spellCheck={false}
              onChange={(event) => {
                if (memorySiteKey)
                  setDraft({
                    ...draft,
                    siteMemory: { ...draft.siteMemory, [memorySiteKey]: event.currentTarget.value },
                  });
              }}
              onBlur={flush}
            />
          </label>
        </div>
      </ExtensionBlock>
      {!sidepanel ? (
        <div className="wa-extension-help">
          <WebAssistIcon name="messageSquare" aria-hidden="true" />
          <span>
            Agent 可在流程层及后用 memorize 自动追加，也可直接在此编辑。设置页 implementation
            默认使用 Web Assist 全权限，可操作页面、使用 GM API 与 runtime
            辅助函数；仅保存可信代码。
          </span>
        </div>
      ) : null}
    </SettingsSection>
  );
}

function ExtensionBlock({
  title,
  children,
  ref,
  id,
  badge,
  note,
}: {
  title: string;
  badge?: string;
  note?: string;
  children: ReactNode;
  ref: Ref<HTMLElement>;
  id: string;
}) {
  const sidepanel = useSettingsDesign();
  const heading = useId();
  if (!sidepanel)
    return (
      <section ref={ref} id={id} className="wa-extension-block">
        {children}
      </section>
    );
  return (
    <section ref={ref} id={id} className="wa-set-group" aria-labelledby={heading}>
      <h2 className="wa-set-group-title wa-set-extension-heading" id={heading}>
        <span>{title}</span>
        {badge ? <span className="wa-set-group-badge">{badge}</span> : null}
      </h2>
      <div className="wa-set-group-box">{children}</div>
      {note ? <p className="wa-set-group-note">{note}</p> : null}
    </section>
  );
}
