import {
  type AgentBehaviorSettings,
  DEFAULT_COMPACT_THRESHOLD_RATIO,
  DEFAULT_COMPACT_THRESHOLD_TOKENS,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  MAX_COMPACT_THRESHOLD_RATIO,
  MAX_CONTEXT_WINDOW,
  MAX_OUTPUT_TOKENS,
  MIN_COMPACT_THRESHOLD_RATIO,
  type ProviderProfile,
  ProviderProfileSchema,
  type ProviderSiteOverride,
  type ServiceSettings,
} from "@duoflow/contracts";
import { type FocusEvent, type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { useI18n } from "../../platform/i18n/I18nContext";
import { sameProviderOrigin } from "../../platform/storage/provider-secrets";
import { useConfirmDialog } from "../../platform/ui/Dialog";
import { NumberInput } from "../../platform/ui/NumberInput";
import { Select } from "../../platform/ui/Select";
import { parseAnySearchKeys } from "../search/anysearch";
import {
  searchEndpoint,
  searchKey,
  setSearchEndpoint,
  switchSearchProvider,
  updateSearchApiKey,
} from "../search/config";
import { configured, probeSearch } from "../search/router";
import { defaultSearchEndpoint } from "../search/web-search";
import { HistoryDisplayField } from "./ChatPreferenceFields";
import type { ProviderConnectionResult } from "./contracts";
import { presentProviderConnectionError } from "./provider-connection";
import { SearchRouting } from "./SearchRouting";
import { SecretInput } from "./SecretInput";
import { SecretTextarea } from "./SecretTextarea";
import { SettingsField } from "./SettingsDesign";
import { SettingsHelp } from "./SettingsHelp";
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
  compactThresholdTokens: number;
  compactThresholdRatio: number;
  maxOutputTokens: number;
  maxTurns: number;
  apiKey: string;
  customHeaders: string;
}

function providerFormValues(
  profile?: ProviderProfile,
  defaultProfileName = "主模型",
): ProviderFormValues {
  return {
    name: profile?.name ?? defaultProfileName,
    kind: profile?.kind ?? "openai-compatible",
    baseUrl: profile?.baseUrl ?? "",
    model: profile?.model ?? "",
    translationModel: profile?.translationModel ?? "",
    visionModel: profile?.visionModel ?? "",
    contextWindow: profile?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    compactThresholdTokens: profile?.compactThresholdTokens ?? DEFAULT_COMPACT_THRESHOLD_TOKENS,
    compactThresholdRatio: profile?.compactThresholdRatio ?? DEFAULT_COMPACT_THRESHOLD_RATIO,
    maxOutputTokens: profile?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    maxTurns: profile?.maxTurns ?? 2_000,
    apiKey: "",
    customHeaders:
      profile?.customHeaders && Object.keys(profile.customHeaders).length > 0
        ? JSON.stringify(profile.customHeaders, null, 2)
        : "",
  };
}

function sameProviderFormValue(
  key: keyof ProviderFormValues,
  current: ProviderFormValues,
  previous: ProviderFormValues,
): boolean {
  if (key !== "customHeaders") return Object.is(current[key], previous[key]);
  try {
    const headers = JSON.parse(current.customHeaders || "{}");
    const previousHeaders = JSON.parse(previous.customHeaders);
    return (
      headers !== null &&
      typeof headers === "object" &&
      !Array.isArray(headers) &&
      Object.keys(headers).length === Object.keys(previousHeaders).length &&
      Object.keys(headers).every((name) => Object.is(headers[name], previousHeaders[name]))
    );
  } catch {
    return false;
  }
}

type ProviderTestStatus =
  | { kind: "success"; summary: string; latencyMs?: number }
  | { kind: "error"; summary: string; detail: string };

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
    "compactThresholdTokens",
    "compactThresholdRatio",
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
        : key === "compactThresholdTokens"
          ? (left.compactThresholdTokens ?? DEFAULT_COMPACT_THRESHOLD_TOKENS) ===
            (right.compactThresholdTokens ?? DEFAULT_COMPACT_THRESHOLD_TOKENS)
          : key === "compactThresholdRatio"
            ? (left.compactThresholdRatio ?? DEFAULT_COMPACT_THRESHOLD_RATIO) ===
              (right.compactThresholdRatio ?? DEFAULT_COMPACT_THRESHOLD_RATIO)
            : Object.is(left[key], right[key]),
  );
}

// 「https://r」这类能通过 URL.canParse 的键入中间态不是可用的服务地址；保存前要求
// 主机名至少带点、是 localhost，或是 IPv6 字面量（WA-022）。
const PROBE_MODEL_SENTINEL = "__duoflow_probe__";

function isLocalProviderBaseUrl(value: string): boolean {
  try {
    const host = new URL(value.trim()).hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]" ||
      host === "0.0.0.0" ||
      host.endsWith(".local")
    );
  } catch {
    return false;
  }
}

export function isPlausibleBaseUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  try {
    const { protocol, hostname } = new URL(value);
    if (protocol !== "https:" && protocol !== "http:") return false;
    return hostname.includes(".") || hostname === "localhost" || hostname.endsWith("]");
  } catch {
    return false;
  }
}

export function ProviderForm({
  profile,
  agent,
  onSave,
  onTest,
  onFetchModels,
  onStartUsing,
  onPendingAutoSaveChange,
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
  onSave(profile: ProviderProfile, options?: { clearApiKey?: boolean }): unknown;
  onTest(profile: ProviderProfile): Promise<ProviderConnectionResult>;
  onFetchModels?(profile: ProviderProfile): Promise<{
    models: string[];
    source: string;
    error?: string | undefined;
  }>;
  onStartUsing?(): void;
  onPendingAutoSaveChange?(pending: boolean): void;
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
  const { t, locale } = useI18n();
  const confirmDialog = useConfirmDialog();
  const [clearApiKey, setClearApiKey] = useState(false);
  const clearApiKeyRef = useRef(false);
  const clearApiKeyVersionRef = useRef(0);
  const previousProfileRef = useRef(profile);
  const resetSignalRef = useRef(resetSignal);
  const [testing, setTesting] = useState(false);
  const [testingSearch, setTestingSearch] = useState(false);
  const [searchStatus, setSearchStatus] = useState<string>();
  const testPending = useRef(false);
  const [testStatus, setTestStatus] = useState<ProviderTestStatus>();
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchModelsFeedback, setFetchModelsFeedback] = useState<string>();
  const [cloudKeyPresetHint, setCloudKeyPresetHint] = useState<string>();
  const [originClearedBackup, setOriginClearedBackup] = useState<ProviderProfile>();
  const [maxConversationsDraft, setMaxConversationsDraft] = useState(
    String(agent.maxConversations),
  );
  const saveTimer = useRef<number | undefined>(undefined);
  const autoSaveCommitRef = useRef(() => {});
  const formRef = useRef<HTMLFormElement>(null);
  const defaultProfileName = t("settings.provider.defaultProfileName");
  const isZhLocale = locale.toLowerCase().startsWith("zh");
  const pendingSiteDraftKeysRef = useRef<ProviderSiteOverrideKey[]>([]);
  const [pendingSiteDraftKeys, setPendingSiteDraftKeysState] = useState<ProviderSiteOverrideKey[]>(
    [],
  );
  const {
    draft: rawSearchDraft,
    commitNow: commitSearch,
    setDraft: setSearchDraft,
    flush: flushSearch,
  } = useDebouncedCommit({ value: search, onCommit: onSearchSave, resetSignal });
  const searchDraft = useMemo(
    () => ({
      ...rawSearchDraft,
      apiKey: searchKey(rawSearchDraft),
      endpoint: searchEndpoint(rawSearchDraft),
    }),
    [rawSearchDraft],
  );
  const parsedAnySearchKeys = useMemo(
    () => parseAnySearchKeys(searchDraft.apiKey),
    [searchDraft.apiKey],
  );
  const anySearchKeyFeedback = [
    searchDraft.apiKey.trim()
      ? parsedAnySearchKeys.keys.length > 0
        ? t("settings.provider.anySearchDetected", { count: parsedAnySearchKeys.keys.length })
        : t("settings.provider.anySearchNone")
      : isZhLocale
        ? "支持英文或中文逗号、分号和换行"
        : "Separate keys with commas, semicolons, or newlines",
    ...(parsedAnySearchKeys.emptyCount > 0
      ? [
          isZhLocale
            ? `忽略 ${parsedAnySearchKeys.emptyCount} 个空项`
            : `Ignored ${parsedAnySearchKeys.emptyCount} empty`,
        ]
      : []),
    ...(parsedAnySearchKeys.duplicateCount > 0
      ? [
          isZhLocale
            ? `去重 ${parsedAnySearchKeys.duplicateCount} 项`
            : `Deduplicated ${parsedAnySearchKeys.duplicateCount}`,
        ]
      : []),
  ].join(" · ");
  const {
    register,
    watch,
    handleSubmit,
    getValues,
    reset,
    setValue,
    clearErrors,
    setError,
    formState: { errors, dirtyFields },
  } = useForm<ProviderFormValues>({
    defaultValues: providerFormValues(profile, defaultProfileName),
  });
  const kind = watch("kind");
  const maxOutputTokens = watch("maxOutputTokens");
  const customHeadersText = watch("customHeaders");
  /**
   * Auto-save deliberately skips malformed JSON in silence, so a typo in the Headers box used to
   * look like a successful save. Surface the parse result as soon as there is something to parse;
   * an empty box means "no custom headers" and is not an input error.
   */
  const customHeadersIssue = useMemo(() => {
    const text = customHeadersText.trim();
    if (!text) return undefined;
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
        return isZhLocale
          ? "LLM Headers 必须是一个 JSON 对象"
          : t("settings.provider.headersJsonError");
      return undefined;
    } catch {
      return t("settings.provider.headersJsonError");
    }
  }, [customHeadersText, isZhLocale, t]);
  const customHeadersError = customHeadersIssue ?? errors.customHeaders?.message;
  const lastSearch = useRef(searchDraft);
  lastSearch.current = searchDraft;
  const testSearch = async () => {
    setTestingSearch(true);
    setSearchStatus(undefined);
    try {
      const result = await probeSearch(
        searchDraft,
        searchDraft.provider,
        AbortSignal.timeout(12000),
      );
      if (
        lastSearch.current.provider !== searchDraft.provider ||
        lastSearch.current.apiKey !== searchDraft.apiKey ||
        lastSearch.current.endpoint !== searchDraft.endpoint
      )
        return;
      setSearchStatus(
        result.failure ? `搜索测试失败 · ${result.failure}` : `搜索可用 · ${result.latencyMs} ms`,
      );
    } finally {
      setTestingSearch(false);
    }
  };
  const examples = {
    "openai-compatible": { baseUrl: "https://api.example.com/v1", model: "your-model-id" },
    "openai-responses": { baseUrl: "https://api.openai.com/v1", model: "gpt-5" },
    anthropic: { baseUrl: "https://api.anthropic.com/v1", model: "claude-sonnet-4-6" },
    gemini: {
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash",
    },
  }[kind];
  useEffect(() => {
    const previousProfile = previousProfileRef.current;
    const unchanged =
      previousProfile === undefined
        ? profile === undefined
        : profile !== undefined && sameProviderProfile(previousProfile, profile);
    previousProfileRef.current = profile;
    if (unchanged && resetSignalRef.current === resetSignal) return;
    const sameProfile =
      previousProfile?.id === profile?.id ||
      (previousProfile === undefined && profile?.id === "primary");
    const sameResetSignal = resetSignalRef.current === resetSignal;
    resetSignalRef.current = resetSignal;
    const nextValues = providerFormValues(profile, defaultProfileName);
    if (sameProfile && sameResetSignal) {
      const previousValues = providerFormValues(previousProfile, defaultProfileName);
      const currentValues = getValues();
      // A save response may arrive after typing has continued. Only synchronize
      // fields still matching the previous profile; never backfill a saved key.
      for (const key of Object.keys(nextValues) as Array<keyof ProviderFormValues>) {
        if (key !== "apiKey" && sameProviderFormValue(key, currentValues, previousValues)) {
          setValue(key, nextValues[key]);
        }
      }
    } else {
      if (saveTimer.current !== undefined) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = undefined;
        onPendingAutoSaveChange?.(false);
      }
      reset(nextValues);
    }
    if (!sameProfile || !sameResetSignal) {
      clearApiKeyVersionRef.current += 1;
      clearApiKeyRef.current = false;
      setClearApiKey(false);
    }
  }, [
    defaultProfileName,
    getValues,
    onPendingAutoSaveChange,
    profile,
    reset,
    resetSignal,
    setValue,
  ]);
  useEffect(
    () => () => {
      if (saveTimer.current !== undefined) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = undefined;
      }
    },
    [],
  );
  useEffect(() => {
    setMaxConversationsDraft(String(agent.maxConversations));
  }, [agent.maxConversations]);

  const cancelAutoSave = () => {
    if (saveTimer.current === undefined) return;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    onPendingAutoSaveChange?.(false);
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

  const validateTouched = (event: FocusEvent<HTMLFormElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
    if (!target.dataset.providerField) return;
    if (target.id === "wa-provider-base-url") {
      const value = target.value.trim();
      if (!value) setError("baseUrl", { message: t("settings.provider.baseUrlInvalidError") });
      else if (isPlausibleBaseUrl(value)) clearErrors("baseUrl");
      else setError("baseUrl", { message: t("settings.provider.baseUrlInvalidError") });
    }
    if (target.id === "wa-provider-model") {
      if (target.value.trim()) clearErrors("model");
      else setError("model", { message: t("settings.provider.modelRequiredError") });
    }
  };
  const parse = (values: ProviderFormValues, silent = false): ProviderProfile | undefined => {
    // The shared contract normalizes/clamps imported settings. Live edits must
    // pass the field constraints before entering that import normalization.
    let customHeaders: unknown;
    try {
      customHeaders = values.customHeaders.trim() ? JSON.parse(values.customHeaders) : {};
    } catch {
      if (!silent) {
        setError("customHeaders", { message: t("settings.provider.headersJsonError") });
      }
      return undefined;
    }
    const originMatchesProfile =
      profile !== undefined && sameProviderOrigin(values.baseUrl, profile.baseUrl);
    const effectiveCustomHeaders =
      !originMatchesProfile && !dirtyFields.customHeaders ? {} : customHeaders;
    const parsed = ProviderProfileSchema.safeParse({
      id: profile?.id ?? "primary",
      ...values,
      customHeaders: effectiveCustomHeaders,
      apiKey: clearApiKeyRef.current
        ? undefined
        : values.apiKey || (originMatchesProfile ? profile?.apiKey : undefined),
    });
    if (!parsed.success) {
      if (silent) return undefined;
      for (const field of [
        "baseUrl",
        "customHeaders",
        "model",
        "contextWindow",
        "compactThresholdTokens",
        "compactThresholdRatio",
        "maxOutputTokens",
        "maxTurns",
      ] as const) {
        if (parsed.error.issues.some((issue) => issue.path[0] === field)) {
          setError(field, {
            message:
              field === "baseUrl"
                ? t("settings.provider.baseUrlInvalidError")
                : field === "model"
                  ? t("settings.provider.modelRequiredError")
                  : field === "customHeaders"
                    ? t("settings.provider.headersInvalidError")
                    : t("settings.provider.fieldInvalidError"),
          });
        }
      }
      if (
        parsed.error.issues.some(
          (issue) => !["baseUrl", "customHeaders"].includes(String(issue.path[0])),
        )
      )
        setError("root", { message: t("settings.provider.incompleteError") });
      return undefined;
    }
    if (formRef.current && !formRef.current.checkValidity()) return undefined;
    clearErrors();
    return parsed.data;
  };
  const saveProfile = (nextProfile: ProviderProfile) => {
    const clearing = clearApiKeyRef.current;
    const version = clearApiKeyVersionRef.current;
    const hasSavedCredentials = Boolean(
      profile?.apiKey || (profile?.customHeaders && Object.keys(profile.customHeaders).length > 0),
    );
    if (
      siteKey === undefined &&
      profile &&
      !clearing &&
      !sameProviderOrigin(nextProfile.baseUrl, profile.baseUrl) &&
      !nextProfile.apiKey &&
      hasSavedCredentials
    ) {
      setOriginClearedBackup(profile);
    } else if (nextProfile.apiKey) {
      setOriginClearedBackup(undefined);
    }
    const operation = onSave(nextProfile, clearing ? { clearApiKey: true } : undefined);
    if (clearing) {
      // Props include optimistic updates. Only a successful save acknowledges
      // this clear intent; another clear or a reset invalidates this callback.
      void Promise.resolve(operation).then(
        () => {
          if (version !== clearApiKeyVersionRef.current || !clearApiKeyRef.current) return;
          clearApiKeyRef.current = false;
          setClearApiKey(false);
        },
        () => undefined,
      );
    }
    return operation;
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
    if (parsed) await saveProfile(parsed);
  });
  autoSaveCommitRef.current = () => {
    // Typing must not paint field errors. Persist only when the draft is already valid.
    const values = getValues();
    // 键入中间态不落盘（WA-022）：API Base 校验通过前不触发保存。
    if (!isPlausibleBaseUrl(values.baseUrl)) return;
    const parsed = parse(values, true);
    if (!parsed) return;
    const projected = projectPendingSiteDrafts(parsed);
    if (!profile || !sameProviderProfile(profile, projected)) void saveProfile(projected);
  };
  const scheduleAutoSave = () => {
    if (saveTimer.current !== undefined) window.clearTimeout(saveTimer.current);
    onPendingAutoSaveChange?.(true);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = undefined;
      onPendingAutoSaveChange?.(false);
      autoSaveCommitRef.current();
    }, 500);
  };
  const clearProviderApiKey = () => {
    const targetProfileId = profile?.id;
    void (async () => {
      if (!(await confirmDialog(t("settings.provider.clearApiKeyConfirm")))) return;
      if (previousProfileRef.current?.id !== targetProfileId) return;
      clearApiKeyVersionRef.current += 1;
      clearApiKeyRef.current = true;
      setClearApiKey(true);
      setValue("apiKey", "", { shouldDirty: true });
      scheduleAutoSave();
    })();
  };
  const commitFieldValue = (target: EventTarget | null) => {
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
    const fieldName = target.name;
    if (
      fieldName !== "name" &&
      fieldName !== "baseUrl" &&
      fieldName !== "model" &&
      fieldName !== "translationModel" &&
      fieldName !== "visionModel" &&
      fieldName !== "apiKey" &&
      fieldName !== "customHeaders"
    ) {
      return;
    }
    setValue(fieldName, target.value, { shouldDirty: true, shouldValidate: false });
    if (fieldName === "baseUrl" && isPlausibleBaseUrl(target.value)) {
      clearErrors("baseUrl");
    }
    if (fieldName === "model" && target.value.trim().length > 0) {
      clearErrors("model");
    }
    if (fieldName === "apiKey" && target.value.trim().length > 0) {
      setCloudKeyPresetHint(undefined);
    }
    if (
      fieldName === "baseUrl" ||
      fieldName === "model" ||
      fieldName === "apiKey" ||
      fieldName === "customHeaders"
    ) {
      setTestStatus(undefined);
    }
  };
  const autoSave = (event: FormEvent<HTMLFormElement>) => {
    if (!(event.target instanceof HTMLElement) || !event.target.dataset.providerField) return;
    commitFieldValue(event.target);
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
    commitFieldValue(event.target);
    const key = providerSiteOverrideKey(event.target.dataset.providerSiteKey);
    if (
      key === undefined ||
      siteKey === undefined ||
      profile === undefined ||
      onSiteOverrideChange === undefined
    ) {
      // Flush valid global Options drafts immediately on blur so the Active Configuration
      // summary never lags behind the user's edited model or API Base.
      if (siteKey === undefined && event.target.dataset.providerField && !cloudKeyPresetHint) {
        const values = getValues();
        if (isPlausibleBaseUrl(values.baseUrl)) {
          const parsed = parse(values, true);
          if (parsed && (!profile || !sameProviderProfile(profile, parsed))) {
            cancelAutoSave();
            void saveProfile(parsed);
          }
        }
      }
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
    if (parsed) void saveProfile(projectPendingSiteDrafts(parsed));
  };
  const test = async () => {
    if (testPending.current) return;
    cancelAutoSave();
    setTestStatus(undefined);
    const parsed = parse(getValues());
    if (!parsed) {
      const form = formRef.current;
      const firstInvalid = form?.querySelector<HTMLElement>(
        "#wa-provider-model[aria-invalid='true'], #wa-provider-base-url[aria-invalid='true'], [aria-invalid='true']",
      );
      firstInvalid?.focus();
      return;
    }
    if (!parsed.apiKey && !isLocalProviderBaseUrl(parsed.baseUrl)) {
      setError("apiKey", { message: t("settings.provider.apiKeyRequiredError") });
      formRef.current?.querySelector<HTMLElement>("#wa-provider-api-key")?.focus();
      return;
    }
    testPending.current = true;
    setTesting(true);
    try {
      const result = await onTest(parsed);
      try {
        await saveProfile(parsed);
        setCloudKeyPresetHint(undefined);
        setTestStatus({
          kind: "success",
          latencyMs: result.latencyMs,
          summary: t("settings.provider.testSuccess", { ms: result.latencyMs }),
        });
      } catch {
        setTestStatus({
          kind: "success",
          summary: t("settings.provider.testSuccessSaveFailed"),
        });
      }
    } catch (error) {
      const { summary, detail } = presentProviderConnectionError(error, parsed, locale);
      setTestStatus({ kind: "error", summary, detail });
    } finally {
      testPending.current = false;
      setTesting(false);
    }
  };
  const fetchModels = async () => {
    if (!onFetchModels || fetchingModels) return;
    const values = getValues();
    if (!isPlausibleBaseUrl(values.baseUrl)) {
      setError("baseUrl", { message: t("settings.provider.baseUrlInvalidError") });
      setFetchModelsFeedback(t("settings.provider.fetchModelsNeedBase"));
      formRef.current?.querySelector<HTMLElement>("#wa-provider-base-url")?.focus();
      return;
    }
    const candidate = parse(
      { ...values, model: values.model.trim() || PROBE_MODEL_SENTINEL },
      true,
    );
    if (!candidate) {
      setFetchModelsFeedback(t("settings.provider.fetchModelsNeedBase"));
      return;
    }
    setFetchingModels(true);
    setFetchModelsFeedback(undefined);
    try {
      const result = await onFetchModels(candidate);
      if (result.error) {
        setFetchedModels([]);
        setFetchModelsFeedback(t("settings.provider.fetchModelsError", { error: result.error }));
        return;
      }
      const unique = Array.from(
        new Set(
          result.models
            .map((item) => item.trim())
            .filter(
              (item) => Boolean(item) && item !== PROBE_MODEL_SENTINEL && item !== "probe-model",
            ),
        ),
      );
      setFetchedModels(unique);
      if (unique.length === 0) {
        setFetchModelsFeedback(t("settings.provider.fetchModelsEmpty"));
      }
    } catch (error) {
      setFetchModelsFeedback(
        t("settings.provider.fetchModelsError", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      setFetchingModels(false);
    }
  };
  const toggleSiteOverride = (key: ProviderSiteOverrideKey) => {
    if (!siteKey || !profile || !onSiteOverrideChange) return;
    cancelAutoSave();
    const form = formRef.current;
    const active = document.activeElement;
    if (form && active instanceof HTMLElement && form.contains(active)) commitFieldValue(active);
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
  const siteToggle = (key: ProviderSiteOverrideKey, label: string, shifted = false) => {
    if (!siteKey || !profile || !onSiteOverrideChange) return null;
    return (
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
  };

  const advancedFields = (
    <>
      <SettingsField
        label={t("settings.provider.profileName")}
        id="wa-provider-name"
        optionsTag="label"
        optionsClassName="wa-field"
        advanced
      >
        <input
          id="wa-provider-name"
          aria-label={t("settings.provider.profileName")}
          data-provider-field="true"
          {...register("name")}
        />
      </SettingsField>
      <SettingsField
        label={t("settings.provider.contextWindow")}
        id="wa-context-window"
        optionsTag="label"
        optionsClassName="wa-field"
        advanced
        help={t("settings.provider.contextWindowHelp")}
      >
        <NumberInput
          id="wa-context-window"
          aria-label={t("settings.provider.contextWindow")}
          aria-invalid={Boolean(errors.contextWindow)}
          data-provider-field="true"
          type="number"
          min={0}
          max={MAX_CONTEXT_WINDOW}
          {...register("contextWindow", { valueAsNumber: true })}
        />
      </SettingsField>
      {(() => {
        const rawWindow = Number(watch("contextWindow"));
        const effectiveWindow =
          Number.isFinite(rawWindow) && rawWindow > 0 ? rawWindow : DEFAULT_CONTEXT_WINDOW;
        const rawRatio = Number(watch("compactThresholdRatio"));
        const effectiveRatio =
          Number.isFinite(rawRatio) &&
          rawRatio >= MIN_COMPACT_THRESHOLD_RATIO &&
          rawRatio <= MAX_COMPACT_THRESHOLD_RATIO
            ? rawRatio
            : DEFAULT_COMPACT_THRESHOLD_RATIO;
        const rawTokenCap = Number(watch("compactThresholdTokens"));
        const ratioOnly = Number.isFinite(rawTokenCap) && rawTokenCap === 0;
        const tokenCap = ratioOnly
          ? Number.POSITIVE_INFINITY
          : Number.isFinite(rawTokenCap) && rawTokenCap > 0
            ? Math.floor(rawTokenCap)
            : DEFAULT_COMPACT_THRESHOLD_TOKENS;
        const effectiveTokens = Math.max(
          1,
          Math.min(Math.floor(effectiveWindow * effectiveRatio), tokenCap),
        );
        const percent = Math.round(effectiveRatio * 100);
        return (
          <div className="wa-compact-threshold-block" data-settings-level="advanced">
            <div className="wa-compact-threshold-grid">
              <SettingsField
                label={t("settings.provider.compactThresholdTokens")}
                id="wa-compact-threshold-tokens"
                optionsTag="label"
                optionsClassName="wa-field"
                advanced
                help={t("settings.provider.compactThresholdTokensHelp")}
              >
                <NumberInput
                  id="wa-compact-threshold-tokens"
                  aria-label={t("settings.provider.compactThresholdTokens")}
                  aria-invalid={Boolean(errors.compactThresholdTokens)}
                  data-provider-field="true"
                  type="number"
                  min={0}
                  max={MAX_CONTEXT_WINDOW}
                  step={10_000}
                  {...register("compactThresholdTokens", { valueAsNumber: true })}
                />
              </SettingsField>
              <SettingsField
                label={t("settings.provider.compactThresholdRatio")}
                id="wa-compact-threshold-ratio"
                optionsTag="label"
                optionsClassName="wa-field"
                advanced
                help={t("settings.provider.compactThresholdRatioHelp")}
              >
                <NumberInput
                  id="wa-compact-threshold-ratio"
                  aria-label={t("settings.provider.compactThresholdRatio")}
                  aria-invalid={Boolean(errors.compactThresholdRatio)}
                  data-provider-field="true"
                  type="number"
                  min={MIN_COMPACT_THRESHOLD_RATIO}
                  max={MAX_COMPACT_THRESHOLD_RATIO}
                  step={0.05}
                  {...register("compactThresholdRatio", { valueAsNumber: true })}
                />
              </SettingsField>
            </div>
            <p className="wa-compact-threshold-preview" aria-live="polite">
              {ratioOnly
                ? t("settings.provider.compactThresholdEffectiveRatioOnly", {
                    tokens: effectiveTokens.toLocaleString(),
                    percent,
                  })
                : t("settings.provider.compactThresholdEffective", {
                    tokens: effectiveTokens.toLocaleString(),
                    cap: tokenCap.toLocaleString(),
                    percent,
                  })}
            </p>
          </div>
        );
      })()}
      <SettingsField
        label={t("settings.provider.compactTimeout")}
        id="wa-compact-timeout"
        optionsTag="label"
        optionsClassName="wa-field"
        advanced
        help={t("settings.provider.compactTimeoutHelp")}
      >
        <NumberInput
          id="wa-compact-timeout"
          key={`compact-timeout:${agent.compactTimeoutSec}:${resetSignal ?? 0}`}
          required
          aria-label={t("settings.provider.compactTimeoutAria")}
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
      </SettingsField>
      <SettingsField
        label={t("settings.provider.maxConversations")}
        id="wa-conversation-limit"
        optionsTag="label"
        optionsClassName="wa-field"
        advanced
        help={t("settings.provider.maxConversationsHelp")}
      >
        <NumberInput
          id="wa-conversation-limit"
          required
          aria-label={t("settings.provider.maxConversationsAria")}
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
                !(await confirmDialog(
                  t("settings.provider.maxConversationsConfirm", {
                    count: conversationCount,
                    limit: maxConversations,
                  }),
                ))
              ) {
                setMaxConversationsDraft(String(agent.maxConversations));
                return;
              }
            }
            onAgentChange({ ...agent, maxConversations });
          }}
        />
      </SettingsField>
      <HistoryDisplayField
        value={agent.historyDisplayMode}
        onChange={(historyDisplayMode) => onAgentChange({ ...agent, historyDisplayMode })}
        advanced
      />
      <SettingsField
        label={t("settings.provider.autoSteerModel")}
        id="wa-providerform-1"
        optionsTag="label"
        optionsClassName="wa-field"
        advanced
        help={t("settings.provider.autoSteerModelHelp")}
      >
        <input
          id="wa-providerform-1"
          key={`auto-steering-model:${agent.autoSteeringModel}:${resetSignal ?? 0}`}
          aria-label={t("settings.provider.autoSteerModelAria")}
          maxLength={200}
          defaultValue={agent.autoSteeringModel}
          placeholder={t("settings.provider.autoSteerModelPlaceholder")}
          onBlur={(event) =>
            onAgentChange({ ...agent, autoSteeringModel: event.currentTarget.value.trim() })
          }
        />
      </SettingsField>
      <SettingsField
        label={t("settings.provider.autoSteerMax")}
        id="wa-auto-steering-limit"
        optionsTag="label"
        optionsClassName="wa-field"
        advanced
        help={t("settings.provider.autoSteerMaxHelp")}
      >
        <NumberInput
          id="wa-auto-steering-limit"
          key={`auto-steering-limit:${agent.autoSteeringMax}:${resetSignal ?? 0}`}
          required
          aria-label={t("settings.provider.autoSteerMaxAria")}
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
      </SettingsField>
      <SettingsField
        label={t("settings.provider.autoSteerPrompt")}
        id="wa-providerform-2"
        optionsTag="label"
        optionsClassName="wa-field wa-span-two"
        advanced
        help={t("settings.provider.autoSteerPromptHelp")}
      >
        <textarea
          id="wa-providerform-2"
          aria-label={t("settings.provider.autoSteerPromptAria")}
          maxLength={4_000}
          rows={4}
          defaultValue={agent.autoSteerPrompt}
          placeholder={t("settings.provider.autoSteerPromptPlaceholder")}
          onBlur={(event) =>
            onAgentChange({ ...agent, autoSteerPrompt: event.currentTarget.value.trim() })
          }
        />
      </SettingsField>
    </>
  );
  const currentBaseUrl = watch("baseUrl");
  const providerPresets = [
    {
      id: "openai",
      label: "OpenAI",
      kind: "openai-compatible" as const,
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
    },
    {
      id: "anthropic",
      label: "Anthropic",
      kind: "anthropic" as const,
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-sonnet-4-20250514",
    },
    {
      id: "gemini",
      label: "Gemini",
      kind: "gemini" as const,
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash",
    },
    {
      id: "deepseek",
      label: "DeepSeek",
      kind: "openai-compatible" as const,
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
    },
    {
      id: "openrouter",
      label: "OpenRouter",
      kind: "openai-compatible" as const,
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openai/gpt-4.1-mini",
    },
    {
      id: "ollama",
      label: "Ollama",
      kind: "openai-compatible" as const,
      baseUrl: "http://localhost:11434/v1",
      model: "qwen2.5:14b",
    },
  ] as const;
  const applyProviderPreset = async (preset: (typeof providerPresets)[number]) => {
    const originChanged =
      currentBaseUrl.trim().length > 0 && !sameProviderOrigin(preset.baseUrl, currentBaseUrl);
    const hasExistingKey = Boolean(
      (!clearApiKeyRef.current && profile?.apiKey) || getValues("apiKey").trim().length > 0,
    );
    if (originChanged && hasExistingKey) {
      const confirmed = await confirmDialog({
        title: t("settings.provider.presetOverwriteTitle", { preset: preset.label }),
        description: t("settings.provider.presetOverwriteDesc"),
        confirmLabel: t("settings.provider.presetOverwriteConfirm"),
        tone: "danger",
      });
      if (!confirmed) return;
    }
    setTestStatus(undefined);
    setFetchedModels([]);
    setFetchModelsFeedback(undefined);
    setOriginClearedBackup(undefined);
    setValue("kind", preset.kind, { shouldDirty: true, shouldValidate: true });
    setValue("baseUrl", preset.baseUrl, { shouldDirty: true, shouldValidate: true });
    setValue("model", preset.model, { shouldDirty: true, shouldValidate: true });
    clearErrors(["baseUrl", "model", "apiKey"]);
    clearErrors("root");
    if (originChanged) {
      if (profile?.apiKey) {
        clearApiKeyVersionRef.current += 1;
        clearApiKeyRef.current = true;
        setClearApiKey(true);
      }
      setValue("apiKey", "", { shouldDirty: true });
      setValue("customHeaders", "", { shouldDirty: false });
    }
    const needsCloudKey = preset.id !== "ollama" && (originChanged || !hasExistingKey);
    if (needsCloudKey) {
      setCloudKeyPresetHint(t("settings.provider.cloudKeyNextStep", { preset: preset.label }));
      window.requestAnimationFrame(() => {
        formRef.current?.querySelector<HTMLInputElement>("#wa-provider-api-key")?.focus();
      });
      // Do not falsely mark an unconfigured cloud preset as saved until the user pastes a key.
      if (originChanged && profile) {
        scheduleAutoSave();
      }
    } else {
      setCloudKeyPresetHint(undefined);
      cancelAutoSave();
      autoSaveCommitRef.current();
    }
  };
  const referenceProtocols = (
    <>
      <fieldset className="wa-provider-presets" aria-label={t("settings.provider.presetsLabel")}>
        <span className="wa-provider-presets-label">{t("settings.provider.presetsLabel")}</span>
        {providerPresets.map((preset) => {
          const active =
            currentBaseUrl.trim().replace(/\/+$/u, "").toLowerCase() ===
            preset.baseUrl.toLowerCase();
          return (
            <button
              key={preset.id}
              type="button"
              className={`wa-provider-preset-btn${active ? " is-active" : ""}`}
              aria-pressed={active}
              onClick={() => void applyProviderPreset(preset)}
            >
              {preset.label}
            </button>
          );
        })}
      </fieldset>
      <span className="wa-provider-protocols-label">{t("settings.provider.protocolAria")}</span>
      <fieldset className="wa-ref-protocols" aria-label={t("settings.provider.protocolAria")}>
        {(
          [
            ["anthropic", "Anthropic", "Messages API"],
            ["openai-compatible", t("settings.protocol.openaiCompatible"), "Chat Completions API"],
            ["openai-responses", t("settings.protocol.openaiResponses"), "Responses API"],
            ["gemini", "Gemini", "Generate Content API"],
          ] as const
        ).map(([value, label, description]) => (
          <label key={value}>
            <input
              type="radio"
              className="wa-sr-only"
              data-provider-field="true"
              value={value}
              {...register("kind")}
            />
            <strong>{label}</strong>
            <small>{description}</small>
          </label>
        ))}
      </fieldset>
    </>
  );
  const referenceConnection = (
    <div className="wa-ref-provider-header-block">
      <div className="wa-ref-provider-heading">
        <h3>{t("settings.provider.heading")}</h3>
        <div>
          <button
            type="button"
            disabled={testing}
            aria-busy={testing}
            data-busy-label=""
            onClick={() => void test()}
          >
            {testing ? t("settings.provider.testing") : t("settings.provider.test")}
          </button>
        </div>
      </div>
      {testStatus && (
        <div
          className={`wa-ref-connection-feedback ${testStatus.kind === "success" ? "is-ok" : "is-error"}`}
        >
          <output
            role={testStatus.kind === "success" ? "status" : "alert"}
            className={testStatus.kind === "success" ? "is-ok" : "is-error"}
          >
            {testStatus.summary}
          </output>
          {testStatus.kind === "error" && (
            <SettingsHelp label={t("settings.provider.diagnostics")}>
              <pre>{testStatus.detail}</pre>
            </SettingsHelp>
          )}
          {testStatus.kind === "success" && onStartUsing ? (
            <button type="button" className="wa-ref-start-using-btn" onClick={onStartUsing}>
              {t("settings.provider.startUsing")}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
  // The stored range is 1…1,000,000, but a linear track puts every realistic value
  // (a few thousand to a few hundred thousand tokens) inside the first 10% — the
  // default 60,000 sat at 6% and dragging right jumped straight to 500k. Map the
  // track logarithmically over the same range so the pointer moves proportionally.
  const outputLimitForSlider = Number.isFinite(maxOutputTokens)
    ? maxOutputTokens
    : DEFAULT_MAX_OUTPUT_TOKENS;
  const sliderValue = Math.round(
    (Math.log(Math.max(1, outputLimitForSlider)) / Math.log(MAX_OUTPUT_TOKENS)) * 1_000,
  );
  const referenceOutput = (
    <section
      className="wa-ref-output"
      data-settings-level="advanced"
      aria-label={t("settings.provider.inferenceParams")}
    >
      <h3>{t("settings.provider.inferenceParams")}</h3>
      <label htmlFor="wa-output-limit">{t("settings.provider.maxTokensLabel")}</label>
      <NumberInput
        id="wa-output-limit"
        aria-label={t("settings.provider.maxOutputLabel")}
        aria-invalid={Boolean(errors.maxOutputTokens)}
        data-provider-field="true"
        type="number"
        min={1}
        max={MAX_OUTPUT_TOKENS}
        {...register("maxOutputTokens", { valueAsNumber: true })}
      />
      <input
        type="range"
        aria-label={t("settings.provider.maxOutputSliderAria")}
        min={0}
        max={1_000}
        step={1}
        value={sliderValue}
        aria-valuetext={`${outputLimitForSlider} tokens`}
        onChange={(event) => {
          const ratio = event.currentTarget.valueAsNumber / 1_000;
          const tokens = Math.min(
            MAX_OUTPUT_TOKENS,
            Math.max(1, Math.round(MAX_OUTPUT_TOKENS ** ratio)),
          );
          setValue("maxOutputTokens", tokens, {
            shouldDirty: true,
            shouldValidate: true,
          });
          scheduleAutoSave();
        }}
      />
    </section>
  );
  return (
    <form
      ref={formRef}
      className="wa-provider-form wa-ref-provider"
      onSubmit={submit}
      onInput={autoSave}
      onBlur={(event) => {
        commitSiteDraftOnBlur(event);
        const relatedTarget = event.relatedTarget;
        const movingToSiteToggle =
          relatedTarget instanceof HTMLElement && relatedTarget.closest(".wa-site-toggle") !== null;
        if (!movingToSiteToggle) validateTouched(event);
      }}
    >
      {referenceConnection}
      {referenceProtocols}
      <div className="wa-form-grid">
        <div className="wa-field wa-span-two">
          <div className="wa-field-label-row">
            <label className="wa-field-label" htmlFor="wa-provider-model">
              {t("settings.provider.model")}
            </label>
            {onFetchModels ? (
              <button
                type="button"
                className="wa-provider-fetch-models-btn"
                disabled={fetchingModels}
                aria-busy={fetchingModels}
                data-busy-label=""
                onClick={() => void fetchModels()}
              >
                {fetchingModels
                  ? t("settings.provider.fetchingModels")
                  : t("settings.provider.fetchModels")}
              </button>
            ) : null}
          </div>
          <div className="wa-field-control">
            <input
              id="wa-provider-model"
              list={fetchedModels.length > 0 ? "wa-provider-fetched-models" : undefined}
              aria-label={t("settings.provider.model")}
              aria-invalid={Boolean(errors.model)}
              data-provider-field="true"
              data-provider-site-key="model"
              data-site-draft-pending={pendingSiteDraftKeys.includes("model") ? "1" : undefined}
              placeholder={examples.model}
              {...register("model", { required: true })}
            />
            {siteToggle("model", t("settings.provider.model"))}
          </div>
          {fetchedModels.length > 0 ? (
            <>
              <datalist id="wa-provider-fetched-models">
                {fetchedModels.map((modelId) => (
                  <option key={modelId} value={modelId} />
                ))}
              </datalist>
              <div
                className="wa-provider-fetched-models"
                role="listbox"
                aria-label={t("settings.provider.selectFetchedModel")}
              >
                {fetchedModels.slice(0, 12).map((modelId) => {
                  const selected = watch("model").trim() === modelId;
                  return (
                    <button
                      key={modelId}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`wa-provider-model-chip${selected ? " is-active" : ""}`}
                      onClick={() => {
                        setValue("model", modelId, { shouldDirty: true, shouldValidate: true });
                        clearErrors("model");
                        setTestStatus(undefined);
                        scheduleAutoSave();
                      }}
                    >
                      {modelId}
                    </button>
                  );
                })}
              </div>
            </>
          ) : null}
          {fetchModelsFeedback ? (
            <small className="wa-field-error" role="status">
              {fetchModelsFeedback}
            </small>
          ) : null}
          {errors.model ? (
            <small className="wa-field-error" role="alert">
              {errors.model.message}
            </small>
          ) : null}
          <small>{t("settings.provider.modelExampleHelp")}</small>
        </div>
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
              placeholder={examples.baseUrl}
              {...register("baseUrl", { required: true })}
            />
            {siteToggle("baseUrl", "API Base")}
          </span>
          {errors.baseUrl ? (
            <small className="wa-field-error" role="alert">
              {errors.baseUrl.message}
            </small>
          ) : null}
          <small>{t("settings.provider.apiBaseHelpFull")}</small>
        </div>
        <div className="wa-field wa-span-two">
          <label className="wa-field-label" htmlFor="wa-provider-api-key">
            API Key
          </label>
          <small>{t("settings.provider.apiKeyHelp")}</small>
          <SecretInput
            id="wa-provider-api-key"
            label="API Key"
            configured={Boolean(profile?.apiKey || getValues("apiKey"))}
            onClear={clearProviderApiKey}
            clearLabel={t("settings.provider.clearApiKey")}
            autoComplete="new-password"
            data-provider-field="true"
            data-provider-site-key="apiKey"
            data-site-draft-pending={pendingSiteDraftKeys.includes("apiKey") ? "1" : undefined}
            placeholder={
              clearApiKey
                ? t("settings.field.clearedPendingSave")
                : profile?.apiKey
                  ? t("settings.field.configured")
                  : t("settings.field.notConfigured")
            }
            {...register("apiKey", {
              onChange: () => {
                if (clearApiKeyRef.current) {
                  clearApiKeyRef.current = false;
                  setClearApiKey(false);
                }
                clearErrors("apiKey");
                setCloudKeyPresetHint(undefined);
                setOriginClearedBackup(undefined);
              },
            })}
          >
            {siteToggle("apiKey", "API Key", true)}
          </SecretInput>
          {errors.apiKey ? (
            <small className="wa-field-error" role="alert">
              {errors.apiKey.message}
            </small>
          ) : null}
          {originClearedBackup ? (
            <div className="wa-provider-next-step wa-provider-origin-warning" role="status">
              <span>{t("settings.provider.originCredentialsCleared")}</span>
              <button
                type="button"
                className="wa-provider-fetch-btn"
                onClick={() => {
                  const backup = originClearedBackup;
                  setOriginClearedBackup(undefined);
                  clearApiKeyRef.current = false;
                  setClearApiKey(false);
                  setValue("kind", backup.kind, { shouldDirty: true });
                  setValue("baseUrl", backup.baseUrl, { shouldDirty: true });
                  setValue("model", backup.model, { shouldDirty: true });
                  setValue("apiKey", "", { shouldDirty: false });
                  setValue(
                    "customHeaders",
                    backup.customHeaders && Object.keys(backup.customHeaders).length > 0
                      ? JSON.stringify(backup.customHeaders, null, 2)
                      : "",
                    {
                      shouldDirty: false,
                    },
                  );
                  clearErrors(["baseUrl", "model", "apiKey", "customHeaders"]);
                  void saveProfile(backup);
                }}
              >
                {t("settings.provider.restorePreviousCredentials")}
              </button>
            </div>
          ) : null}
          {cloudKeyPresetHint ? (
            <small className="wa-provider-next-step" role="status">
              {cloudKeyPresetHint}
            </small>
          ) : null}
        </div>
        <div className="wa-field wa-span-two" data-settings-level="advanced">
          <label className="wa-field-label" htmlFor="wa-provider-custom-headers">
            {t("settings.provider.customHeaders")}
          </label>
          <div className="wa-field-control">
            <SecretTextarea
              id="wa-provider-custom-headers"
              label={t("settings.provider.customHeaders")}
              aria-invalid={Boolean(customHeadersError)}
              rows={4}
              spellCheck={false}
              data-provider-field="true"
              data-provider-site-key="customHeaders"
              data-site-draft-pending={
                pendingSiteDraftKeys.includes("customHeaders") ? "1" : undefined
              }
              placeholder={'{\n  "X-Org-Id": "org_…",\n  "X-Trace-Source": "duoflow"\n}'}
              {...register("customHeaders")}
            />
            {siteToggle("customHeaders", t("settings.provider.customHeaders"))}
            {customHeadersError ? <small role="alert">{customHeadersError}</small> : null}
            <small>{t("settings.provider.customHeadersHelp")}</small>
          </div>
        </div>
        <div className="wa-field" data-settings-level="advanced">
          <label className="wa-field-label" htmlFor="wa-provider-translation-model">
            {t("settings.provider.translationModelOpt")}
          </label>
          <span className="wa-field-control">
            <input
              id="wa-provider-translation-model"
              aria-label={t("settings.provider.translationModelOpt")}
              data-provider-field="true"
              data-provider-site-key="translationModel"
              data-site-draft-pending={
                pendingSiteDraftKeys.includes("translationModel") ? "1" : undefined
              }
              placeholder={t("settings.provider.translationModelPlaceholder")}
              {...register("translationModel")}
            />
            {siteToggle("translationModel", t("settings.provider.translationModelOpt"))}
          </span>
        </div>
        <div className="wa-field" data-settings-level="advanced">
          <label className="wa-field-label" htmlFor="wa-provider-vision-model">
            {t("settings.provider.visionModelOpt")}
          </label>
          <span className="wa-field-control">
            <input
              id="wa-provider-vision-model"
              aria-label={t("settings.provider.visionModelOpt")}
              data-provider-field="true"
              data-provider-site-key="visionModel"
              data-site-draft-pending={
                pendingSiteDraftKeys.includes("visionModel") ? "1" : undefined
              }
              placeholder={t("settings.provider.visionModelPlaceholder")}
              {...register("visionModel")}
            />
            {siteToggle("visionModel", t("settings.provider.visionModelOpt"))}
          </span>
          <small>{t("settings.provider.visionModelHelp")}</small>
        </div>
        <fieldset
          id="wa-provider-search-settings"
          className="wa-field wa-span-two wa-search-settings"
          aria-label={t("settings.provider.webSearch")}
          data-settings-level="advanced"
        >
          <legend className="wa-field-label">{t("settings.provider.webSearchOpt")}</legend>
          <small className="wa-search-description">{t("settings.provider.searchDesc")}</small>
          <div className="wa-search-controls">
            <div
              className="wa-search-protocol"
              role="radiogroup"
              aria-label={t("settings.provider.searchService")}
            >
              {(
                [
                  ["deepseek", "DeepSeek"],
                  ["tavily", "Tavily"],
                  ["brave", "Brave"],
                  ["anysearch", "AnySearch"],
                  ["searxng", "SearXNG"],
                ] as const
              ).map(([value, label]) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="wa-provider-search"
                    value={value}
                    checked={searchDraft.provider === value}
                    onChange={() => {
                      const next = switchSearchProvider(searchDraft, value);
                      const fallbackProviders = (next.fallbackProviders ?? []).filter(
                        (item) => item !== value,
                      );
                      setSearchStatus(undefined);
                      commitSearch({ ...next, fallbackProviders });
                    }}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
            <div className="wa-search-details">
              {searchDraft.provider === "anysearch" ? (
                <small className="wa-search-endpoint">{defaultSearchEndpoint("anysearch")}</small>
              ) : (
                <>
                  <input
                    aria-label={
                      searchDraft.provider === "searxng"
                        ? t("settings.provider.searxngEndpoint")
                        : isZhLocale
                          ? "搜索服务地址"
                          : "Search endpoint"
                    }
                    value={searchDraft.endpoint}
                    placeholder={
                      defaultSearchEndpoint(searchDraft.provider) || "https://searx.example"
                    }
                    onChange={(event) => {
                      setSearchStatus(undefined);
                      setSearchDraft(setSearchEndpoint(searchDraft, event.currentTarget.value));
                    }}
                    onBlur={() => flushSearch()}
                  />
                  <small className="wa-search-endpoint">
                    {isZhLocale
                      ? "仅使用可信地址，密钥会发送至该地址。"
                      : "Use a trusted endpoint. It receives your API key."}
                  </small>
                </>
              )}
              {searchDraft.provider === "anysearch" ? (
                <SecretTextarea
                  id="wa-provider-search-api-key"
                  label={t("settings.provider.searchApiKey")}
                  className="wa-anysearch-key-input"
                  rows={2}
                  spellCheck={false}
                  value={searchDraft.apiKey}
                  placeholder={t("settings.provider.searchKeyAnySearchPlaceholder")}
                  onChange={(event) => {
                    setSearchStatus(undefined);
                    setSearchDraft(updateSearchApiKey(searchDraft, event.currentTarget.value));
                  }}
                  onBlur={() => flushSearch()}
                />
              ) : (
                <SecretInput
                  id="wa-provider-search-api-key"
                  label={t("settings.provider.searchApiKey")}
                  autoComplete="new-password"
                  configured={Boolean(searchDraft.apiKey)}
                  value={searchDraft.apiKey}
                  placeholder={t("settings.field.notConfigured")}
                  onChange={(event) => {
                    setSearchStatus(undefined);
                    setSearchDraft(updateSearchApiKey(searchDraft, event.currentTarget.value));
                  }}
                  onBlur={() => flushSearch()}
                />
              )}
              {searchDraft.provider === "anysearch" ? (
                <small className="wa-search-key-feedback" aria-live="polite">
                  {anySearchKeyFeedback}
                </small>
              ) : null}
              <div className="wa-provider-actions">
                <button
                  type="button"
                  className="wa-outline-command"
                  disabled={testingSearch || !configured(searchDraft, searchDraft.provider)}
                  onClick={() => void testSearch()}
                >
                  {testingSearch
                    ? t("settings.provider.testing")
                    : t("settings.provider.testSearch")}
                </button>
                {searchStatus ? (
                  <output className={searchStatus.startsWith("搜索可用") ? "is-ok" : "is-error"}>
                    {searchStatus}
                  </output>
                ) : null}
              </div>
            </div>
            <SearchRouting
              search={searchDraft}
              save={commitSearch}
              onSelectPrimary={(id) => {
                const next = switchSearchProvider(searchDraft, id);
                const fallbackProviders = (next.fallbackProviders ?? []).filter(
                  (item) => item !== id,
                );
                setSearchStatus(undefined);
                commitSearch({ ...next, fallbackProviders });
              }}
              zh={isZhLocale}
            />
          </div>
        </fieldset>
        <div
          className="wa-provider-advanced-divider wa-span-two"
          data-settings-level="advanced"
          aria-hidden="true"
        >
          <span>{isZhLocale ? "模型参数与上下文" : "Model & context parameters"}</span>
        </div>
        {advancedFields}
      </div>
      {referenceOutput}
      {errors.root ? (
        <p className="wa-form-error" role="alert">
          {errors.root.message}
        </p>
      ) : null}
    </form>
  );
}
