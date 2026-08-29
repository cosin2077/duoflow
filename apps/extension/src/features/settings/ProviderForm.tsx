import {
  type AgentBehaviorSettings,
  type ProviderProfile,
  ProviderProfileSchema,
} from "@web-assist/contracts";
import { Eye, EyeOff, Wifi } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";

import type { ProviderConnectionResult } from "./contracts";

interface ProviderFormValues {
  name: string;
  kind: ProviderProfile["kind"];
  baseUrl: string;
  model: string;
  translationModel: string;
  visionModel: string;
  contextWindow: number;
  maxTurns: number;
  apiKey: string;
}

export function ProviderForm({
  profile,
  agent,
  onSave,
  onTest,
  onAgentChange,
}: {
  profile?: ProviderProfile;
  agent: AgentBehaviorSettings;
  onSave(profile: ProviderProfile): unknown;
  onTest(profile: ProviderProfile): Promise<ProviderConnectionResult>;
  onAgentChange(settings: AgentBehaviorSettings): void;
}) {
  const [showSecret, setShowSecret] = useState(false);
  const [testStatus, setTestStatus] = useState<string>();
  const saveTimer = useRef<number | undefined>(undefined);
  const {
    register,
    handleSubmit,
    getValues,
    reset,
    setError,
    formState: { errors },
  } = useForm<ProviderFormValues>({
    defaultValues: {
      name: profile?.name ?? "主模型",
      kind: profile?.kind ?? "openai-compatible",
      baseUrl: profile?.baseUrl ?? "",
      model: profile?.model ?? "",
      translationModel: profile?.translationModel ?? "",
      visionModel: profile?.visionModel ?? "",
      contextWindow: profile?.contextWindow ?? 1_000_000,
      maxTurns: profile?.maxTurns ?? 2_000,
      apiKey: "",
    },
  });
  useEffect(() => {
    reset({
      name: profile?.name ?? "主模型",
      kind: profile?.kind ?? "openai-compatible",
      baseUrl: profile?.baseUrl ?? "",
      model: profile?.model ?? "",
      translationModel: profile?.translationModel ?? "",
      visionModel: profile?.visionModel ?? "",
      contextWindow: profile?.contextWindow ?? 1_000_000,
      maxTurns: profile?.maxTurns ?? 2_000,
      apiKey: "",
    });
  }, [profile, reset]);
  useEffect(
    () => () => {
      if (saveTimer.current !== undefined) window.clearTimeout(saveTimer.current);
    },
    [],
  );

  const parse = (values: ProviderFormValues, silent = false): ProviderProfile | undefined => {
    const parsed = ProviderProfileSchema.safeParse({
      id: profile?.id ?? "primary",
      ...values,
      apiKey: values.apiKey || profile?.apiKey,
    });
    if (!parsed.success) {
      if (silent) return undefined;
      const baseUrlIssue = parsed.error.issues.find((issue) => issue.path[0] === "baseUrl");
      if (baseUrlIssue) setError("baseUrl", { message: "API Base 需要是完整的 URL" });
      else setError("root", { message: "模型配置不完整，请检查各字段" });
      return undefined;
    }
    return parsed.data;
  };
  const submit = handleSubmit(async (values) => {
    const parsed = parse(values);
    if (parsed) await onSave(parsed);
  });
  const autoSave = (event: FormEvent<HTMLFormElement>) => {
    if (!(event.target instanceof HTMLElement) || !event.target.dataset.providerField) return;
    if (saveTimer.current !== undefined) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = undefined;
      const parsed = parse(getValues(), true);
      if (parsed) void onSave(parsed);
    }, 500);
  };
  const test = async () => {
    if (saveTimer.current !== undefined) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = undefined;
    }
    setTestStatus(undefined);
    const parsed = parse(getValues());
    if (!parsed) return;
    try {
      const result = await onTest(parsed);
      try {
        await onSave(parsed);
        setTestStatus(`连接成功（耗时 ${result.latencyMs}ms）`);
      } catch {
        setTestStatus("连接成功，但配置保存失败，请重试");
      }
    } catch {
      setTestStatus("连接测试失败，请检查 API 地址、密钥和模型");
    }
  };

  return (
    <form className="wa-provider-form" onSubmit={submit} onInput={autoSave}>
      <div className="wa-form-grid">
        <label className="wa-field wa-span-two">
          <span>API Base</span>
          <input
            aria-label="API Base"
            aria-invalid={Boolean(errors.baseUrl)}
            data-provider-field="true"
            placeholder="https://api.deepseek.com/v1"
            {...register("baseUrl", { required: true })}
          />
          {errors.baseUrl ? <small role="alert">{errors.baseUrl.message}</small> : null}
        </label>
        <label className="wa-field wa-span-two">
          <span>API Key</span>
          <span className="wa-secret-input">
            <input
              aria-label="API Key"
              type={showSecret ? "text" : "password"}
              autoComplete="new-password"
              data-provider-field="true"
              placeholder={profile?.apiKey ? "已保存，留空保持不变" : "sk-..."}
              {...register("apiKey")}
            />
            <button
              type="button"
              aria-label={showSecret ? "隐藏 API Key" : "显示 API Key"}
              onClick={() => setShowSecret((value) => !value)}
            >
              {showSecret ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
            </button>
          </span>
        </label>
        <label className="wa-field wa-span-two">
          <span>主模型</span>
          <input
            aria-label="主模型"
            data-provider-field="true"
            placeholder="deepseek-chat"
            {...register("model", { required: true })}
          />
          <small>建议填写非思考的快速模型，日常网页操作响应更快。</small>
        </label>
        <label className="wa-field">
          <span>翻译模型（可选）</span>
          <input
            aria-label="翻译模型（可选）"
            data-provider-field="true"
            placeholder="留空则与主模型相同"
            {...register("translationModel")}
          />
        </label>
        <label className="wa-field">
          <span>视觉模型（可选）</span>
          <input
            aria-label="视觉模型（可选）"
            data-provider-field="true"
            placeholder="留空则截图直接内联给主模型"
            {...register("visionModel")}
          />
          <small>主模型不支持图片时配置，截图将先由视觉模型解读。</small>
        </label>
        <label className="wa-field">
          <span>Context 窗口</span>
          <input
            aria-label="Context 窗口"
            data-provider-field="true"
            type="number"
            min={0}
            max={10_000_000}
            {...register("contextWindow", { valueAsNumber: true })}
          />
          <small>token，超过窗口 80% 自动压缩历史。</small>
        </label>
        <label className="wa-field">
          <span>最大轮次</span>
          <input
            aria-label="最大轮次"
            data-provider-field="true"
            type="number"
            min={1}
            max={10_000}
            {...register("maxTurns", { valueAsNumber: true })}
          />
          <small>仅用于用量展示；单次运行另有独立安全阈值。</small>
        </label>
      </div>
      <details className="wa-advanced-settings">
        <summary>高级模型与运行设置</summary>
        <div className="wa-form-grid">
          <label className="wa-field wa-span-two">
            <span>工具执行模式</span>
            <select
              aria-label="工具执行模式"
              value={agent.executionMode}
              onChange={(event) => {
                const executionMode = event.currentTarget
                  .value as AgentBehaviorSettings["executionMode"];
                if (
                  executionMode === "autonomous" &&
                  !window.confirm(
                    "自动执行模式会让主 Agent 在不逐项确认的情况下执行页面提交、持久化写入和代码工具。确认启用？",
                  )
                ) {
                  return;
                }
                onAgentChange({ ...agent, executionMode });
              }}
            >
              <option value="guarded">智能保护（推荐）</option>
              <option value="read_only">只读</option>
              <option value="autonomous">自动执行</option>
            </select>
            <small>智能保护确认提交、持久化写入和代码执行；子代理与翻译始终只读。</small>
          </label>
          <label className="wa-field">
            <span>配置名称</span>
            <input
              aria-label="配置名称"
              data-provider-field="true"
              {...register("name", { required: true })}
            />
          </label>
          <label className="wa-field">
            <span>Provider 协议</span>
            <select aria-label="Provider 协议" data-provider-field="true" {...register("kind")}>
              <option value="openai-compatible">OpenAI-compatible</option>
              <option value="anthropic">Anthropic</option>
              <option value="gemini">Gemini</option>
            </select>
          </label>
          <label className="wa-field wa-span-two">
            <span>Auto Steering 判断模型（可选）</span>
            <input
              aria-label="Auto Steering 判断模型（可选）"
              defaultValue={agent.autoSteeringModel}
              placeholder="留空使用主模型"
              onBlur={(event) =>
                onAgentChange({ ...agent, autoSteeringModel: event.currentTarget.value.trim() })
              }
            />
            <small>对话停止后判断是否继续所用的轻量模型；留空使用主模型。</small>
          </label>
          <label className="wa-field">
            <span>Auto Steering 连续上限</span>
            <input
              aria-label="Auto Steering 连续上限"
              type="number"
              min={0}
              max={20}
              defaultValue={agent.autoSteeringMax}
              onBlur={(event) => {
                const autoSteeringMax = Number.parseInt(event.currentTarget.value, 10);
                if (Number.isInteger(autoSteeringMax)) {
                  onAgentChange({ ...agent, autoSteeringMax });
                }
              }}
            />
            <small>0 表示禁用自动继续，默认最多连续 3 次。</small>
          </label>
          <label className="wa-field">
            <span>最大会话数</span>
            <input
              aria-label="最大会话数"
              type="number"
              min={1}
              max={100_000}
              defaultValue={agent.maxConversations}
              onBlur={(event) => {
                const maxConversations = Number.parseInt(event.currentTarget.value, 10);
                if (Number.isInteger(maxConversations)) {
                  onAgentChange({ ...agent, maxConversations });
                }
              }}
            />
            <small>保留的主会话上限；运行中的会话不会被淘汰。</small>
          </label>
          <label className="wa-field">
            <span>压缩超时（秒）</span>
            <input
              aria-label="压缩超时（秒）"
              type="number"
              min={1}
              max={3_600}
              defaultValue={agent.compactTimeoutSec}
              onBlur={(event) => {
                const compactTimeoutSec = Number.parseInt(event.currentTarget.value, 10);
                if (Number.isInteger(compactTimeoutSec)) {
                  onAgentChange({ ...agent, compactTimeoutSec });
                }
              }}
            />
            <small>主动与自动压缩的总时限，范围 1–3600 秒，默认 300 秒。</small>
          </label>
          <label className="wa-field wa-span-two">
            <span>压缩后的历史显示</span>
            <select
              aria-label="压缩后的历史显示"
              value={agent.historyDisplayMode}
              onChange={(event) =>
                onAgentChange({
                  ...agent,
                  historyDisplayMode: event.currentTarget
                    .value as AgentBehaviorSettings["historyDisplayMode"],
                })
              }
            >
              <option value="context">模型上下文（推荐）</option>
              <option value="full">完整历史</option>
            </select>
            <small>模型上下文显示摘要与近期原文；完整历史保留全部记录。</small>
          </label>
        </div>
      </details>
      {errors.root ? (
        <p className="wa-form-error" role="alert">
          {errors.root.message}
        </p>
      ) : null}
      <div className="wa-provider-actions">
        <button type="button" className="wa-outline-command" onClick={() => void test()}>
          <Wifi aria-hidden="true" />
          测试连接
        </button>
      </div>
      {testStatus ? (
        <p className="wa-inline-status" role="status">
          {testStatus}
        </p>
      ) : null}
    </form>
  );
}
