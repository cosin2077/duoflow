import { ProviderProfileSchema } from "@web-assist/contracts";
import { useState } from "react";

import { chromeSettingsSource } from "../../src/features/settings/source";

// 欢迎页内联模型配置（WA-043）：填写后保存并测试；复用 settings.provider.save /
// settings.provider.test 通道，不引入新的 RPC。
export function ModelSetupCard({
  providerConfigured,
  onConfigured,
}: {
  providerConfigured: boolean | undefined;
  onConfigured: () => void;
}) {
  const [kind, setKind] = useState("openai-compatible");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);

  const saveAndTest = async () => {
    setBusy(true);
    setStatus(undefined);
    try {
      const profile = ProviderProfileSchema.parse({
        id: "primary",
        name: "主模型",
        kind,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim() || undefined,
        contextWindow: 1_000_000,
        maxTurns: 2_000,
      });
      // 保存和测试是两步：保存先落盘，测试只是验证连通性。测试失败
      // 不能再报成“保存或连接失败”——保存其实已经成功，设置页和侧栏
      // 都已经能用这份配置；只告诉用户测试没通过、去查地址密钥模型。
      await chromeSettingsSource.saveProvider(profile, undefined);
      try {
        const result = await chromeSettingsSource.testProvider(profile);
        setStatus({ ok: true, text: `已保存并连接成功（${result.latencyMs}ms）` });
        onConfigured();
      } catch (testError) {
        const message = testError instanceof Error ? testError.message : "";
        setStatus({
          ok: false,
          text: message
            ? `配置已保存，但连接测试失败：${message}`
            : "配置已保存，但连接测试失败，请检查地址、密钥和模型",
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      setStatus({
        ok: false,
        text: message ? `保存或连接失败：${message}` : "保存或连接失败，请检查地址、密钥和模型",
      });
    } finally {
      setBusy(false);
    }
  };

  if (providerConfigured === undefined) {
    return (
      <section className="wa-welcome-card">
        <h2>1 · 配置模型</h2>
        <p>正在读取模型配置…</p>
      </section>
    );
  }
  if (providerConfigured) {
    return (
      <section className="wa-welcome-card">
        <h2>1 · 配置模型</h2>
        <p>
          模型已配置。需要调整时，打开
          <button
            type="button"
            className="wa-welcome-inline-link"
            onClick={() => void chrome.tabs.create({ url: chrome.runtime.getURL("options.html") })}
          >
            完整设置
          </button>
          。
        </p>
        {status ? (
          <output
            className={status.ok ? "is-ok" : "is-error"}
            role={status.ok ? "status" : "alert"}
          >
            {status.text}
          </output>
        ) : null}
      </section>
    );
  }
  return (
    <section className="wa-welcome-card">
      <h2>1 · 配置模型</h2>
      <p>填写服务商提供的模型接入信息；Key 仅保存在本机浏览器中。</p>
      <form
        className="wa-welcome-form"
        onSubmit={(event) => {
          event.preventDefault();
          void saveAndTest();
        }}
      >
        <label>
          <span>接口类型</span>
          <select value={kind} onChange={(event) => setKind(event.currentTarget.value)}>
            <option value="openai-compatible">OpenAI-compatible</option>
            <option value="anthropic">Anthropic</option>
            <option value="gemini">Gemini</option>
          </select>
          <small>不确定时选 OpenAI-compatible。</small>
        </label>
        <label>
          <span>API Base</span>
          <input
            value={baseUrl}
            placeholder="https://api.example.com/v1"
            onChange={(event) => setBaseUrl(event.currentTarget.value)}
          />
          <small>从服务商控制台复制的完整根地址。</small>
        </label>
        <label>
          <span>API Key</span>
          <input
            type="password"
            value={apiKey}
            placeholder="仅保存在本机浏览器中"
            onChange={(event) => setApiKey(event.currentTarget.value)}
          />
        </label>
        <label>
          <span>主模型</span>
          <input
            value={model}
            placeholder="服务商提供的模型 ID"
            onChange={(event) => setModel(event.currentTarget.value)}
          />
        </label>
        <div className="wa-welcome-actions">
          <button type="submit" disabled={busy || !baseUrl.trim() || !model.trim()}>
            {busy ? "正在连接…" : "保存并测试"}
          </button>
          {status ? (
            <output
              className={status.ok ? "is-ok" : "is-error"}
              role={status.ok ? "status" : "alert"}
            >
              {status.text}
            </output>
          ) : null}
        </div>
      </form>
    </section>
  );
}
