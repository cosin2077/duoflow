import { PRODUCT_NAME } from "@web-assist/brand";
import {
  CustomToolSchema,
  type ExtensionSettings,
  ExtensionSettingsSchema,
} from "@web-assist/contracts";
import { type ReactNode, type Ref, useEffect, useId, useMemo, useRef, useState } from "react";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { preferredScrollBehavior } from "../../platform/ui/reduced-motion";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import { AgentMemoriesPanel } from "./AgentMemoriesPanel";
import { buildCustomToolApproval, customToolApprovalSummary } from "./custom-tool-approval";
import { LifecycleHooksView } from "./LifecycleHooksView";
import { SettingsGroup, SettingsRow, SettingsSection, useSettingsDesign } from "./SettingsDesign";
import { SettingsSelect } from "./SettingsSelect";
import { SkillGuidesEditor } from "./SkillGuidesEditor";
import { useDebouncedCommit } from "./use-debounced-commit";

type ExtensionSection = "prompt" | "tools" | "skills" | "scripts" | "memory";

function normalizeSiteDomain(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const withScheme = /^https?:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withScheme);
    const host = parsed.hostname.toLowerCase();
    if (!host || !host.includes(".")) return undefined;
    return host;
  } catch {
    return undefined;
  }
}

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
  siteKey: propSiteKey,
  initialSection,
  siteOrigin: propSiteOrigin,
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
  const [skillSites, setSkillSites] = useState<string[]>([]);
  const [memorySites, setMemorySites] = useState<string[]>([]);
  const [hookSites, setHookSites] = useState<string[]>([]);
  const [addedSites, setAddedSites] = useState<string[]>([]);
  const [selectedSiteKey, setSelectedSiteKey] = useState<string | undefined>(propSiteKey);
  const [addingSite, setAddingSite] = useState(false);
  const [newSiteInput, setNewSiteInput] = useState("");
  const [newSiteError, setNewSiteError] = useState("");
  const [approvalResetRevision, setApprovalResetRevision] = useState(0);
  const approvalSequence = useRef(0);
  const { draft, setDraft, flush } = useDebouncedCommit({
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

  useEffect(() => {
    if (propSiteKey) setSelectedSiteKey(propSiteKey);
  }, [propSiteKey]);

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
    let active = true;
    const rpc = createChromeRpcClient();
    void rpc
      .call("settings.skills.sites", {})
      .then((sites) => {
        if (active && Array.isArray(sites)) {
          setSkillSites(sites.filter((item): item is string => typeof item === "string"));
        }
      })
      .catch(() => undefined);
    void rpc
      .call("settings.lifecycle-hooks.load", {})
      .then((hooks) => {
        if (!active || !Array.isArray(hooks)) return;
        const hosts = new Set<string>();
        for (const hook of hooks) {
          const scope = (hook as { scope?: { type?: string; origin?: string } })?.scope;
          if (scope?.type === "origin" && typeof scope.origin === "string") {
            const host = normalizeSiteDomain(scope.origin);
            if (host) hosts.add(host);
          }
        }
        setHookSites([...hosts].sort((a, b) => a.localeCompare(b)));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const knownSites = useMemo(() => {
    const sites = new Set<string>();
    if (propSiteKey) sites.add(propSiteKey);
    for (const [host, value] of Object.entries(draft.sitePrompts)) {
      if (value.trim()) sites.add(host);
    }
    for (const [host, value] of Object.entries(draft.systemPromptOverrides)) {
      if (value.trim()) sites.add(host);
    }
    for (const [host, value] of Object.entries(draft.siteToolsRaw)) {
      if (value.trim() && value.trim() !== "[]") sites.add(host);
    }
    for (const [host, value] of Object.entries(draft.siteMemory)) {
      if (value.trim()) sites.add(host);
    }
    for (const host of skillSites) sites.add(host);
    for (const host of memorySites) sites.add(host);
    for (const host of hookSites) sites.add(host);
    for (const host of addedSites) sites.add(host);
    return [...sites].sort((a, b) => {
      if (a === propSiteKey) return -1;
      if (b === propSiteKey) return 1;
      return a.localeCompare(b);
    });
  }, [
    addedSites,
    draft.siteMemory,
    draft.sitePrompts,
    draft.siteToolsRaw,
    draft.systemPromptOverrides,
    hookSites,
    memorySites,
    propSiteKey,
    skillSites,
  ]);

  useEffect(() => {
    if (!selectedSiteKey && knownSites.length > 0) {
      setSelectedSiteKey(knownSites[0]);
    }
  }, [knownSites, selectedSiteKey]);

  const siteKey = selectedSiteKey ?? propSiteKey;
  const siteOrigin = siteKey
    ? propSiteKey === siteKey && propSiteOrigin
      ? propSiteOrigin
      : `https://${siteKey}`
    : propSiteOrigin;
  const siteLabel = siteKey ?? "未选择站点";
  const memorySiteKey = siteKey ? new URL(`https://${siteKey}`).hostname : undefined;

  const siteTagsFor = (host: string): string[] => {
    const tags: string[] = [];
    if (host === propSiteKey) tags.push("当前页");
    if (draft.siteMemory[host]?.trim() || memorySites.includes(host)) tags.push("记忆");
    if (skillSites.includes(host)) tags.push("Skills");
    if (draft.siteToolsRaw[host]?.trim() && draft.siteToolsRaw[host]?.trim() !== "[]")
      tags.push("Tools");
    if (hookSites.includes(host)) tags.push("脚本");
    if (draft.sitePrompts[host]?.trim() || draft.systemPromptOverrides[host]?.trim())
      tags.push("指令");
    return tags;
  };

  const handleAddSite = () => {
    const normalized = normalizeSiteDomain(newSiteInput);
    if (!normalized) {
      setNewSiteError("请输入有效域名，例如 github.com 或 x.com");
      return;
    }
    setNewSiteError("");
    setAddedSites((current) => (current.includes(normalized) ? current : [...current, normalized]));
    setSelectedSiteKey(normalized);
    setNewSiteInput("");
    setAddingSite(false);
  };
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
        block: "start",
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
      )}
      {!sidepanel ? (
        <section className="wa-extension-site-bar" aria-label="站点作用域管理">
          <div className="wa-extension-site-bar-head">
            <div className="wa-extension-site-bar-meta">
              <span className="wa-extension-site-bar-title">查看范围</span>
              <fieldset className="wa-extension-site-pills" aria-label="已保存站点">
                <button
                  type="button"
                  aria-pressed={!siteKey}
                  className={`wa-extension-site-pill${!siteKey ? " is-active" : ""}`}
                  onClick={() => setSelectedSiteKey(undefined)}
                >
                  <span>仅全局</span>
                </button>
                {knownSites.map((host) => {
                  const tags = siteTagsFor(host);
                  const selected = host === siteKey;
                  return (
                    <button
                      key={host}
                      type="button"
                      aria-pressed={selected}
                      className={`wa-extension-site-pill${selected ? " is-active" : ""}`}
                      onClick={() => setSelectedSiteKey(host)}
                    >
                      <span className="wa-extension-site-pill-host">{host}</span>
                      {tags.length > 0 ? (
                        <span className="wa-extension-site-pill-tags">{tags.join(" · ")}</span>
                      ) : null}
                    </button>
                  );
                })}
              </fieldset>
            </div>
            <button
              type="button"
              className="wa-memory-action-btn"
              onClick={() => {
                setAddingSite((open) => !open);
                setNewSiteError("");
              }}
            >
              {addingSite ? "收起" : "+ 添加站点"}
            </button>
          </div>
          {addingSite ? (
            <div className="wa-extension-site-add">
              <input
                type="text"
                className={`wa-input-f${newSiteError ? " is-invalid" : ""}`}
                aria-label="添加站点域名"
                aria-invalid={Boolean(newSiteError)}
                placeholder="输入域名，如 x.com 或 github.com"
                value={newSiteInput}
                onChange={(event) => {
                  setNewSiteInput(event.currentTarget.value);
                  if (newSiteError) setNewSiteError("");
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleAddSite();
                  }
                }}
              />
              <button
                type="button"
                className="wa-settings-button wa-extension-site-add-btn"
                onClick={handleAddSite}
              >
                添加
              </button>
            </div>
          ) : knownSites.length === 0 ? (
            <p className="wa-extension-site-hint">
              对话中按站点生成的记忆、Skills、Tools 会自动归档到这里；当前展示全局配置。
            </p>
          ) : null}
          {newSiteError ? (
            <p className="wa-extension-site-error" role="alert">
              {newSiteError}
            </p>
          ) : null}
        </section>
      ) : null}
      {sidepanel || activeSection === "tools" ? (
        <ExtensionBlock
          ref={toolsRef}
          id="wa-extension-tools"
          title="Tools"
          badge="下一次 Agent run 生效"
        >
          {!sidepanel ? (
            <div className="wa-extension-block-title">
              <strong>Tools · 具名可调用能力</strong>
              <span className="wa-extension-count">下一次 Agent run 生效</span>
            </div>
          ) : null}
          <div className="wa-extension-hint">
            JS implementation 属于 Tool 实现。Agent 通过 manage_tools 读取与管理；保存这里仅替换
            Tools，保留现有 Skills。执行自定义 Tool 前，请先在 Chrome
            扩展详情开启“允许用户脚本”，并在“Agent 与安全 → 工具权限矩阵”中启用“启用 run_js 工具”。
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
            {sidepanel || siteKey ? (
              <CustomToolsEditor
                label={siteKey ? `站点工具 · ${siteKey}` : "站点工具（请先选择站点）"}
                accessibleLabel="本站工具 JSON"
                placeholder='[{"name":"my_site_tool","description":"本站工具说明","implementation":"async (args) => ({ ok: true })"}]'
                disabled={!siteKey}
                value={siteKey ? (draft.siteToolsRaw[siteKey] ?? "") : ""}
                onChange={(value) => saveSite("siteToolsRaw", value)}
                onBlur={flush}
              />
            ) : null}
          </div>
        </ExtensionBlock>
      ) : null}
      {sidepanel || activeSection === "skills" ? (
        <ExtensionBlock
          ref={skillsRef}
          id="wa-extension-skills"
          title="Skills · 流程指南"
          badge="草稿与发布"
          note="组合能力的步骤、前置条件与 Markdown 指南。Agent 通过 manage_skills 创建草稿、检查和发布；流程变更后需重新发布。保存仅替换 Skills，保留 Tools。"
        >
          <SkillGuidesEditor {...(siteKey === undefined ? {} : { siteKey })} />
        </ExtensionBlock>
      ) : null}
      {sidepanel || activeSection === "prompt" ? (
        <ExtensionBlock ref={promptRef} id="wa-extension-prompt" title="用户指令">
          {!sidepanel ? (
            <div className="wa-extension-block-title">
              <strong>System Prompt · 用户指令</strong>
              <span className="wa-extension-count">全局与站点叠加</span>
            </div>
          ) : null}
          {siteKey && Object.hasOwn(draft.systemPromptOverrides, siteKey) ? (
            <div className="wa-hint" role="note">
              历史本站替代指令：{draft.systemPromptOverrides[siteKey]}
              。编辑本站指令将迁移为全局与本站叠加。
            </div>
          ) : null}
          <div className="wa-extension-grid">
            <label className="wa-extension-field">
              <span>全局用户指令</span>
              <textarea
                className="wa-input-f wa-textarea"
                aria-label="全局用户指令"
                value={draft.systemPrompt}
                placeholder="例如：回答时先列要点再展开；操作页面先说明影响…"
                spellCheck={false}
                onChange={(event) =>
                  setDraft({ ...draft, systemPrompt: event.currentTarget.value })
                }
                onBlur={flush}
              />
            </label>
            {sidepanel || siteKey ? (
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
            ) : null}
          </div>
        </ExtensionBlock>
      ) : null}
      {sidepanel || activeSection === "scripts" ? (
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
      ) : null}
      {sidepanel || activeSection === "memory" ? (
        <ExtensionBlock ref={memoryRef} id="wa-extension-memory" title="长期记忆">
          <AgentMemoriesPanel siteKey={siteKey} onSitesDiscovered={setMemorySites} />
          {!sidepanel ? (
            <div className="wa-extension-block-title">
              <strong>手动补充长期记忆</strong>
              <span className="wa-extension-count">静态偏好文本</span>
            </div>
          ) : null}
          <div className="wa-extension-grid">
            <label className="wa-extension-field">
              <span>长期记忆 · 全局</span>
              <textarea
                className="wa-input-f wa-textarea wa-memory-textarea"
                aria-label="全局长期记忆"
                value={draft.globalMemory}
                placeholder={"- 用户偏好：TypeScript + pnpm\n- 全局常用流程说明…"}
                spellCheck={false}
                onChange={(event) =>
                  setDraft({ ...draft, globalMemory: event.currentTarget.value })
                }
                onBlur={flush}
              />
            </label>
            {sidepanel || siteKey ? (
              <label className="wa-extension-field">
                <span>{siteKey ? `长期记忆 · ${siteKey}` : "长期记忆 · 未选择站点"}</span>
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
                        siteMemory: {
                          ...draft.siteMemory,
                          [memorySiteKey]: event.currentTarget.value,
                        },
                      });
                  }}
                  onBlur={flush}
                />
              </label>
            ) : null}
          </div>
        </ExtensionBlock>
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
