import {
  type AgentBehaviorSettings,
  DEFAULT_MAX_OUTPUT_TOKENS,
  MAX_CONTEXT_WINDOW,
  MAX_OUTPUT_TOKENS,
  type ProviderProfile,
  ProviderProfileSchema,
  type ProviderSiteOverride,
  type ServiceSettings,
} from "@web-assist/contracts";
import { type FocusEvent, type FormEvent, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import type { ProviderConnectionResult } from "./contracts";
import { SecretInput } from "./SecretInput";
import { SecretTextarea } from "./SecretTextarea";
import { SiteOverrideButton } from "./SiteOverrideButton";
import { useDebouncedCommit } from "./use-debounced-commit";

interface ProviderFormValues {
  name: string;
  kind: ProviderProfile["kind"];
  baseUrl: string;
  model: string;
  translationModel: string;
  visionModel: string;
  contextWindow: number;
  maxOutputTokens: number;
  maxTurns: number;
  apiKey: string;
  customHeaders: string;
}

type ProviderSiteOverrideKey = keyof ProviderSiteOverride;

const providerSiteOverrideKeys: ProviderSiteOverrideKey[] = [
  "baseUrl",
  "apiKey",
  "model",
  "translationModel",
  "visionModel",
  "customHeaders",
];

function providerSiteOverrideKey(value: string | undefined): ProviderSiteOverrideKey | undefined {
  return providerSiteOverrideKeys.find((key) => key === value);
}

function sameProviderProfile(left: ProviderProfile, right: ProviderProfile): boolean {
  const keys: Array<keyof ProviderProfile> = [
    "id",
    "name",
    "kind",
    "baseUrl",
    "apiKey",
    "model",
    "translationModel",
    "visionModel",
    "contextWindow",
    "maxOutputTokens",
    "maxTurns",
    "customHeaders",
  ];
  return keys.every((key) =>
    key === "customHeaders"
      ? JSON.stringify(left.customHeaders ?? {}) === JSON.stringify(right.customHeaders ?? {})
      : key === "maxOutputTokens"
        ? (left.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS) ===
          (right.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS)
        : Object.is(left[key], right[key]),
  );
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
  siteKey,
  siteOverride,
  onSiteOverrideChange,
  onPendingSiteDraftChange,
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
  siteKey?: string;
  siteOverride?: ProviderSiteOverride;
  onSiteOverrideChange?(
    override: ProviderSiteOverride | undefined,
    effectiveProfile: ProviderProfile,
  ): void;
  onPendingSiteDraftChange?(pending: boolean): void;
}) {
  const [clearApiKey, setClearApiKey] = useState(false);
  const clearApiKeyRef = useRef(false);
  const [searchSecretDraft, setSearchSecretDraft] = useState("");
  const searchSecretResetSignalRef = useRef(resetSignal);
  const profileIdRef = useRef(profile?.id);
  const previousProfileRef = useRef(profile);
  const resetSignalRef = useRef(resetSignal);
  const [testing, setTesting] = useState(false);
  const testPending = useRef(false);
  const [testStatus, setTestStatus] = useState<string>();
  const [maxConversationsDraft, setMaxConversationsDraft] = useState(
    String(agent.maxConversations),
  );
  const saveTimer = useRef<number | undefined>(undefined);
  const pendingSiteDraftKeysRef = useRef<ProviderSiteOverrideKey[]>([]);
  const [pendingSiteDraftKeys, setPendingSiteDraftKeysState] = useState<ProviderSiteOverrideKey[]>(
    [],
  );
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
    setValue,
    clearErrors,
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
      maxOutputTokens: profile?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
      maxTurns: profile?.maxTurns ?? 2_000,
      apiKey: "",
      customHeaders: JSON.stringify(profile?.customHeaders ?? {}, null, 2),
    },
  });
  useEffect(() => {
    const previousProfile = previousProfileRef.current;
    const unchanged =
      previousProfile === undefined
        ? profile === undefined
        : profile !== undefined && sameProviderProfile(previousProfile, profile);
    previousProfileRef.current = profile;
    if (unchanged && resetSignalRef.current === resetSignal) return;
    const sameProfile = profileIdRef.current === profile?.id;
    const sameResetSignal = resetSignalRef.current === resetSignal;
    const apiKeyDraft = sameProfile && sameResetSignal ? getValues("apiKey") : "";
    profileIdRef.current = profile?.id;
    resetSignalRef.current = resetSignal;
    reset({
      name: profile?.name ?? "主模型",
      kind: profile?.kind ?? "openai-compatible",
      baseUrl: profile?.baseUrl ?? "",
      model: profile?.model ?? "",
      translationModel: profile?.translationModel ?? "",
      visionModel: profile?.visionModel ?? "",
      contextWindow: profile?.contextWindow ?? 1_000_000,
      maxOutputTokens: profile?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
      maxTurns: profile?.maxTurns ?? 2_000,
      apiKey: apiKeyDraft,
      customHeaders: JSON.stringify(profile?.customHeaders ?? {}, null, 2),
    });
    if (!sameProfile || !sameResetSignal || (clearApiKeyRef.current && profile?.apiKey === "")) {
      clearApiKeyRef.current = false;
      setClearApiKey(false);
    }
  }, [getValues, profile, reset, resetSignal]);
  useEffect(
    () => () => {
      if (saveTimer.current !== undefined) window.clearTimeout(saveTimer.current);
    },
    [],
  );
  useEffect(() => {
    setMaxConversationsDraft(String(agent.maxConversations));
  }, [agent.maxConversations]);
  useEffect(() => {
    if (searchSecretResetSignalRef.current === resetSignal) return;
    searchSecretResetSignalRef.current = resetSignal;
    setSearchSecretDraft("");
  }, [resetSignal]);

  const cancelAutoSave = () => {
    if (saveTimer.current === undefined) return;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
  };

  const setPendingSiteDraftKeys = (keys: ProviderSiteOverrideKey[]) => {
    pendingSiteDraftKeysRef.current = keys;
    setPendingSiteDraftKeysState(keys);
    onPendingSiteDraftChange?.(keys.length > 0);
  };

  const updatePendingSiteDraft = (key: ProviderSiteOverrideKey, pending: boolean) => {
    const current = pendingSiteDraftKeysRef.current;
    const next = pending
      ? current.includes(key)
        ? current
        : [...current, key]
      : current.filter((item) => item !== key);
    if (next !== current) setPendingSiteDraftKeys(next);
  };

  const parse = (values: ProviderFormValues, silent = false): ProviderProfile | undefined => {
    let customHeaders: unknown;
    try {
      customHeaders = values.customHeaders.trim() ? JSON.parse(values.customHeaders) : {};
    } catch {
      if (!silent) {
        setError("customHeaders", { message: "LLM Headers 必须是有效的 JSON 字符串对象" });
      }
      return undefined;
    }
    const parsed = ProviderProfileSchema.safeParse({
      id: profile?.id ?? "primary",
      ...values,
      customHeaders,
      apiKey: clearApiKeyRef.current ? undefined : values.apiKey || profile?.apiKey,
    });
    if (!parsed.success) {
      if (silent) return undefined;
      for (const field of [
        "baseUrl",
        "customHeaders",
        "model",
        "contextWindow",
        "maxOutputTokens",
        "maxTurns",
      ] as const) {
        if (parsed.error.issues.some((issue) => issue.path[0] === field)) {
          setError(field, {
            message:
              field === "baseUrl"
                ? "API Base 需要是完整的 URL"
                : field === "customHeaders"
                  ? "LLM Headers 配置无效，请检查名称、内容和数量"
                  : "字段值无效，请检查内容与范围",
          });
        }
      }
      if (
        parsed.error.issues.some(
          (issue) => !["baseUrl", "customHeaders"].includes(String(issue.path[0])),
        )
      )
        setError("root", { message: "模型配置不完整，请检查各字段" });
      return undefined;
    }
    clearErrors();
    return parsed.data;
  };
  const projectPendingSiteDrafts = (candidate: ProviderProfile): ProviderProfile => {
    if (!profile || pendingSiteDraftKeysRef.current.length === 0) return candidate;
    const projected: Record<string, unknown> = { ...candidate };
    for (const key of pendingSiteDraftKeysRef.current) {
      const value = profile[key];
      if (value === undefined) delete projected[key];
      else projected[key] = value;
    }
    return ProviderProfileSchema.parse(projected);
  };
  const submit = handleSubmit(async (values) => {
    cancelAutoSave();
    setPendingSiteDraftKeys([]);
    const parsed = parse(values);
    if (parsed) await onSave(parsed);
  });
  const scheduleAutoSave = () => {
    if (saveTimer.current !== undefined) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = undefined;
      const parsed = parse(getValues());
      if (!parsed) return;
      const projected = projectPendingSiteDrafts(parsed);
      if (!profile || !sameProviderProfile(profile, projected)) void onSave(projected);
    }, 500);
  };
  const clearProviderApiKey = () => {
    if (!window.confirm("确认清除当前 Provider 的 API Key？该模型将无法继续调用。")) return;
    clearApiKeyRef.current = true;
    setClearApiKey(true);
    setValue("apiKey", "", { shouldDirty: true });
    scheduleAutoSave();
  };
  const clearSearchApiKey = () => {
    if (!window.confirm("确认清除 AnySearch API Key？搜索功能将停止工作。")) return;
    setSearchSecretDraft("");
    setSearchDraft({ apiKey: "" });
    flushSearch();
  };
  const autoSave = (event: FormEvent<HTMLFormElement>) => {
    if (!(event.target instanceof HTMLElement) || !event.target.dataset.providerField) return;
    const siteDraftKey = providerSiteOverrideKey(event.target.dataset.providerSiteKey);
    if (
      siteDraftKey !== undefined &&
      siteKey !== undefined &&
      profile !== undefined &&
      onSiteOverrideChange !== undefined &&
      !(siteOverride !== undefined && Object.hasOwn(siteOverride, siteDraftKey))
    ) {
      updatePendingSiteDraft(siteDraftKey, true);
    }
    scheduleAutoSave();
  };
  const commitSiteDraftOnBlur = (event: FocusEvent<HTMLFormElement>) => {
    if (!(event.target instanceof HTMLElement)) return;
    const key = providerSiteOverrideKey(event.target.dataset.providerSiteKey);
    if (
      key === undefined ||
      siteKey === undefined ||
      profile === undefined ||
      onSiteOverrideChange === undefined
    ) {
      return;
    }
    const relatedTarget = event.relatedTarget;
    const relatedSiteKey =
      relatedTarget instanceof HTMLElement
        ? relatedTarget.closest<HTMLElement>(".wa-site-toggle")?.dataset.siteKey
        : undefined;
    if (relatedSiteKey === key) {
      cancelAutoSave();
      return;
    }
    cancelAutoSave();
    updatePendingSiteDraft(key, false);
    const parsed = parse(getValues());
    if (parsed) void onSave(projectPendingSiteDrafts(parsed));
  };
  const test = async () => {
    if (testPending.current) return;
    cancelAutoSave();
    setTestStatus(undefined);
    const parsed = parse(getValues());
    if (!parsed) return;
    testPending.current = true;
    setTesting(true);
    try {
      const result = await onTest(parsed);
      try {
        await onSave(parsed);
        setTestStatus(`连接成功（耗时 ${result.latencyMs}ms）`);
      } catch {
        setTestStatus("连接成功，但配置保存失败，请重试");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      setTestStatus(
        message.startsWith("连接测试") ? message : "连接测试失败，请检查 API 地址、密钥和模型",
      );
    } finally {
      testPending.current = false;
      setTesting(false);
    }
  };
  const toggleSiteOverride = (key: ProviderSiteOverrideKey) => {
    if (!siteKey || !profile || !onSiteOverrideChange) return;
    cancelAutoSave();
    const effectiveProfile = parse(getValues());
    if (!effectiveProfile) return;
    const nextOverride: ProviderSiteOverride = { ...siteOverride };
    if (Object.hasOwn(nextOverride, key)) delete nextOverride[key];
    else if (key === "customHeaders") {
      nextOverride.customHeaders = effectiveProfile.customHeaders ?? {};
    } else {
      const value = effectiveProfile[key];
      if (typeof value === "string") nextOverride[key] = value;
    }
    onSiteOverrideChange(
      Object.keys(nextOverride).length === 0 ? undefined : nextOverride,
      effectiveProfile,
    );
    updatePendingSiteDraft(key, false);
  };
  const siteToggle = (key: ProviderSiteOverrideKey, label: string, shifted = false) => (
    <SiteOverrideButton
      active={siteOverride !== undefined && Object.hasOwn(siteOverride, key)}
      disabled={!siteKey || !profile || !onSiteOverrideChange}
      label={label}
      scopeKey={key}
      shifted={shifted}
      onActivationStart={cancelAutoSave}
      onActivationCancel={() => {
        updatePendingSiteDraft(key, false);
        scheduleAutoSave();
      }}
      onClick={() => toggleSiteOverride(key)}
    />
  );

  return (
    <form
      className="wa-provider-form"
      onSubmit={submit}
      onInput={autoSave}
      onBlur={commitSiteDraftOnBlur}
    >
      <div className="wa-form-grid">
        <div className="wa-field wa-span-two">
          <label className="wa-field-label" htmlFor="wa-provider-base-url">
            API Base
          </label>
          <span className="wa-field-control">
            <input
              id="wa-provider-base-url"
              aria-label="API Base"
              aria-invalid={Boolean(errors.baseUrl)}
              data-provider-field="true"
              data-provider-site-key="baseUrl"
              data-site-draft-pending={pendingSiteDraftKeys.includes("baseUrl") ? "1" : undefined}
              placeholder="https://api.deepseek.com/v1"
              {...register("baseUrl", { required: true })}
            />
            {siteToggle("baseUrl", "API Base")}
          </span>
          {errors.baseUrl ? <small role="alert">{errors.baseUrl.message}</small> : null}
        </div>
        <div className="wa-field wa-span-two">
          <label className="wa-field-label" htmlFor="wa-provider-api-key">
            API Key
          </label>
          <SecretInput
            id="wa-provider-api-key"
            label="API Key"
            configured={Boolean(profile?.apiKey || getValues("apiKey"))}
            onClear={clearProviderApiKey}
            clearLabel="清除 API Key"
            autoComplete="new-password"
            data-provider-field="true"
            data-provider-site-key="apiKey"
            data-site-draft-pending={pendingSiteDraftKeys.includes("apiKey") ? "1" : undefined}
            placeholder={
              clearApiKey
                ? "已清除，保存后生效"
                : profile?.apiKey
                  ? "已配置，留空保持原值"
                  : "未配置"
            }
            {...register("apiKey", {
              onChange: () => {
                if (clearApiKeyRef.current) {
                  clearApiKeyRef.current = false;
                  setClearApiKey(false);
                }
              },
            })}
          >
            {siteToggle("apiKey", "API Key", true)}
          </SecretInput>
        </div>
        <div className="wa-field wa-span-two">
          <label className="wa-field-label" htmlFor="wa-provider-model">
            主模型
          </label>
          <span className="wa-field-control">
            <input
              id="wa-provider-model"
              aria-label="主模型"
              aria-invalid={Boolean(errors.model)}
              data-provider-field="true"
              data-provider-site-key="model"
              data-site-draft-pending={pendingSiteDraftKeys.includes("model") ? "1" : undefined}
              placeholder="deepseek-chat"
              {...register("model", { required: true })}
            />
            {siteToggle("model", "主模型")}
          </span>
          <small>建议填写非思考的快速模型，日常网页操作响应更快。</small>
        </div>
        <div className="wa-provider-actions">
          <button
            type="button"
            className="wa-outline-command"
            disabled={testing}
            aria-busy={testing}
            onClick={() => void test()}
          >
            {testing ? "正在测试…" : "测试连接"}
          </button>
          {testStatus ? (
            <output
              className={`wa-provider-test-result ${
                testStatus.startsWith("连接成功") ? "is-ok" : "is-error"
              }`}
              role={testStatus.startsWith("连接成功") ? "status" : "alert"}
            >
              {testStatus}
            </output>
          ) : null}
        </div>
        <div className="wa-field wa-span-two" data-settings-level="advanced">
          <label className="wa-field-label" htmlFor="wa-provider-custom-headers">
            LLM 自定义 Headers
          </label>
          <div className="wa-field-control">
            <SecretTextarea
              id="wa-provider-custom-headers"
              label="LLM 自定义 Headers"
              aria-invalid={Boolean(errors.customHeaders)}
              rows={4}
              spellCheck={false}
              data-provider-field="true"
              data-provider-site-key="customHeaders"
              data-site-draft-pending={
                pendingSiteDraftKeys.includes("customHeaders") ? "1" : undefined
              }
              placeholder={'{"x-api-version":"2024-01-01"}'}
              {...register("customHeaders")}
            />
            {siteToggle("customHeaders", "LLM 自定义 Headers")}
            {errors.customHeaders ? (
              <small role="alert">{errors.customHeaders.message}</small>
            ) : null}
            <small>
              JSON 字符串对象；最多 32 项。默认按会话发送
              x-session-id，可在此覆盖，设为空字符串则关闭。禁止
              Authorization、Content-Type、Cookie、Host、Origin、Sec-* 和 Proxy-*
              等鉴权及浏览器管理字段。敏感值保存在本地设置，不会写入对话或便携备份。
            </small>
          </div>
        </div>
        <div className="wa-field" data-settings-level="advanced">
          <label className="wa-field-label" htmlFor="wa-provider-translation-model">
            翻译模型（可选）
          </label>
          <span className="wa-field-control">
            <input
              id="wa-provider-translation-model"
              aria-label="翻译模型（可选）"
              data-provider-field="true"
              data-provider-site-key="translationModel"
              data-site-draft-pending={
                pendingSiteDraftKeys.includes("translationModel") ? "1" : undefined
              }
              placeholder="留空则与主模型相同"
              {...register("translationModel")}
            />
            {siteToggle("translationModel", "翻译模型（可选）")}
          </span>
        </div>
        <div className="wa-field" data-settings-level="advanced">
          <label className="wa-field-label" htmlFor="wa-provider-vision-model">
            视觉模型（可选）
          </label>
          <span className="wa-field-control">
            <input
              id="wa-provider-vision-model"
              aria-label="视觉模型（可选）"
              data-provider-field="true"
              data-provider-site-key="visionModel"
              data-site-draft-pending={
                pendingSiteDraftKeys.includes("visionModel") ? "1" : undefined
              }
              placeholder="留空则截图直接内联给主模型"
              {...register("visionModel")}
            />
            {siteToggle("visionModel", "视觉模型（可选）")}
          </span>
          <small>主模型不支持图片时配置，截图将先由视觉模型解读。</small>
        </div>
        <label className="wa-field" htmlFor="wa-provider-anysearch-api-key">
          <span>AnySearch Key（可选）</span>
          <SecretInput
            id="wa-provider-anysearch-api-key"
            label="AnySearch API Key"
            autoComplete="new-password"
            configured={Boolean(searchDraft.apiKey)}
            onClear={clearSearchApiKey}
            value={searchSecretDraft}
            placeholder={searchDraft.apiKey ? "已配置，留空保持原值" : "未配置"}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setSearchSecretDraft(next);
              if (next) setSearchDraft({ apiKey: next });
            }}
            onBlur={() => {
              if (searchSecretDraft) {
                flushSearch();
                setSearchSecretDraft("");
              }
            }}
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
            aria-invalid={Boolean(errors.contextWindow)}
            data-provider-field="true"
            type="number"
            min={0}
            max={MAX_CONTEXT_WINDOW}
            {...register("contextWindow", { valueAsNumber: true })}
          />
          <small>token，0 或留空为默认 100 万；超过窗口 80% 自动压缩历史。</small>
        </label>
        <label className="wa-field" data-settings-level="advanced">
          <span>单轮输出上限</span>
          <input
            aria-label="单轮输出上限"
            aria-invalid={Boolean(errors.maxOutputTokens)}
            data-provider-field="true"
            type="number"
            min={1}
            max={MAX_OUTPUT_TOKENS}
            {...register("maxOutputTokens", { valueAsNumber: true })}
          />
          <small>
            默认 60,000 tokens；小窗口自动限制为窗口的
            20%。请按模型服务支持的输出上限设置；下一次运行生效。
          </small>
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
          <span>自定义 Auto Steering 提示词</span>
          <textarea
            aria-label="Auto Steering 自定义提示词"
            maxLength={4_000}
            rows={4}
            defaultValue={agent.autoSteerPrompt}
            placeholder="例如：只有完成实现并通过测试后才结束；需要用户决定时停止。"
            onBlur={(event) =>
              onAgentChange({ ...agent, autoSteerPrompt: event.currentTarget.value.trim() })
            }
          />
          <small>
            作为全局默认判断规则；当前会话可用 /auto-steering-prompt 临时覆盖，最多 4000 个字符。
          </small>
        </label>
      </div>
      {errors.root ? (
        <p className="wa-form-error" role="alert">
          {errors.root.message}
        </p>
      ) : null}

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
