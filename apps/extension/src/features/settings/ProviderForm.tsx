import { type ProviderProfile, ProviderProfileSchema } from "@web-assist/contracts";
import { Eye, EyeOff, Save, Wifi } from "lucide-react";
import { useState } from "react";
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
  onSave,
  onTest,
}: {
  profile?: ProviderProfile;
  onSave(profile: ProviderProfile): void | Promise<void>;
  onTest(profile: ProviderProfile): Promise<ProviderConnectionResult>;
}) {
  const [showSecret, setShowSecret] = useState(false);
  const [testStatus, setTestStatus] = useState<string>();
  const {
    register,
    handleSubmit,
    getValues,
    setError,
    formState: { errors, isSubmitting },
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

  const parse = (values: ProviderFormValues): ProviderProfile | undefined => {
    const parsed = ProviderProfileSchema.safeParse({
      id: profile?.id ?? "primary",
      ...values,
      apiKey: values.apiKey || profile?.apiKey,
    });
    if (!parsed.success) {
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
  const test = async () => {
    setTestStatus(undefined);
    const parsed = parse(getValues());
    if (!parsed) return;
    try {
      const result = await onTest(parsed);
      setTestStatus(`连接成功（耗时 ${result.latencyMs}ms）`);
    } catch {
      setTestStatus("连接测试失败，请检查 API 地址、密钥和模型");
    }
  };

  return (
    <form className="wa-provider-form" onSubmit={submit}>
      <div className="wa-form-grid">
        <label className="wa-field wa-span-two">
          <span>API Base</span>
          <input
            aria-label="API Base"
            aria-invalid={Boolean(errors.baseUrl)}
            placeholder="https://api.example.com/v1"
            {...register("baseUrl", { required: true })}
          />
          {errors.baseUrl ? <small role="alert">{errors.baseUrl.message}</small> : null}
        </label>
        <label className="wa-field wa-span-two">
          <span>API Key</span>
          <span className="wa-secret-input">
            <input
              type={showSecret ? "text" : "password"}
              autoComplete="new-password"
              placeholder={profile?.apiKey ? "已保存，留空保持不变" : "输入 API Key"}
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
        <label className="wa-field">
          <span>配置名称</span>
          <input aria-label="配置名称" {...register("name", { required: true })} />
        </label>
        <label className="wa-field">
          <span>Provider 协议</span>
          <select aria-label="Provider 协议" {...register("kind")}>
            <option value="openai-compatible">OpenAI-compatible</option>
            <option value="anthropic">Anthropic</option>
            <option value="gemini">Gemini</option>
          </select>
        </label>
        <label className="wa-field wa-span-two">
          <span>主模型</span>
          <input
            aria-label="主模型"
            placeholder="模型 ID"
            {...register("model", { required: true })}
          />
          <small>建议选择非思考的快速模型，网页操作响应更快。</small>
        </label>
        <label className="wa-field">
          <span>翻译模型（可选）</span>
          <input aria-label="翻译模型（可选）" {...register("translationModel")} />
        </label>
        <label className="wa-field">
          <span>视觉模型（可选）</span>
          <input aria-label="视觉模型（可选）" {...register("visionModel")} />
        </label>
        <label className="wa-field">
          <span>Context 窗口</span>
          <input
            aria-label="Context 窗口"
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
            type="number"
            min={1}
            max={10_000}
            {...register("maxTurns", { valueAsNumber: true })}
          />
        </label>
      </div>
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
        <button className="wa-primary-command" type="submit" disabled={isSubmitting}>
          <Save aria-hidden="true" />
          保存模型配置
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
