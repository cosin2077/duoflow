import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { useI18n } from "../../platform/i18n/I18nContext";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { useConfirmDialog } from "../../platform/ui/Dialog";

const CollectionSchema = z.object({ raw: z.string(), revision: z.string() }).strict();

interface SkillSummary {
  name: string;
  description: string;
  content?: string | undefined;
  steps: Array<{ action?: string; instruction?: string }>;
  status: string;
  enabled: boolean;
  hasContent: boolean;
  stepCount: number;
}

function parseSkillSummaries(raw: string): SkillSummary[] {
  if (!raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as Record<string, unknown>;
      const name = typeof record.name === "string" ? record.name : "";
      if (!name) return [];
      const content = typeof record.content === "string" ? record.content.trim() : "";
      const steps = Array.isArray(record.steps)
        ? (record.steps as Array<{ action?: string; instruction?: string }>)
        : [];
      return [
        {
          name,
          description: typeof record.description === "string" ? record.description : "",
          ...(content ? { content } : {}),
          steps,
          status: record.status === "published" ? "published" : "draft",
          enabled: record.enabled !== false,
          hasContent: content.length > 0,
          stepCount: steps.length,
        },
      ];
    });
  } catch {
    return [];
  }
}

export function SkillGuidesEditor({ siteKey }: { siteKey?: string }) {
  const { locale } = useI18n();
  const isZh = locale.toLowerCase().startsWith("zh");
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const confirmDialog = useConfirmDialog();
  const rpc = useMemo(() => createChromeRpcClient(), []);
  const [collections, setCollections] = useState<
    Record<"global" | "site", { raw: string; revision: string }>
  >({ global: { raw: "", revision: "" }, site: { raw: "", revision: "" } });
  const [drafts, setDrafts] = useState({ global: "", site: "" });
  const [focused, setFocused] = useState<"global" | "site" | undefined>();
  const [expandedSkill, setExpandedSkill] = useState<string | undefined>();
  const [jsonOpen, setJsonOpen] = useState<Record<"global" | "site", boolean>>({
    global: false,
    site: false,
  });
  const [loading, setLoading] = useState(true);
  const loadGeneration = useRef(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const site = siteKey ? new URL(`https://${siteKey}`).hostname : undefined;
  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setLoading(true);
    try {
      const global = CollectionSchema.parse(
        await rpc.call("settings.skills.load", { scope: "global" }),
      );
      const scoped = site
        ? CollectionSchema.parse(await rpc.call("settings.skills.load", { scope: "site", site }))
        : { raw: "", revision: "" };
      if (generation !== loadGeneration.current) return;
      setCollections({ global, site: scoped });
      setDrafts({ global: global.raw, site: scoped.raw });
      setStatus("");
    } catch {
      if (generation === loadGeneration.current) setStatus("指南读取失败，请重试");
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }, [rpc, site]);
  useEffect(() => {
    void load();
    return () => {
      loadGeneration.current += 1;
    };
  }, [load]);
  const save = async (scope: "global" | "site") => {
    if (busy || loading || (scope === "site" && !site)) return;
    setBusy(true);
    setStatus("");
    try {
      if (
        !(await confirmDialog(
          `保存${scope === "global" ? "全局" : "本站"}流程指南？删除的指南会被移除；修改后回到草稿，需重新发布。`,
        ))
      )
        return;
      const next = CollectionSchema.parse(
        await rpc.call("settings.skills.save", {
          scope,
          ...(scope === "site" ? { site } : {}),
          raw: drafts[scope],
          expectedRevision: collections[scope].revision,
        }),
      );
      setCollections((current) => ({ ...current, [scope]: next }));
      setDrafts((current) => ({ ...current, [scope]: next.raw }));
      setStatus("指南已保存；修改后需重新发布，Tools已保留。");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "指南保存失败；旧配置已保留");
    } finally {
      setBusy(false);
    }
  };
  const mutateSkillCard = async (
    scope: "global" | "site",
    name: string,
    action: "toggle" | "delete",
  ) => {
    if (busy || loading || (scope === "site" && !site)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(collections[scope].raw || "[]");
    } catch {
      setStatus("当前 JSON 格式无法解析，请展开原始 JSON 检查");
      return;
    }
    if (!Array.isArray(parsed)) return;
    if (action === "delete" && !(await confirmDialog(`删除 Skill「${name}」？此操作不可撤销。`))) {
      return;
    }
    const nextList =
      action === "delete"
        ? parsed.filter((item) => (item as { name?: string })?.name !== name)
        : parsed.map((item) =>
            (item as { name?: string })?.name === name
              ? {
                  ...(item as Record<string, unknown>),
                  enabled: (item as { enabled?: boolean }).enabled === false,
                }
              : item,
          );
    const nextRaw = nextList.length > 0 ? JSON.stringify(nextList, null, 2) : "";
    setBusy(true);
    setStatus("");
    try {
      const next = CollectionSchema.parse(
        await rpc.call("settings.skills.save", {
          scope,
          ...(scope === "site" ? { site } : {}),
          raw: nextRaw,
          expectedRevision: collections[scope].revision,
        }),
      );
      setCollections((current) => ({ ...current, [scope]: next }));
      setDrafts((current) => ({ ...current, [scope]: next.raw }));
      if (action === "delete" && expandedSkill === `${scope}:${name}`) {
        setExpandedSkill(undefined);
      }
      setStatus(action === "delete" ? `已删除 Skill「${name}」` : `已更新 Skill「${name}」状态`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "操作失败，请重试");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="wa-extension-block-title">
        <strong>{L("Skills · 流程指南", "Skills · Workflow guides")}</strong>
        <span className="wa-extension-count">{L("草稿与发布", "Draft & publish")}</span>
      </div>
      <div className="wa-extension-hint">
        {L(
          "组合能力的步骤、前置条件与 Markdown 指南。Agent 通过 manage_skills 创建草稿、检查和发布；流程变更后需重新发布。保存仅替换 Skills，保留 Tools。",
          "Reusable workflow steps, preconditions, and Markdown guides managed via manage_skills. Republish after edits. Saving updates Skills without removing Tools.",
        )}
      </div>
      <div className="wa-extension-grid">
        {(site ? (["global", "site"] as const) : (["global"] as const)).map((scope) => {
          const summaries = parseSkillSummaries(drafts[scope]);
          const showJson =
            summaries.length === 0 || jsonOpen[scope] || drafts[scope] !== collections[scope].raw;
          return (
            <div key={scope} className="wa-skill-scope-panel">
              {summaries.length > 0 ? (
                <>
                  <div className="wa-skill-scope-head">
                    <span>
                      {scope === "global"
                        ? L("全局 Skills", "Global Skills")
                        : L(`站点 Skills · ${site}`, `Site Skills · ${site}`)}
                    </span>
                    <button
                      type="button"
                      className="wa-memory-action-btn"
                      onClick={() =>
                        setJsonOpen((current) => ({ ...current, [scope]: !current[scope] }))
                      }
                    >
                      {showJson
                        ? L("收起原始 JSON", "Hide raw JSON")
                        : L("编辑原始 JSON", "Edit raw JSON")}
                    </button>
                  </div>
                  <ul
                    className="wa-skill-guide-list"
                    aria-label={
                      scope === "global"
                        ? L("全局 Skills 列表", "Global Skills list")
                        : L("站点 Skills 列表", "Site Skills list")
                    }
                  >
                    {summaries.map((item) => {
                      const key = `${scope}:${item.name}`;
                      const expanded = expandedSkill === key;
                      return (
                        <li
                          key={item.name}
                          className={`wa-skill-guide-card${item.enabled ? "" : " is-inactive"}`}
                        >
                          <div className="wa-memory-card-head">
                            <div className="wa-skill-guide-card-head">
                              <strong>{item.name}</strong>
                              <span
                                className={`wa-extension-count${item.status === "published" ? " is-published" : ""}`}
                              >
                                {item.status === "published"
                                  ? L("已发布", "Published")
                                  : L("草稿", "Draft")}
                              </span>
                              <span className="wa-extension-count">
                                {item.hasContent
                                  ? item.stepCount > 0
                                    ? isZh
                                      ? `Markdown + ${item.stepCount} 步`
                                      : `Markdown + ${item.stepCount} steps`
                                    : L("Markdown 指南", "Markdown guide")
                                  : isZh
                                    ? `${item.stepCount} 步`
                                    : `${item.stepCount} steps`}
                              </span>
                              {!item.enabled ? (
                                <span className="wa-extension-count">
                                  {L("已停用", "Disabled")}
                                </span>
                              ) : null}
                            </div>
                            <div className="wa-memory-card-actions">
                              <button
                                type="button"
                                className="wa-memory-action-btn"
                                disabled={busy}
                                onClick={() => setExpandedSkill(expanded ? undefined : key)}
                              >
                                {expanded ? L("收起", "Hide") : L("查看", "View")}
                              </button>
                              <button
                                type="button"
                                className="wa-memory-action-btn"
                                disabled={busy}
                                onClick={() => void mutateSkillCard(scope, item.name, "toggle")}
                              >
                                {item.enabled ? L("停用", "Disable") : L("启用", "Enable")}
                              </button>
                              <button
                                type="button"
                                className="wa-memory-action-btn is-danger"
                                disabled={busy}
                                onClick={() => void mutateSkillCard(scope, item.name, "delete")}
                              >
                                {L("删除", "Delete")}
                              </button>
                            </div>
                          </div>
                          {item.description ? <p>{item.description}</p> : null}
                          {expanded ? (
                            <div className="wa-memory-card-body">
                              <pre>
                                {item.content
                                  ? item.content
                                  : item.steps
                                      .map(
                                        (step, idx) =>
                                          `${idx + 1}. [${step.action ?? "note"}] ${step.instruction ?? ""}`,
                                      )
                                      .join("\n") || L("暂无正文内容", "No body content")}
                              </pre>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </>
              ) : null}
              {showJson ? (
                <label className="wa-extension-field">
                  <span>
                    {summaries.length > 0
                      ? L("原始 JSON", "Raw JSON")
                      : scope === "global"
                        ? L("全局 Skills", "Global Skills")
                        : site
                          ? L(`站点 Skills · ${site}`, `Site Skills · ${site}`)
                          : L("站点 Skills（请先选择站点）", "Site Skills (select a site first)")}
                  </span>
                  <textarea
                    className="wa-input-f wa-textarea wa-tools-textarea"
                    aria-label={
                      scope === "global"
                        ? L("全局Skills JSON", "Global Skills JSON")
                        : L("本站Skills JSON", "Site Skills JSON")
                    }
                    value={focused === scope ? drafts[scope] : drafts[scope] || "[]"}
                    disabled={(scope === "site" && !site) || busy || loading}
                    spellCheck={false}
                    onFocus={() => setFocused(scope)}
                    onBlur={() => setFocused(undefined)}
                    placeholder={
                      scope === "global"
                        ? isZh
                          ? '[{"type":"guide","name":"my-workflow","description":"流程用途","content":"# Markdown 流程指南\\n1. 步骤一…","status":"draft"}]'
                          : '[{"type":"guide","name":"my-workflow","description":"Workflow purpose","content":"# Markdown guide\\n1. Step one…","status":"draft"}]'
                        : "[]"
                    }
                    onChange={(event) =>
                      setDrafts((current) => ({ ...current, [scope]: event.target.value }))
                    }
                  />
                </label>
              ) : null}
              {drafts[scope] !== collections[scope].raw ? (
                <button
                  type="button"
                  className="wa-settings-button"
                  disabled={
                    busy ||
                    (scope === "site" && !site) ||
                    !collections[scope].revision ||
                    drafts[scope] === collections[scope].raw
                  }
                  onClick={() => void save(scope)}
                >
                  {scope === "global"
                    ? L("保存全局Skills", "Save Global Skills")
                    : L("保存本站Skills", "Save Site Skills")}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      {status ? (
        <div className="wa-hint" role="status">
          {status}
        </div>
      ) : null}
      {status ? (
        <button
          type="button"
          className="wa-settings-button"
          disabled={busy}
          onClick={() => {
            void (async () => {
              if (
                (drafts.global !== collections.global.raw ||
                  drafts.site !== collections.site.raw) &&
                !(await confirmDialog(
                  L(
                    "重新读取将丢弃未保存的指南草稿，继续？",
                    "Reloading discards unsaved guide drafts. Continue?",
                  ),
                ))
              )
                return;
              void load();
            })();
          }}
        >
          {L("重新读取指南", "Reload guides")}
        </button>
      ) : null}
    </>
  );
}
