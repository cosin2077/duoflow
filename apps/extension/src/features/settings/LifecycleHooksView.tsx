import { PRODUCT_NAME } from "@duoflow/brand";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import {
  LIFECYCLE_HOOK_TRIGGERS,
  type LifecycleHook,
  LifecycleHookInputSchema,
  type LifecycleHookTrigger,
} from "../agent/lifecycle-hooks";
import { SettingsGroup, SettingsRow, useSettingsDesign } from "./SettingsDesign";

const triggerLabels: Record<LifecycleHookTrigger, string> = {
  document_start: "文档开始",
  dom_ready: "DOM 就绪",
  elements_available: "元素可用",
  spa_navigation: "SPA 导航",
  pageshow: "页面显示",
};

// defaultSource is model-facing hook source, so the product name is interpolated at
// construction time instead of referencing a module binding the hook script cannot see.
const defaultSource = `async ({ document, notify }) => {
  await notify({ title: ${JSON.stringify(`${PRODUCT_NAME} Hook`)}, text: document.title, timeout: 6000 });
}`;

type Draft = {
  type: "lifecycle" | "callable";
  description: string;
  parameters: string;
  name: string;
  scope: "global" | "site";
  triggers: LifecycleHookTrigger[];
  source: string;
  executionWorld: "MAIN" | "USER_SCRIPT";
  connectOrigins: string;
  allowedToolNames: string[];
  enabled: boolean;
};

interface HookToolSummary {
  name: string;
  description: string;
  effect: string;
  risk: string;
}

interface HookToolAuditEntry {
  at: number;
  hookId: string;
  hookName: string;
  toolName: string;
  outcome: "approved" | "denied" | "succeeded" | "failed";
  detail?: string;
}

const auditLabels: Record<HookToolAuditEntry["outcome"], string> = {
  approved: "已批准",
  denied: "已拒绝",
  succeeded: "已完成",
  failed: "失败",
};

function draftFromHook(hook?: LifecycleHook, siteOrigin?: string): Draft {
  if (!hook) {
    return {
      type: "lifecycle",
      description: "",
      parameters: JSON.stringify(
        { type: "object", properties: {}, additionalProperties: false },
        null,
        2,
      ),
      name: "新建页面脚本",
      scope: siteOrigin === undefined ? "global" : "site",
      triggers: ["dom_ready"],
      source: defaultSource,
      executionWorld: "MAIN",
      connectOrigins: "",
      allowedToolNames: [],
      enabled: true,
    };
  }
  return {
    type: hook.type ?? "lifecycle",
    description: hook.description ?? "",
    parameters: JSON.stringify(
      hook.parameters ?? { type: "object", properties: {}, additionalProperties: false },
      null,
      2,
    ),
    name: hook.name,
    scope: typeof hook.scope === "string" || hook.scope.type === "global" ? "global" : "site",
    triggers: [...hook.triggers],
    source: hook.source,
    executionWorld: hook.executionWorld,
    connectOrigins: hook.connectOrigins.join("\n"),
    allowedToolNames: [...hook.allowedToolNames],
    enabled: hook.enabled,
  };
}

function createHookId(): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replaceAll("-", "")
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `hook_${suffix}`.slice(0, 64);
}

const UNTITLED_SCRIPT_NAME = "新建页面脚本";

/**
 * Every "新建脚本" draft starts with the same name, so saving without renaming produced a list of
 * indistinguishable rows. Pick the first free suffix (`新建页面脚本 2`, `3`, ...) at the moment the
 * draft is opened; an explicit name chosen by the user is never rewritten.
 */
export function uniqueScriptName(base: string, taken: readonly string[]): string {
  const names = new Set(taken);
  if (!names.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const candidate = `${base} ${index}`;
    if (!names.has(candidate)) return candidate;
  }
}

function scopeLabel(hook: LifecycleHook): string {
  if (typeof hook.scope === "string" || hook.scope.type === "global") return "全局 · 所有网站";
  return `本站 · ${hook.scope.origin}`;
}

export function LifecycleHooksView({ siteOrigin }: { siteOrigin?: string }) {
  const sidepanel = useSettingsDesign();
  const rpc = useMemo(() => createChromeRpcClient(), []);
  const confirmDialog = useConfirmDialog();
  const [hooks, setHooks] = useState<LifecycleHook[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [draft, setDraft] = useState<Draft>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toolCatalog, setToolCatalog] = useState<HookToolSummary[]>([]);
  const [auditEntries, setAuditEntries] = useState<HookToolAuditEntry[]>([]);
  const [pendingReview, setPendingReview] = useState<
    { hook: LifecycleHook; next: LifecycleHook[] } | undefined
  >();

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const value = await rpc.call<unknown>("settings.lifecycle-hooks.load", {});
      const parsed = Array.isArray(value)
        ? value.flatMap((item) => {
            const result = LifecycleHookInputSchema.safeParse(item);
            return result.success ? [result.data as LifecycleHook] : [];
          })
        : [];
      setHooks(parsed);
      setSelectedId((current) => (parsed.some((hook) => hook.id === current) ? current : ""));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取 JS 脚本失败");
    } finally {
      setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void rpc
      .call<unknown>("settings.lifecycle-hooks.tools", {})
      .then((value) => {
        if (!Array.isArray(value)) return;
        setToolCatalog(
          value.flatMap((item) => {
            if (typeof item !== "object" || item === null) return [];
            const candidate = item as Partial<HookToolSummary>;
            return typeof candidate.name === "string" &&
              typeof candidate.description === "string" &&
              typeof candidate.effect === "string" &&
              typeof candidate.risk === "string"
              ? [candidate as HookToolSummary]
              : [];
          }),
        );
      })
      .catch(() => setToolCatalog([]));
  }, [rpc]);

  const selected = hooks.find((hook) => hook.id === selectedId);

  useEffect(() => {
    if (!selected?.id) {
      setAuditEntries([]);
      return;
    }
    void rpc
      .call<unknown>("settings.lifecycle-hooks.audit", { hookId: selected.id })
      .then((value) => setAuditEntries(Array.isArray(value) ? (value as HookToolAuditEntry[]) : []))
      .catch(() => setAuditEntries([]));
  }, [rpc, selected?.id]);

  const updateDraft = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => (current === undefined ? current : { ...current, [key]: value }));

  /** A fresh draft whose default name does not collide with the scripts already stored. */
  const newDraft = () =>
    setDraft({
      ...draftFromHook(undefined, siteOrigin),
      name: uniqueScriptName(
        UNTITLED_SCRIPT_NAME,
        hooks.map((hook) => hook.name),
      ),
    });

  const persist = async (next: LifecycleHook[], deletedIds: string[] = []) => {
    await rpc.call("settings.lifecycle-hooks.save", {
      hooks: next,
      ...(deletedIds.length === 0 ? {} : { deletedIds }),
    });
    setHooks(next);
  };

  const saveDraft = async () => {
    if (
      !draft ||
      draft.name.trim() === "" ||
      (draft.type === "lifecycle" && draft.triggers.length === 0) ||
      draft.source.trim() === ""
    ) {
      setError("请填写脚本名称和源码；生命周期脚本至少选择一个触发器");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const now = Date.now();
      const existing = selected;
      const fallbackOrigin =
        typeof location !== "undefined" && /^https?:$/u.test(location.protocol)
          ? location.origin
          : "";
      const origin = siteOrigin ?? fallbackOrigin;
      const existingScope = existing?.scope;
      // Opening the draft already disambiguated the default name; this catches a user who typed
      // it back or a draft built from another entry point.
      const name = uniqueScriptName(
        draft.name.trim(),
        hooks.filter((hook) => hook.id !== existing?.id).map((hook) => hook.name),
      );
      const input = {
        type: draft.type,
        ...(draft.type === "callable"
          ? { description: draft.description, parameters: JSON.parse(draft.parameters) }
          : {}),
        id: existing?.id ?? createHookId(),
        name,
        scope:
          existingScope !== undefined
            ? existingScope
            : draft.scope === "global" || !origin
              ? "global"
              : { type: "origin" as const, origin },
        triggers: draft.type === "callable" ? [] : draft.triggers,
        source: draft.source,
        executionWorld: draft.executionWorld,
        connectOrigins: draft.connectOrigins
          .split(/\r?\n/u)
          .map((origin) => origin.trim())
          .filter(Boolean),
        allowedToolNames: [...new Set(draft.allowedToolNames)].sort(),
        options: existing?.options ?? {
          debounceMs: 200,
          timeoutMs: 10_000,
          maxRunsPerDocument: 100,
        },
        enabled: draft.enabled,
        revision: existing?.revision === undefined ? 1 : existing.revision + 1,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      const normalized = LifecycleHookInputSchema.parse(input) as LifecycleHook;
      const next = existing
        ? hooks.map((hook) => (hook.id === existing.id ? normalized : hook))
        : [...hooks, normalized];
      setPendingReview({ hook: normalized, next });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存 JS 脚本失败");
    } finally {
      setBusy(false);
    }
  };

  const confirmSave = async () => {
    if (!pendingReview) return;
    setBusy(true);
    setError("");
    try {
      await persist(pendingReview.next);
      setSelectedId(pendingReview.hook.id);
      setDraft(undefined);
      setPendingReview(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存 JS 脚本失败");
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (hook: LifecycleHook) => {
    setBusy(true);
    setError("");
    try {
      await persist(
        hooks.map((item) =>
          item.id === hook.id
            ? {
                ...item,
                enabled: !item.enabled,
                revision: item.revision + 1,
                updatedAt: Date.now(),
              }
            : item,
        ),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新脚本状态失败");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (hook: LifecycleHook) => {
    if (!(await confirmDialog(`删除脚本“${hook.name}”？`))) return;
    setBusy(true);
    setError("");
    try {
      await persist(
        hooks.filter((item) => item.id !== hook.id),
        hook.id === undefined ? [] : [hook.id],
      );
      setSelectedId("");
      setDraft(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除 JS 脚本失败");
    } finally {
      setBusy(false);
    }
  };

  const hookContent = (
    <>
      <div className="wa-hook-list" aria-live="polite">
        {loading ? <div className="wa-hook-empty">正在读取当前页面适用的 JS 脚本…</div> : null}
        {!loading && error && hooks.length === 0 ? (
          <div className="wa-hook-empty wa-hook-empty-error">{error}</div>
        ) : null}
        {!loading && !error && hooks.length === 0 ? (
          <div className="wa-hook-empty">
            <strong>还没有适用的 JS 脚本</strong>
            <span>可以新建生命周期脚本或可调用函数，也可以让 Agent 通过 manage_scripts 创建。</span>
          </div>
        ) : null}
        {hooks.map((hook) => (
          <div className={`wa-hook-row${hook.id === selectedId ? " is-active" : ""}`} key={hook.id}>
            <div className="wa-hook-row-copy">
              <strong>{hook.name}</strong>
              <span>
                {scopeLabel(hook)} ·{" "}
                {hook.type === "callable"
                  ? "Agent 按需调用"
                  : hook.triggers.map((trigger) => triggerLabels[trigger]).join("、")}{" "}
                · {hook.executionWorld === "USER_SCRIPT" ? "扩展隔离世界" : "页面主世界"}
              </span>
            </div>
            <span className={`wa-hook-row-state${hook.enabled ? "" : " is-disabled"}`}>
              {hook.enabled ? (hook.type === "callable" ? "已启用" : "运行中") : "已停用"}
            </span>
            <div className="wa-hook-row-actions">
              <button
                className={sidepanel ? "wa-set-btn" : "wa-settings-button"}
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  setSelectedId(hook.id ?? "");
                  setDraft(undefined);
                }}
              >
                查看
              </button>
              <button
                className={sidepanel ? "wa-set-btn" : "wa-settings-button"}
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  setSelectedId(hook.id ?? "");
                  setDraft(draftFromHook(hook));
                }}
              >
                编辑
              </button>
              <button
                className={sidepanel ? "wa-set-btn" : "wa-settings-button"}
                type="button"
                disabled={busy}
                onClick={(event) => {
                  event.stopPropagation();
                  void toggle(hook);
                }}
              >
                {hook.enabled ? "停用" : "启用"}
              </button>
              <button
                className={sidepanel ? "wa-set-btn" : "wa-settings-button"}
                type="button"
                disabled={busy}
                onClick={(event) => {
                  event.stopPropagation();
                  void remove(hook);
                }}
              >
                删除
              </button>
            </div>
          </div>
        ))}
      </div>
      {selected || draft ? (
        <div className="wa-hook-editor">
          <div className="wa-hook-editor-head">
            <div className="wa-hook-editor-title">
              <strong>
                {draft ? (selected ? selected.name : "新建 JS 脚本") : selected?.name}
              </strong>
              <span>{draft ? "尚未保存" : selected ? scopeLabel(selected) : ""}</span>
            </div>
            <div className="wa-hook-editor-head-actions">
              <button
                className={sidepanel ? "wa-set-btn" : "wa-settings-button"}
                type="button"
                onClick={() =>
                  setDraft(draft ? undefined : selected ? draftFromHook(selected) : undefined)
                }
              >
                {draft ? "预览" : "编辑"}
              </button>
            </div>
          </div>
          {draft ? (
            <div className="wa-hook-editor-form">
              <label className="wa-extension-field">
                <span>脚本名称</span>
                <input
                  className="wa-input-f"
                  value={draft.name}
                  maxLength={100}
                  onChange={(event) => updateDraft("name", event.currentTarget.value)}
                />
              </label>
              <div className="wa-extension-field">
                <span>执行方式</span>
                <div className="wa-hook-options">
                  {(["lifecycle", "callable"] as const).map((type) => (
                    <label className="wa-hook-option" key={type}>
                      <input
                        type="radio"
                        name="wa-script-type"
                        checked={draft.type === type}
                        onChange={() =>
                          setDraft({
                            ...draft,
                            type,
                            triggers: type === "callable" ? [] : ["dom_ready"],
                            source:
                              draft.source === defaultSource && type === "callable"
                                ? "async (args, { runtime, signal }) => {\n  return { ok: true, args, runtime: runtime.kind, aborted: signal.aborted };\n}"
                                : draft.source,
                          })
                        }
                      />
                      {type === "callable" ? "Agent 按需调用" : "页面生命周期"}
                    </label>
                  ))}
                </div>
              </div>
              {draft.type === "callable" ? (
                <>
                  <label className="wa-extension-field">
                    <span>函数说明</span>
                    <textarea
                      className="wa-input-f wa-textarea"
                      aria-label="函数说明"
                      value={draft.description}
                      maxLength={2000}
                      onChange={(event) => updateDraft("description", event.currentTarget.value)}
                    />
                  </label>
                  <label className="wa-extension-field">
                    <span>输入参数 · JSON Schema</span>
                    <textarea
                      className="wa-input-f wa-textarea wa-hook-source"
                      aria-label="可调用函数参数 JSON Schema"
                      value={draft.parameters}
                      spellCheck={false}
                      onChange={(event) => updateDraft("parameters", event.currentTarget.value)}
                    />
                    <small>
                      参数作为第一个入参，运行时和中止信号作为第二个入参；函数返回 JSON 结果。
                    </small>
                  </label>
                </>
              ) : null}
              <div className="wa-extension-field">
                <span>作用域</span>
                <div className="wa-hook-options">
                  <label className="wa-hook-option">
                    <input
                      type="radio"
                      name="wa-hook-scope"
                      checked={draft.scope === "global"}
                      onChange={() => updateDraft("scope", "global")}
                    />
                    全局 · 所有网站
                  </label>
                  <label className="wa-hook-option">
                    <input
                      type="radio"
                      name="wa-hook-scope"
                      disabled={!siteOrigin}
                      checked={draft.scope === "site"}
                      onChange={() => updateDraft("scope", "site")}
                    />
                    本站 · {siteOrigin ?? "当前页面不可用"}
                  </label>
                </div>
              </div>
              {draft.type === "lifecycle" ? (
                <div className="wa-extension-field">
                  <span>生命周期触发器</span>
                  <div className="wa-hook-options">
                    {LIFECYCLE_HOOK_TRIGGERS.map((trigger) => (
                      <label className="wa-hook-option" key={trigger}>
                        <input
                          type="checkbox"
                          checked={draft.triggers.includes(trigger)}
                          onChange={(event) =>
                            updateDraft(
                              "triggers",
                              event.currentTarget.checked
                                ? [...draft.triggers, trigger]
                                : draft.triggers.filter((item) => item !== trigger),
                            )
                          }
                        />
                        {triggerLabels[trigger]}
                      </label>
                    ))}
                  </div>
                </div>
              ) : null}
              <div className="wa-extension-field">
                <span>执行环境</span>
                <div className="wa-hook-options">
                  <label className="wa-hook-option">
                    <input
                      type="radio"
                      name="wa-hook-execution-world"
                      checked={draft.executionWorld === "MAIN"}
                      onChange={() => updateDraft("executionWorld", "MAIN")}
                    />
                    页面主世界
                  </label>
                  <label className="wa-hook-option">
                    <input
                      type="radio"
                      name="wa-hook-execution-world"
                      checked={draft.executionWorld === "USER_SCRIPT"}
                      onChange={() => updateDraft("executionWorld", "USER_SCRIPT")}
                    />
                    扩展隔离世界
                  </label>
                </div>
              </div>
              {draft.executionWorld === "USER_SCRIPT" ? (
                <>
                  <label className="wa-extension-field">
                    <span>允许 gmFetch 的精确 origin（每行一个）</span>
                    <textarea
                      className="wa-input-f wa-textarea wa-hook-origins"
                      value={draft.connectOrigins}
                      onChange={(event) => updateDraft("connectOrigins", event.currentTarget.value)}
                      placeholder="https://api.example.com"
                      spellCheck={false}
                    />
                  </label>
                  <div className="wa-extension-field">
                    <span>逐项授权可直接调用的工具</span>
                    <small>默认关闭。Hook 每次调用都需在通知中确认，只能用内置工具。</small>
                    <div className="wa-hook-tool-list">
                      {toolCatalog.map((tool) => (
                        <label className="wa-hook-option" key={tool.name}>
                          <input
                            type="checkbox"
                            checked={draft.allowedToolNames.includes(tool.name)}
                            onChange={(event) =>
                              updateDraft(
                                "allowedToolNames",
                                event.currentTarget.checked
                                  ? [...draft.allowedToolNames, tool.name]
                                  : draft.allowedToolNames.filter((name) => name !== tool.name),
                              )
                            }
                          />
                          <span>
                            <code>{tool.name}</code> · {tool.description} · {tool.effect}/
                            {tool.risk}
                          </span>
                        </label>
                      ))}
                      {toolCatalog.length === 0 ? (
                        <span>工具清单暂时不可用；调用授权保持关闭。</span>
                      ) : null}
                    </div>
                  </div>
                </>
              ) : null}
              <label className="wa-extension-field">
                <span>完整函数源码</span>
                <textarea
                  className="wa-input-f wa-textarea wa-hook-source"
                  value={draft.source}
                  onChange={(event) => updateDraft("source", event.currentTarget.value)}
                  spellCheck={false}
                />
              </label>
              <label className="wa-shortcut-check-row">
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(event) => updateDraft("enabled", event.currentTarget.checked)}
                />
                <span>保存后启用</span>
              </label>
              <div className="wa-hook-editor-footer">
                <span className={`wa-hint${error ? " wa-hook-editor-error" : ""}`}>
                  {error ||
                    (draft.executionWorld === "USER_SCRIPT"
                      ? "隔离世界需要启用增强页面控制；GM 存储按 Hook 隔离，网络请求只访问上方 origin。"
                      : "脚本在页面主世界访问 DOM，无法读取扩展存储或绕过页面 CORS。请确认源码可信。")}
                </span>
                <div className="wa-hook-editor-buttons">
                  <button
                    className={sidepanel ? "wa-set-btn" : "wa-settings-button"}
                    type="button"
                    onClick={() => setDraft(undefined)}
                  >
                    取消
                  </button>
                  <button
                    className={sidepanel ? "wa-set-btn" : "wa-settings-button wa-primary-command"}
                    type="button"
                    disabled={busy}
                    onClick={() => void saveDraft()}
                  >
                    保存脚本
                  </button>
                </div>
              </div>
              {pendingReview ? (
                <section
                  className="wa-hook-save-review"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="wa-hook-save-review-title"
                >
                  <h3 id="wa-hook-save-review-title">确认保存并授权页面脚本</h3>
                  <p>
                    {pendingReview.hook.name} · {scopeLabel(pendingReview.hook)} ·
                    {pendingReview.hook.type === "callable"
                      ? "仅通过 call_script 按需调用"
                      : pendingReview.hook.triggers
                          .map((trigger) => triggerLabels[trigger])
                          .join("、")}{" "}
                    ·
                    {pendingReview.hook.executionWorld === "USER_SCRIPT"
                      ? "扩展隔离世界"
                      : "页面主世界"}
                  </p>
                  <p>允许 gmFetch：{pendingReview.hook.connectOrigins.join("、") || "无"}</p>
                  <p>
                    工具白名单：{pendingReview.hook.allowedToolNames.join("、") || "无"}
                    。每次工具调用仍需单独审批。
                  </p>
                  <pre>{pendingReview.hook.source}</pre>
                  <div className="wa-hook-approval-actions">
                    <button
                      className={sidepanel ? "wa-set-btn" : undefined}
                      type="button"
                      disabled={busy}
                      onClick={() => setPendingReview(undefined)}
                    >
                      返回修改
                    </button>
                    <button
                      className={sidepanel ? "wa-set-btn" : undefined}
                      type="button"
                      disabled={busy}
                      onClick={() => void confirmSave()}
                    >
                      确认保存
                    </button>
                  </div>
                </section>
              ) : null}
            </div>
          ) : (
            <>
              {selected?.type === "callable" ? (
                <>
                  <p className="wa-hint">{selected.description}</p>
                  <pre className="wa-hook-source-preview">
                    {JSON.stringify(selected.parameters, null, 2)}
                  </pre>
                </>
              ) : null}
              <pre className="wa-hook-source-preview">{selected?.source}</pre>
              {selected?.allowedToolNames.length ? (
                <section className="wa-hook-audit" aria-label="Hook 工具调用记录">
                  <strong>最近工具调用</strong>
                  {auditEntries.length === 0 ? <span>暂无调用记录。</span> : null}
                  {auditEntries.map((entry) => (
                    <span
                      key={`${entry.at}-${entry.toolName}-${entry.outcome}-${entry.detail ?? ""}`}
                    >
                      {new Date(entry.at).toLocaleString()} · {entry.toolName} ·{" "}
                      {auditLabels[entry.outcome]}
                      {entry.detail ? ` · ${entry.detail}` : ""}
                    </span>
                  ))}
                </section>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </>
  );
  return (
    <div className="wa-lifecycle-hooks">
      {sidepanel ? (
        <SettingsGroup title="JS 脚本与函数">
          <SettingsRow
            title="适用脚本"
            description={loading ? "读取中…" : `${hooks.length} 个适用脚本`}
          >
            <button
              className="wa-set-btn"
              type="button"
              disabled={busy || loading}
              onClick={() => void load()}
            >
              刷新
            </button>
          </SettingsRow>
          <SettingsRow title="新建脚本">
            <button className="wa-set-btn" type="button" disabled={busy} onClick={newDraft}>
              新建脚本
            </button>
          </SettingsRow>
        </SettingsGroup>
      ) : (
        <>
          {" "}
          <div className="wa-hook-toolbar">
            <div className="wa-hook-toolbar-copy">
              <strong>JS 脚本与函数</strong>
              <span>{loading ? "读取中…" : `${hooks.length} 个适用脚本`}</span>
            </div>
            <div className="wa-hook-actions">
              <button
                className={sidepanel ? "wa-set-btn" : "wa-settings-button"}
                type="button"
                disabled={busy || loading}
                onClick={() => void load()}
              >
                刷新
              </button>
              <button
                className={sidepanel ? "wa-set-btn" : "wa-settings-button wa-primary-command"}
                type="button"
                disabled={busy}
                onClick={newDraft}
              >
                新建脚本
              </button>
            </div>
          </div>
        </>
      )}
      {sidepanel ? (
        <SettingsGroup title={draft ? "脚本编辑" : "脚本列表"}>{hookContent}</SettingsGroup>
      ) : (
        hookContent
      )}
    </div>
  );
}
