import {
  type AgentBehaviorSettings,
  type ProviderProfile,
  ProviderProfileSchema,
  type ServiceSettings,
} from "@web-assist/contracts";
import { Eye, EyeOff } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";

import type { ProviderConnectionResult } from "./contracts";
import { SecretInput } from "./SecretInput";
import { useDebouncedCommit } from "./use-debounced-commit";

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
  search,
  onSearchSave,
  onConversationCount,
  resetSignal,
}: {
  profile?: ProviderProfile;
  agent: AgentBehaviorSettings;
  onSave(profile: ProviderProfile): unknown;
  onTest(profile: ProviderProfile): Promise<ProviderConnectionResult>;
  onAgentChange(settings: AgentBehaviorSettings): void;
  search: ServiceSettings["search"];
  onSearchSave(settings: ServiceSettings["search"]): void;
  onConversationCount(): Promise<number>;
  resetSignal?: number;
}) {
  const [showSecret, setShowSecret] = useState(false);
  const [testStatus, setTestStatus] = useState<string>();
  const [maxConversationsDraft, setMaxConversationsDraft] = useState(
    String(agent.maxConversations),
  );
  const saveTimer = useRef<number | undefined>(undefined);
  const {
    draft: searchDraft,
    setDraft: setSearchDraft,
    flush: flushSearch,
  } = useDebouncedCommit({ value: search, onCommit: onSearchSave, resetSignal });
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
  useEffect(() => {
    setMaxConversationsDraft(String(agent.maxConversations));
  }, [agent.maxConversations]);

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
        <label className="wa-field" htmlFor="wa-provider-anysearch-api-key">
          <span>AnySearch Key（可选）</span>
          <SecretInput
            id="wa-provider-anysearch-api-key"
            label="AnySearch API Key"
            autoComplete="new-password"
            value={searchDraft.apiKey}
            placeholder="用于 web_search / web_extract"
            onChange={(event) => setSearchDraft({ apiKey: event.currentTarget.value })}
            onBlur={flushSearch}
          />
          <small>
            逗号分隔可填多个 Key：按序自动轮换，单个 Key
            配额不足/限流时换下一个。仅保存在扩展本地设置，不同步到自定义 Server。
          </small>
        </label>
        <label className="wa-field" data-settings-level="advanced">
          <span>Context 窗口</span>
          <input
            aria-label="Context 窗口"
            data-provider-field="true"
            type="number"
            min={0}
            max={10_000_000}
            {...register("contextWindow", { valueAsNumber: true })}
          />
          <small>token，0 或留空为默认 100 万；超过窗口 80% 自动压缩历史。</small>
        </label>
        <label className="wa-field" data-settings-level="advanced">
          <span>压缩超时</span>
          <input
            aria-label="压缩超时（秒）"
            type="number"
            min={10}
            max={3_600}
            defaultValue={agent.compactTimeoutSec}
            onBlur={(event) => {
              const compactTimeoutSec = Number.parseInt(event.currentTarget.value, 10);
              if (Number.isInteger(compactTimeoutSec)) {
                onAgentChange({ ...agent, compactTimeoutSec });
              }
            }}
          />
          <small>秒，范围 10–3600，默认 300；单次历史压缩的总时限。大历史/慢模型可调大。</small>
        </label>
        <label className="wa-field" data-settings-level="advanced">
          <span>最大轮次</span>
          <input
            aria-label="最大轮次"
            data-provider-field="true"
            type="number"
            min={1}
            max={10_000}
            {...register("maxTurns", { valueAsNumber: true })}
          />
          <small>用量总览中「轮次 x/上限」的上限，默认 2000。仅显示，不打断运行。</small>
        </label>
        <label className="wa-field" data-settings-level="advanced">
          <span>Auto Steering 判断模型</span>
          <input
            aria-label="Auto Steering 判断模型（可选）"
            defaultValue={agent.autoSteeringModel}
            placeholder="留空用主模型"
            onBlur={(event) =>
              onAgentChange({ ...agent, autoSteeringModel: event.currentTarget.value.trim() })
            }
          />
          <small>对话停止时判断是否继续所用的轻量模型（可选）；留空用主模型。</small>
        </label>
        <label className="wa-field" data-settings-level="advanced">
          <span>Auto Steering 最大连续次数</span>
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
          <small>连续自动模拟用户继续的上限（0 = 禁用），默认 3；超限即停，防无限循环。</small>
        </label>
        <label className="wa-field" data-settings-level="advanced">
          <span>每站点会话上限</span>
          <input
            aria-label="最大会话数"
            type="number"
            min={1}
            max={100_000}
            value={maxConversationsDraft}
            onChange={(event) => setMaxConversationsDraft(event.currentTarget.value)}
            onBlur={async (event) => {
              const maxConversations = Number.parseInt(event.currentTarget.value, 10);
              if (!Number.isInteger(maxConversations) || maxConversations < 1) {
                setMaxConversationsDraft(String(agent.maxConversations));
                return;
              }
              if (maxConversations < agent.maxConversations) {
                const conversationCount = await onConversationCount();
                if (
                  conversationCount > maxConversations &&
                  !window.confirm(
                    `当前有 ${conversationCount} 个会话。保存后将立即删除最旧的空闲会话，只保留 ${maxConversations} 个。继续？`,
                  )
                ) {
                  setMaxConversationsDraft(String(agent.maxConversations));
                  return;
                }
              }
              onAgentChange({ ...agent, maxConversations });
            }}
          />
          <small>当前 origin 最多保存的独立主会话数，默认 10000；调低并触发删除时会先确认。</small>
        </label>
        <label className="wa-field" data-settings-level="advanced">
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
          <small>模型上下文显示摘要与近期原文；完整历史仍按每批 100 条渐进加载。</small>
        </label>
      </div>
      {errors.root ? (
        <p className="wa-form-error" role="alert">
          {errors.root.message}
        </p>
      ) : null}
      <div className="wa-provider-actions">
        <button type="button" className="wa-outline-command" onClick={() => void test()}>
          测试连接
        </button>
      </div>
      <p className="wa-inline-status" role="status">
        {testStatus}
      </p>
    </form>
  );
}

export function NativeProviderSettings({
  profile,
  onSave,
}: {
  profile?: ProviderProfile;
  onSave(profile: ProviderProfile): void;
}) {
  const {
    draft: profileName,
    setDraft: setProfileName,
    flush: flushProfileName,
  } = useDebouncedCommit({
    value: profile?.name ?? "主模型",
    isValid: (name) => profile !== undefined && name.trim().length > 0,
    onCommit: (name) => {
      if (profile) onSave({ ...profile, name: name.trim() });
    },
  });

  return (
    <section className="wa-settings-section" data-settings-section="native-provider">
      <details className="wa-advanced-settings">
        <summary>Chrome Provider 高级设置</summary>
        <div className="wa-form-grid">
          <label className="wa-field">
            <span>配置名称</span>
            <input
              aria-label="配置名称"
              value={profileName}
              disabled={profile === undefined}
              onChange={(event) => setProfileName(event.currentTarget.value)}
              onBlur={flushProfileName}
            />
          </label>
          <label className="wa-field">
            <span>Provider 协议</span>
            <select
              key={`${profile?.id ?? "empty"}:${profile?.kind ?? ""}`}
              aria-label="Provider 协议"
              defaultValue={profile?.kind ?? "openai-compatible"}
              disabled={profile === undefined}
              onChange={(event) => {
                if (profile) {
                  onSave({
                    ...profile,
                    kind: event.currentTarget.value as ProviderProfile["kind"],
                  });
                }
              }}
            >
              <option value="openai-compatible">OpenAI-compatible</option>
              <option value="anthropic">Anthropic</option>
              <option value="gemini">Gemini</option>
            </select>
          </label>
        </div>
      </details>
    </section>
  );
}
