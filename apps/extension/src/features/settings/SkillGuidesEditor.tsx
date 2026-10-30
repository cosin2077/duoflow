import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { useSettingsDesign } from "./SettingsDesign";

const CollectionSchema = z.object({ raw: z.string(), revision: z.string() }).strict();
export function SkillGuidesEditor({ siteKey }: { siteKey?: string }) {
  const sidepanel = useSettingsDesign();
  const rpc = useMemo(() => createChromeRpcClient(), []);
  const [collections, setCollections] = useState<
    Record<"global" | "site", { raw: string; revision: string }>
  >({ global: { raw: "", revision: "" }, site: { raw: "", revision: "" } });
  const [drafts, setDrafts] = useState({ global: "", site: "" });
  const [focused, setFocused] = useState<"global" | "site" | undefined>();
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
        !window.confirm(
          `保存${scope === "global" ? "全局" : "本站"}流程指南？删除的指南会被移除；修改后回到草稿，需重新发布。`,
        )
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
  return (
    <>
      {!sidepanel ? (
        <div className="wa-extension-block-title">
          <strong>Skills · 流程指南</strong>
          <span className="wa-extension-count">草稿与发布</span>
        </div>
      ) : null}
      {!sidepanel ? (
        <div className="wa-extension-hint">
          组合能力的步骤、前置条件与成功判据。Agent通过manage_skills创建草稿、检查和发布；流程变更后需重新发布。保存仅替换Skills，保留Tools。
        </div>
      ) : null}
      <div className="wa-extension-grid">
        {(["global", "site"] as const).map((scope) => (
          <div key={scope}>
            <label className="wa-extension-field">
              <span>{scope === "global" ? "全局Skills" : "本站Skills"}</span>
              <textarea
                className="wa-input-f wa-textarea wa-tools-textarea"
                aria-label={scope === "global" ? "全局Skills JSON" : "本站Skills JSON"}
                value={focused === scope ? drafts[scope] : drafts[scope] || "[]"}
                disabled={(scope === "site" && !site) || busy || loading}
                spellCheck={false}
                onFocus={() => setFocused(scope)}
                onBlur={() => setFocused(undefined)}
                placeholder={
                  scope === "global"
                    ? '[{"type":"guide","name":"workflow","description":"流程用途","steps":[{"action":"note","instruction":"操作步骤"}],"status":"draft"}]'
                    : "[]"
                }
                onChange={(event) =>
                  setDrafts((current) => ({ ...current, [scope]: event.target.value }))
                }
              />
            </label>
            {drafts[scope] !== collections[scope].raw ? (
              <button
                type="button"
                className={sidepanel ? "wa-set-btn" : "wa-settings-button"}
                disabled={
                  busy ||
                  (scope === "site" && !site) ||
                  !collections[scope].revision ||
                  drafts[scope] === collections[scope].raw
                }
                onClick={() => void save(scope)}
              >
                保存{scope === "global" ? "全局Skills" : "本站Skills"}
              </button>
            ) : null}
          </div>
        ))}
      </div>
      {status ? (
        <div className="wa-hint" role="status">
          {status}
        </div>
      ) : null}
      {status ? (
        <button
          type="button"
          className={sidepanel ? "wa-set-btn" : "wa-settings-button"}
          disabled={busy}
          onClick={() => {
            if (
              (drafts.global !== collections.global.raw || drafts.site !== collections.site.raw) &&
              !window.confirm("重新读取将丢弃未保存的指南草稿，继续？")
            )
              return;
            void load();
          }}
        >
          重新读取指南
        </button>
      ) : null}
    </>
  );
}
