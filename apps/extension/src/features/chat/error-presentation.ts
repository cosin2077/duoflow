/**
 * Turns raw provider/runtime failures (often English, often verbose) into one
 * short Chinese summary plus an optional hint, keeping the raw text as details.
 */
export interface PresentedError {
  summary: string;
  hint?: string;
  detail: string;
  settingsRelated: boolean;
  settingsTarget?: "model" | "live";
  hideDetail?: boolean;
}

export const PAGE_CONTEXT_ERROR = {
  summary: "页面连接已失效",
  hint: "请回到目标网页，等待加载完成后重试；仍不可用时刷新页面。",
};

/**
 * Checked before the "already Chinese" shortcut. A transport failure reads as Chinese guidance
 * but carries a raw English tail, so it must still be reduced to a short summary; otherwise the
 * summary and details are identical and the raw text leaks into the alert itself.
 *
 * These patterns deliberately stay narrow: a plain Chinese sentence that merely mentions the
 * network (for example the run-failure guidance) must keep passing through verbatim, which is
 * why the broader `/网络/` rule remains in RULES below.
 */
const LIVE_CONFIG_RULES: Array<{
  test: RegExp;
  summary: string;
  hint: string;
  enSummary: string;
  enHint: string;
}> = [
  {
    test: /未配置\s*Google\s*Gemini\s*API\s*Key|Live\s*模式尚未配置\s*Google\s*Gemini\s*API\s*Key|Live\s+mode\s+requires\s+a\s+Google\s+Gemini\s+API\s+Key/iu,
    summary: "Live 模式尚未配置 Google Gemini API Key",
    hint: "请先在「设置 → Agent 安全护栏 → 实时视频流模型配置」填写 Google Gemini API Key 或复用已有 Gemini 凭据。",
    enSummary: "Live mode requires a Google Gemini API Key",
    enHint:
      "Add a Google Gemini API Key or reuse an existing Gemini profile in Settings → Agent & Safety → Live Video Stream Model.",
  },
  {
    test: /实时视频流模型已关闭|Live\s+video\s+stream\s+model\s+is\s+disabled/iu,
    summary: "实时视频流模型已关闭",
    hint: "请先在「设置 → Agent 安全护栏 → 实时视频流模型配置」或快捷设置中启用后再开启 Live。",
    enSummary: "Live video stream model is disabled",
    enHint:
      "Enable Live Video Stream Model in Settings → Agent & Safety or Quick Settings before starting Live.",
  },
  {
    test: /不支持\s*Gemini\s*Live\s*Interactions\s*API|Live\s*模式当前.*模型不受支持|does\s+not\s+support\s+Gemini\s+Live\s+Interactions\s+API/iu,
    summary: "Live 模式当前所选模型不受支持",
    hint: "请在「设置 → Agent 安全护栏 → 实时视频流模型配置」中选择 gemini-live-1 或 gemini-live-duplex-1。",
    enSummary: "Selected Live model is not supported",
    enHint:
      "Choose gemini-live-1 or gemini-live-duplex-1 in Settings → Agent & Safety → Live Video Stream Model.",
  },
];

const TRANSPORT_RULES: Array<{ test: RegExp; summary: string; hint?: string; settings?: boolean }> =
  [
    {
      test: /无法解析模型服务地址|dns|ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED|域名不存在/iu,
      summary: "无法解析模型服务地址",
      hint: "通常是 API 地址写错或域名失效，请到设置中检查 API 地址。",
      settings: true,
    },
    {
      test: /无法连接模型服务|failed to fetch|fetch failed|networkerror|ERR_CONNECTION|ERR_INTERNET_DISCONNECTED|\bECONN(?:REFUSED|RESET|ABORTED)\b|socket hang up/iu,
      summary: "网络连接失败",
      hint: "请检查网络、代理或 API 地址。",
      settings: true,
    },
  ];

const RULES: Array<{ test: RegExp; summary: string; hint?: string; settings?: boolean }> = [
  {
    test: /no active provider|未配置.*模型|配置.*模型|missing api key|api key is required/iu,
    summary: "尚未配置模型",
    hint: "请在设置中填写 API 地址、密钥和模型。",
    settings: true,
  },
  {
    test: /\b401\b|unauthori[sz]ed|invalid api key|incorrect api key|authentication/iu,
    summary: "API 密钥无效或已过期",
    hint: "请在设置中检查 API 密钥。",
    settings: true,
  },
  {
    test: /\b403\b|forbidden|permission denied/iu,
    summary: "没有权限使用该模型或接口",
    hint: "请检查密钥权限或更换模型。",
    settings: true,
  },
  {
    test: /UI tool is not registered|unknown tool|tool\b.*not found|unregistered tool|tool is not registered/iu,
    summary: "工具调用失败",
    hint: "模型尝试调用了未注册的工具，可以重试或换种方式描述需求。",
    settings: false,
  },
  {
    test: /\b404\b|not found|model .*does not exist|unknown model|no such model/iu,
    summary: "接口地址或模型不存在",
    hint: "请检查 API 地址和模型名称。",
    settings: true,
  },
  {
    test: /\b429\b|rate.?limit|quota|too many requests|insufficient.?(balance|quota)/iu,
    summary: "请求过于频繁或额度不足",
    hint: "稍后重试，或检查账户额度。",
  },
  {
    test: /provider.*unavailable|temporarily unavailable|\b50[0-4]\b|overloaded|upstream|bad gateway/iu,
    summary: "模型服务暂时不可用",
    hint: "稍后重试，或在设置中换一个模型。",
  },
  {
    test: /stream is invalid|invalid json|unexpected token|malformed/iu,
    summary: "模型返回的数据无法解析",
    hint: "可能是网关或模型兼容问题，可重试或更换模型。",
  },
  {
    test: /not waiting for recovery/iu,
    summary: "该任务已在运行或已结束",
    hint: "已自动同步最新任务状态，无需重复恢复。",
  },
  {
    test: /timed? ?out|超时|deadline|no valid stream event within|no output within|stream made no progress for/iu,
    summary: "请求超时",
    hint: "网络较慢或模型响应过久，可手动重试。",
  },
  {
    test: /failed to fetch|fetch failed|network|ECONN|ENOTFOUND|CORS|socket|网络|无法连接模型服务|ERR_CONNECTION/iu,
    summary: "网络连接失败",
    hint: "请检查网络、代理或 API 地址。",
    settings: true,
  },
  {
    test: /sender document is not registered|STALE_TARGET/iu,
    ...PAGE_CONTEXT_ERROR,
  },
];

const PREFIX = /^(请求失败|模型请求失败|Agent 运行失败)[：:]\s*/u;
const STREAM_ERROR_PREFIX = /^Provider stream error:\s*/iu;

export function presentError(raw: string | undefined, locale?: string): PresentedError {
  const detail = String(raw ?? "")
    .replace(PREFIX, "")
    .trim();
  const isEnglish = Boolean(locale && !locale.toLowerCase().startsWith("zh"));
  if (/the run is not active|the run is not available/iu.test(detail))
    return {
      summary: "任务状态已更新",
      hint: "这次任务已结束或正在恢复，请查看对话中的最新状态。",
      detail,
      settingsRelated: false,
    };
  for (const rule of LIVE_CONFIG_RULES) {
    if (rule.test.test(detail))
      return {
        summary: isEnglish ? rule.enSummary : rule.summary,
        hint: isEnglish ? rule.enHint : rule.hint,
        detail,
        settingsRelated: true,
        settingsTarget: "live",
        hideDetail: true,
      };
  }
  for (const rule of TRANSPORT_RULES) {
    if (rule.test.test(detail))
      return {
        summary: rule.summary,
        ...(rule.hint ? { hint: rule.hint } : {}),
        detail,
        settingsRelated: rule.settings === true,
      };
  }
  // Short Chinese messages that reached the app as guidance stay verbatim (minus the raw
  // "Provider stream error:" transport wrapper). Anything carrying a long Latin detail falls
  // through to the generic summary below.
  const displayDetail = detail.replace(STREAM_ERROR_PREFIX, "").trim() || detail;
  if (
    /[\u4e00-\u9fff]/u.test(displayDetail) &&
    displayDetail.length <= 120 &&
    !/[A-Za-z]{12,}/u.test(displayDetail)
  )
    return {
      summary: displayDetail,
      detail,
      settingsRelated: /密钥|API|模型|配置|地址/u.test(displayDetail),
    };
  for (const rule of RULES) {
    if (rule.test.test(detail))
      return {
        summary: rule.summary,
        ...(rule.hint ? { hint: rule.hint } : {}),
        detail,
        settingsRelated: rule.settings === true,
      };
  }
  // Already-Chinese messages are shown as-is; anything else gets a generic summary.
  const looksChinese = /[\u4e00-\u9fff]/u.test(displayDetail) && displayDetail.length <= 120;
  return {
    summary: looksChinese ? displayDetail : "请求失败",
    ...(looksChinese ? {} : { hint: "可以重试，或查看详情排查原因。" }),
    detail,
    // An unclassified provider failure most often comes from how the model endpoint is
    // configured, so keep the settings shortcut available rather than only offering "retry".
    settingsRelated: /provider|model|api|endpoint|key|unauthori|forbidden/iu.test(detail),
  };
}

/**
 * Converts an unknown thrown error into a concise, user-facing summary suitable
 * for inline notices and toasts, avoiding raw English internal error codes.
 */
export function formatErrorSummary(error: unknown, fallback: string): string {
  const raw =
    error instanceof Error
      ? error.message
      : error !== null &&
          typeof error === "object" &&
          "message" in error &&
          typeof (error as { message?: unknown }).message === "string"
        ? (error as { message: string }).message
        : "";
  if (!raw.trim()) return fallback;
  const presented = presentError(raw);
  return presented.summary === "请求失败" ? fallback : presented.summary;
}
