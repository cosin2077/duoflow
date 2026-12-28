import {
  CustomToolSchema,
  type ExtensionSettings,
  ExtensionSettingsSchema,
} from "@duoflow/contracts";
import { MessageSquare, Puzzle } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import { preferredScrollBehavior } from "../../platform/ui/reduced-motion";
import { AgentMemoriesPanel } from "./AgentMemoriesPanel";
import { buildCustomToolApproval, customToolApprovalSummary } from "./custom-tool-approval";
import { LifecycleHooksView } from "./LifecycleHooksView";
import { SettingsSection } from "./SettingsDesign";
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
  cognitiveMemoryEnabled,
  onCognitiveMemoryChange,
  siteKey: propSiteKey,
  initialSection,
  siteOrigin: propSiteOrigin,
  onSave,
  resetSignal,
}: {
  settings: ExtensionSettings;
  cognitiveMemoryEnabled?: boolean;
  onCognitiveMemoryChange?(enabled: boolean): void;
  siteKey?: string;
  siteOrigin?: string;
  initialSection?: "tools" | "memory";
  onSave(settings: ExtensionSettings): void;
  resetSignal?: number;
}) {
  const confirmDialog = useConfirmDialog();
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
          if (next.manifest.tools.length > 0 && current.capabilityHash !== next.capabilityHash) {
            const approved = await confirmDialog(customToolApprovalSummary(next));
            if (sequence !== approvalSequence.current) return;
            if (!approved) {
              setApprovalResetRevision((revision) => revision + 1);
              return;
            }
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
    if (draft.sitePrompts[host]?.trim()) tags.push("指令");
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
  useEffect(() => {
    if (initialSection) setActiveSection(initialSection);
  }, [initialSection]);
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
    setDraft({
      ...draft,
      sitePrompts: { ...draft.sitePrompts, [siteKey]: value },
    });
  };
  const { t, locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="extensions-title"
      data-settings-section="extensions"
      title={t("settings.extensions.title")}
      heading={
        <header className="wa-section-heading">
          <Puzzle size={16} strokeWidth={1.75} aria-hidden="true" />
          <h2 id="extensions-title">{t("settings.extensions.title")}</h2>
        </header>
      }
    >
      <nav
        className="wa-settings-tabs"
        aria-label={isZh ? "扩展配置导航" : "Extensions navigation"}
      >
        {(
          [
            ["tools", "Tools"],
            ["skills", "Skills"],
            ["prompt", "System Prompt"],
            ["scripts", t("settings.extensions.tabScripts")],
            ["memory", t("settings.extensions.tabMemories")],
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
      <section
        className="wa-extension-site-bar"
        aria-label={isZh ? "站点作用域管理" : "Site scope management"}
      >
        <div className="wa-extension-site-bar-head">
          <div className="wa-extension-site-bar-meta">
            <span className="wa-extension-site-bar-title">
              {t("settings.extensions.scopeLabel")}
            </span>
            <fieldset
              className="wa-extension-site-pills"
              aria-label={isZh ? "已保存站点" : "Saved sites"}
            >
              <button
                type="button"
                aria-pressed={!siteKey}
                className={`wa-extension-site-pill${!siteKey ? " is-active" : ""}`}
                onClick={() => setSelectedSiteKey(undefined)}
              >
                <span>{t("settings.extensions.scopeGlobalOnly")}</span>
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
            className="wa-memory-action-btn wa-extension-add-site-btn"
            onClick={() => {
              setAddingSite((open) => !open);
              setNewSiteError("");
            }}
          >
            {addingSite ? t("chat.collapseText") : `+ ${t("settings.extensions.addSite")}`}
          </button>
        </div>
        {addingSite ? (
          <div className="wa-extension-site-add">
            <input
              type="text"
              className={`wa-input-f${newSiteError ? " is-invalid" : ""}`}
              aria-label={isZh ? "添加站点域名" : "Add site domain"}
              aria-invalid={Boolean(newSiteError)}
              placeholder={
                isZh
                  ? "输入域名，如 x.com 或 github.com"
                  : "Enter a domain, e.g. x.com or github.com"
              }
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
              {isZh ? "添加" : "Add"}
            </button>
          </div>
        ) : knownSites.length === 0 ? (
          <p className="wa-extension-site-hint">
            {isZh
              ? "对话中按站点生成的记忆、Skills、Tools 会自动归档到这里；当前展示全局配置。"
              : "Per-site memories, Skills, and Tools created during chats appear here automatically. Showing global configuration."}
          </p>
        ) : null}
        {newSiteError ? (
          <p className="wa-extension-site-error" role="alert">
            {newSiteError}
          </p>
        ) : null}
      </section>
      {activeSection === "tools" ? (
        <ExtensionBlock ref={toolsRef} id="wa-extension-tools">
          <div className="wa-extension-block-title">
            <strong>{isZh ? "Tools · 具名可调用能力" : "Tools · Named callable actions"}</strong>
            <span className="wa-extension-count">{t("settings.extensions.nextRunEffect")}</span>
          </div>
          <div className="wa-extension-hint">
            {isZh
              ? "JS implementation 属于 Tool 实现。Agent 通过 manage_tools 读取与管理；保存这里仅替换 Tools，保留现有 Skills。执行自定义 Tool 前，请先在 Chrome 扩展详情开启“允许用户脚本”，并在“Agent 安全护栏 → 工具权限矩阵”中启用“启用 run_js 工具”。"
              : "JavaScript implementations define custom Tools managed via manage_tools. Saving here updates Tools without removing Skills. To run custom JS tools, enable “Allow User Scripts” in Chrome extension details and turn on run_js in Agent & Safety."}
          </div>
          <div className="wa-extension-grid">
            <CustomToolsEditor
              label={isZh ? "全局工具" : "Global tools"}
              accessibleLabel={isZh ? "全局工具 JSON" : "Global tools JSON"}
              placeholder={
                isZh
                  ? '[{"name":"my_global_tool","description":"全局工具说明","implementation":"async (args) => ({ ok: true })"}]'
                  : '[{"name":"my_global_tool","description":"Global tool description","implementation":"async (args) => ({ ok: true })"}]'
              }
              value={draft.globalToolsRaw}
              onChange={(globalToolsRaw) => setDraft({ ...draft, globalToolsRaw })}
              onBlur={flush}
            />
            {siteKey ? (
              <CustomToolsEditor
                label={isZh ? `站点工具 · ${siteKey}` : `Site tools · ${siteKey}`}
                accessibleLabel={isZh ? "本站工具 JSON" : "Site tools JSON"}
                placeholder={
                  isZh
                    ? '[{"name":"my_site_tool","description":"本站工具说明","implementation":"async (args) => ({ ok: true })"}]'
                    : '[{"name":"my_site_tool","description":"Site tool description","implementation":"async (args) => ({ ok: true })"}]'
                }
                value={draft.siteToolsRaw[siteKey] ?? ""}
                onChange={(value) => saveSite("siteToolsRaw", value)}
                onBlur={flush}
              />
            ) : null}
          </div>
        </ExtensionBlock>
      ) : null}
      {activeSection === "skills" ? (
        <ExtensionBlock ref={skillsRef} id="wa-extension-skills">
          <SkillGuidesEditor {...(siteKey === undefined ? {} : { siteKey })} />
        </ExtensionBlock>
      ) : null}
      {activeSection === "prompt" ? (
        <ExtensionBlock ref={promptRef} id="wa-extension-prompt">
          <div className="wa-extension-block-title">
            <strong>
              {isZh ? "System Prompt · 用户指令" : "System Prompt · Custom instructions"}
            </strong>
            <span className="wa-extension-count">
              {isZh ? "全局与站点叠加" : "Global + site combined"}
            </span>
          </div>
          <div className="wa-extension-grid">
            <label className="wa-extension-field">
              <span>{isZh ? "全局用户指令" : "Global instructions"}</span>
              <textarea
                className="wa-input-f wa-textarea"
                aria-label={isZh ? "全局用户指令" : "Global instructions"}
                value={draft.systemPrompt}
                placeholder={
                  isZh
                    ? "例如：回答时先列要点再展开；操作页面先说明影响…"
                    : "e.g., Lead with bullet takeaways; explain impact before editing a page…"
                }
                spellCheck={false}
                onChange={(event) =>
                  setDraft({ ...draft, systemPrompt: event.currentTarget.value })
                }
                onBlur={flush}
              />
            </label>
            {siteKey ? (
              <label className="wa-extension-field">
                <span>{isZh ? `站点配置 · ${siteLabel}` : `Site instructions · ${siteLabel}`}</span>
                <textarea
                  className="wa-input-f wa-textarea"
                  value={draft.sitePrompts[siteKey] ?? ""}
                  placeholder={
                    isZh
                      ? "例如：本站回答必须引用页面内数据…"
                      : "e.g., Always cite on-page figures for this site…"
                  }
                  spellCheck={false}
                  onChange={(event) => updateSitePrompt(event.currentTarget.value)}
                  onBlur={flush}
                />
              </label>
            ) : null}
          </div>
        </ExtensionBlock>
      ) : null}
      {activeSection === "scripts" ? (
        <div ref={scriptsRef} id="wa-extension-scripts" className="wa-extension-block">
          <LifecycleHooksView {...(siteOrigin === undefined ? {} : { siteOrigin })} />
          <div className="wa-info-band" role="note">
            <MessageSquare size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {isZh
                ? "生命周期脚本自动执行；可调用函数通过 call_script 按需执行，由 Agent 根据结果推进任务。源码不是安全沙箱，提供页面、网络、GM、存储与工具能力；保存前进行静态预检，执行受现有权限与中止规则约束。"
                : "Lifecycle scripts run automatically; callable functions run on demand via call_script. Scripts are not sandboxed and can access page, network, GM storage, and approved tools; static checks run before saving and execution follows your permission & stop rules."}
            </span>
          </div>
        </div>
      ) : null}
      {activeSection === "memory" ? (
        <ExtensionBlock ref={memoryRef} id="wa-extension-memory">
          <AgentMemoriesPanel
            siteKey={siteKey}
            onSitesDiscovered={setMemorySites}
            {...(cognitiveMemoryEnabled === undefined ? {} : { cognitiveMemoryEnabled })}
            {...(onCognitiveMemoryChange === undefined ? {} : { onCognitiveMemoryChange })}
          />
          <div className="wa-extension-block-title">
            <strong>{isZh ? "手动补充长期记忆" : "Manual long-term memory"}</strong>
            <span className="wa-extension-count">
              {isZh
                ? "静态只读偏好（Agent 无法经 manage_memory 修改）"
                : "Static read-only preferences (Agent cannot edit via manage_memory)"}
            </span>
          </div>
          <div className="wa-extension-grid">
            <label className="wa-extension-field">
              <span>{isZh ? "长期记忆 · 全局" : "Long-term memory · Global"}</span>
              <textarea
                className="wa-input-f wa-textarea wa-memory-textarea"
                aria-label={isZh ? "全局长期记忆" : "Global long-term memory"}
                value={draft.globalMemory}
                placeholder={
                  isZh
                    ? "- 用户偏好：TypeScript + pnpm\n- 全局常用流程说明…"
                    : "- Preferences: TypeScript + pnpm\n- Common cross-site workflows…"
                }
                spellCheck={false}
                onChange={(event) =>
                  setDraft({ ...draft, globalMemory: event.currentTarget.value })
                }
                onBlur={flush}
              />
            </label>
            {siteKey ? (
              <label className="wa-extension-field">
                <span>{isZh ? `长期记忆 · ${siteKey}` : `Long-term memory · ${siteKey}`}</span>
                <textarea
                  className="wa-input-f wa-textarea wa-memory-textarea"
                  aria-label={isZh ? "本站长期记忆" : "Site long-term memory"}
                  value={memorySiteKey ? (draft.siteMemory[memorySiteKey] ?? "") : ""}
                  placeholder={
                    isZh
                      ? "- 本站操作流程：定位回复区域后插入…"
                      : "- Site workflow: locate reply field before inserting…"
                  }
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
  children,
  ref,
  id,
}: {
  children: ReactNode;
  ref: Ref<HTMLElement>;
  id: string;
}) {
  return (
    <section ref={ref} id={id} className="wa-extension-block">
      {children}
    </section>
  );
}
