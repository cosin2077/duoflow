import type { RunId } from "@web-assist/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { Select } from "../../platform/ui/Select";
import type { AgentSource } from "../agent/source";
import { TaskCriteriaSchema, type TaskCriterion, type TaskOutcome } from "../agent/task-outcome";

const labels: Record<TaskCriterion["kind"], string> = {
  page_text: "页面出现指定文字",
  file_sha256: "文件原件哈希匹配",
  file_absent: "文件已不存在",
  system_prompt_sha256: "已保存Prompt正文哈希匹配",
  research_delivery: "研究交付物完整性",
};
const statuses = { pass: "条件已通过", fail: "条件未通过", unknown: "尚未确认" };
function description(criterion: TaskCriterion) {
  if (criterion.kind === "page_text")
    return `${labels[criterion.kind]}：${criterion.text.slice(0, 160)}`;
  if (criterion.kind === "file_sha256" || criterion.kind === "file_absent")
    return `${labels[criterion.kind]}：${criterion.path}`;
  if (criterion.kind === "system_prompt_sha256")
    return `${labels[criterion.kind]}：${criterion.scope === "global" ? "全局" : "本站"}`;
  return labels[criterion.kind];
}

export function TaskOutcomePanel({ runId, source }: { runId: RunId; source: AgentSource }) {
  return <TaskOutcomeSession key={runId} runId={runId} source={source} />;
}
function TaskOutcomeSession({ runId, source }: { runId: RunId; source: AgentSource }) {
  const id = useId();
  const [criteria, setCriteria] = useState<TaskCriterion[]>([]);
  const [kind, setKind] = useState<TaskCriterion["kind"]>("page_text");
  const [value, setValue] = useState("");
  const [hash, setHash] = useState("");
  const [scope, setScope] = useState<"global" | "site">("site");
  const [outcome, setOutcome] = useState<TaskOutcome>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const edited = useRef(false);
  useEffect(() => {
    let active = true;
    setLoading(true);
    void source
      .getTaskOutcome?.(runId)
      .then((result) => {
        if (active && !edited.current) {
          setOutcome(result);
          setCriteria(result?.criteria ?? []);
        }
      })
      .catch(() => {
        if (active) setError("当前任务的核验记录暂不可读取");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [source, runId]);
  if (!source.configureTaskOutcome || !source.evaluateTaskOutcome || !source.getTaskOutcome)
    return null;
  const add = () => {
    if (loading || busy) return;
    try {
      const sha256 = hash
        .trim()
        .replace(/^sha256:/u, "")
        .toLowerCase();
      const criterion: TaskCriterion =
        kind === "page_text"
          ? { kind, text: value }
          : kind === "file_sha256"
            ? { kind, path: value, sha256 }
            : kind === "file_absent"
              ? { kind, path: value }
              : kind === "system_prompt_sha256"
                ? { kind, scope, sha256 }
                : { kind };
      if (criteria.some((current) => JSON.stringify(current) === JSON.stringify(criterion)))
        throw Error("duplicate condition");
      setCriteria(TaskCriteriaSchema.parse([...criteria, criterion]));
      edited.current = true;
      setOutcome(undefined);
      setError(undefined);
    } catch {
      setError("请填写有效条件：文字或文件路径不能为空，SHA-256需要64位十六进制，最多10项。");
    }
  };
  const execute = async (action: "save" | "evaluate") => {
    if (loading) return;
    edited.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const saved = await source.configureTaskOutcome?.(runId, criteria);
      if (saved) setOutcome(saved);
      if (action === "evaluate") {
        const result = await source.evaluateTaskOutcome?.(runId);
        if (result) setOutcome(result);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "结果核验失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="wa-task-verification">
      <summary title="可选：设定完成标准，从页面或文件重新核对任务是否真的完成">
        高级 · 完成标准{outcome ? ` · ${statuses[outcome.status]}` : ""}
      </summary>
      <p>每项条件从实际页面或持久数据重新读取。未指定条件或证据不足时保持未确认。</p>
      <label htmlFor={`${id}-kind`}>验收方式</label>
      <Select
        id={`${id}-kind`}
        value={kind}
        disabled={busy || loading}
        onChange={(value) => setKind(value as TaskCriterion["kind"])}
      >
        {Object.entries(labels).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </Select>
      {kind === "page_text" || kind === "file_sha256" || kind === "file_absent" ? (
        <label>
          {kind === "page_text" ? "预期文字" : "当前会话文件路径"}
          <input
            value={value}
            maxLength={kind === "page_text" ? 2000 : 1024}
            disabled={busy || loading}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
      ) : null}
      {kind === "system_prompt_sha256" ? (
        <label htmlFor={`${id}-scope`}>
          Prompt范围
          <Select
            id={`${id}-scope`}
            value={scope}
            disabled={busy || loading}
            onChange={(value) => setScope(value as "global" | "site")}
          >
            <option value="site">本站</option>
            <option value="global">全局</option>
          </Select>
        </label>
      ) : null}
      {kind === "file_sha256" || kind === "system_prompt_sha256" ? (
        <label>
          预期SHA-256
          <input
            value={hash}
            maxLength={71}
            disabled={busy || loading}
            onChange={(event) => setHash(event.target.value)}
            placeholder="64位十六进制"
          />
        </label>
      ) : null}
      <button type="button" disabled={busy || loading || criteria.length >= 10} onClick={add}>
        添加条件
      </button>
      {criteria.length ? (
        <ol>
          {criteria.map((criterion, index) => (
            <li key={JSON.stringify(criterion)}>
              {description(criterion)}{" "}
              <button
                type="button"
                disabled={busy || loading}
                aria-label={`删除验收条件 ${index + 1}`}
                onClick={() => {
                  edited.current = true;
                  setOutcome(undefined);
                  setCriteria((current) => current.filter((_, position) => position !== index));
                }}
              >
                删除
              </button>
            </li>
          ))}
        </ol>
      ) : null}
      <div className="wa-task-verification-actions">
        <button
          type="button"
          disabled={busy || loading}
          onClick={(event) => {
            if (event.isTrusted) void execute("save");
          }}
        >
          保存条件
        </button>
        <button
          type="button"
          disabled={busy || loading}
          onClick={(event) => {
            if (event.isTrusted) void execute("evaluate");
          }}
        >
          {loading ? "正在读取核验条件…" : busy ? "正在核验…" : "核验结果"}
        </button>
      </div>
      {error ? <p role="alert">{error}</p> : null}
      {outcome ? (
        <div role="status">
          <strong>{statuses[outcome.status]}</strong>
          <p>{outcome.reason}</p>
          {outcome.checks.map((check) => (
            <p key={JSON.stringify(check.criterion)}>
              {statuses[check.status]} · {check.reason}
            </p>
          ))}
          <small>核验时间：{new Date(outcome.updatedAt).toLocaleString()}</small>
        </div>
      ) : null}
    </details>
  );
}
