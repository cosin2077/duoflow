import { type ProviderProfile, ProviderProfileSchema } from "@web-assist/contracts";
import { EyeOff, Save } from "lucide-react";
import { useForm } from "react-hook-form";

interface ProviderFormValues {
  name: string;
  kind: ProviderProfile["kind"];
  baseUrl: string;
  model: string;
  apiKey: string;
}

export function ProviderForm({
  profile,
  onSave,
}: {
  profile: ProviderProfile;
  onSave(profile: ProviderProfile): void | Promise<void>;
}) {
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<ProviderFormValues>({
    defaultValues: {
      name: profile.name,
      kind: profile.kind,
      baseUrl: profile.baseUrl,
      model: profile.model,
      apiKey: "",
    },
  });
  const submit = handleSubmit(async (values) => {
    if (!values.baseUrl.startsWith("https://")) {
      setError("baseUrl", { message: "API 地址需要是完整的 HTTPS URL" });
      return;
    }
    const parsed = ProviderProfileSchema.safeParse({
      ...profile,
      ...values,
      apiKey: values.apiKey || profile.apiKey,
    });
    if (!parsed.success) {
      setError("root", { message: "模型配置不完整，请检查各字段" });
      return;
    }
    await onSave(parsed.data);
  });

  return (
    <form className="wa-provider-form" onSubmit={submit}>
      <div className="wa-form-grid">
        <label>
          配置名称
          <input {...register("name", { required: true })} />
        </label>
        <label>
          协议
          <select {...register("kind")}>
            <option value="openai-compatible">OpenAI-compatible</option>
            <option value="anthropic">Anthropic</option>
            <option value="gemini">Gemini</option>
          </select>
        </label>
        <label className="wa-span-two">
          API 地址
          <input
            aria-invalid={Boolean(errors.baseUrl)}
            {...register("baseUrl", { required: true })}
          />
          {errors.baseUrl ? <span role="alert">{errors.baseUrl.message}</span> : null}
        </label>
        <label>
          模型
          <input {...register("model", { required: true })} />
        </label>
        <label>
          API Key
          <span className="wa-secret-input">
            <input
              type="password"
              autoComplete="new-password"
              placeholder={profile.apiKey ? "已保存，留空保持不变" : "输入 API Key"}
              {...register("apiKey")}
            />
            <EyeOff aria-hidden="true" size={16} />
          </span>
        </label>
      </div>
      {errors.root ? <p role="alert">{errors.root.message}</p> : null}
      <button className="wa-primary-command" type="submit" disabled={isSubmitting}>
        <Save aria-hidden="true" size={16} /> 保存模型配置
      </button>
    </form>
  );
}
