import { PRODUCT_NAME } from "@web-assist/brand";
import { useEffect, useState } from "react";

import { findActiveProvider } from "../../src/features/settings/model";
import { chromeSettingsSource } from "../../src/features/settings/source";
import { chromeExtensionSource } from "../../src/features/shell/source";
import { ModelSetupCard } from "./ModelSetupCard";

const exampleTasks = [
  {
    title: "总结此页",
    description: "把当前页面的要点整理成清单。",
    prompt: "总结当前页面的主要内容，用要点列出。",
  },
  {
    title: "填表示例",
    description: "简化填表说明，提交前会先请你确认。",
    prompt: "读取当前页面的表单，说明每个字段该怎么填，先不要提交。",
  },
  {
    title: "比较两页",
    description: "打开另一个页面，与当前页对比异同。",
    prompt: "比较当前页和我打开的另一个页面，列出主要异同。",
  },
];

export function WelcomeApp() {
  const [providerConfigured, setProviderConfigured] = useState<boolean>();
  const [copied, setCopied] = useState<number>();
  const [sidebarError, setSidebarError] = useState<string>();
  const [settingsError, setSettingsError] = useState(false);

  useEffect(() => {
    let active = true;
    let receivedUpdate = false;
    const unsubscribe = chromeSettingsSource.subscribe?.((settings) => {
      receivedUpdate = true;
      setProviderConfigured(Boolean(findActiveProvider(settings)));
    });
    void chromeSettingsSource
      .load()
      .then((settings) => {
        if (active && !receivedUpdate) setProviderConfigured(Boolean(findActiveProvider(settings)));
      })
      .catch(() => {
        if (active && !receivedUpdate) setProviderConfigured(false);
      });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  const runExample = async (index: number) => {
    const prompt = exampleTasks[index]?.prompt;
    if (prompt === undefined) return;
    let copiedPrompt = false;
    try {
      await navigator.clipboard.writeText(prompt);
      copiedPrompt = true;
    } catch {
      // 剪贴板不可用时仍然尝试打开目标网页与侧栏。
    }
    try {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const normalTab = tabs.find((tab) => tab.url?.startsWith("http"));
      if (normalTab?.id !== undefined) {
        await chrome.tabs.update(normalTab.id, { active: true });
        await chrome.sidePanel.open({ tabId: normalTab.id });
        if (copiedPrompt) setCopied(index);
        setSidebarError(undefined);
        return;
      }
      // 找不到可用的普通网页时新建示例网页并在其上打开侧栏，避免谎称“侧栏已打开”却跳转设置页。
      const tab = await chrome.tabs.create({ url: "https://example.com", active: true });
      if (tab.id === undefined) {
        setSidebarError("没能打开侧栏。请打开任意网页，再点击扩展图标。");
        return;
      }
      await chrome.sidePanel.open({ tabId: tab.id });
      if (copiedPrompt) setCopied(index);
      setSidebarError(undefined);
    } catch {
      setSidebarError("没能打开侧栏。请打开任意网页，再点击扩展图标。");
    }
  };

  return (
    <main className="wa-welcome">
      <header className="wa-welcome-hero">
        <img
          src={chrome.runtime.getURL("icons/web-assist-logo.png")}
          alt=""
          width={72}
          height={72}
        />
        <div>
          <h1>{PRODUCT_NAME}</h1>
          <p>在网页旁边对话的浏览器助手：读页面、填表单、跨页做任务。</p>
        </div>
        <button type="button" className="wa-welcome-quiet" onClick={() => window.close()}>
          开始使用
        </button>
      </header>

      <ModelSetupCard providerConfigured={providerConfigured} />

      <section className="wa-welcome-card">
        <h2>2 · 三个可以立刻试的任务</h2>
        <div
          className={`wa-welcome-tasks${providerConfigured === false ? " is-pending-setup" : ""}`}
        >
          {exampleTasks.map((task, index) => (
            <article key={task.title} className="wa-welcome-task">
              <h3>{task.title}</h3>
              <p>{task.description}</p>
              <button type="button" onClick={() => void runExample(index)}>
                {copied === index ? "已复制，侧栏已打开" : "复制指令并打开侧栏"}
              </button>
            </article>
          ))}
        </div>
        <p className="wa-welcome-note">
          示例指令会复制到剪贴板并打开侧栏；粘贴到侧栏输入框发送即可开始。
        </p>
        {sidebarError ? <p role="alert">{sidebarError}</p> : null}
      </section>

      <section className="wa-welcome-card">
        <h2>3 · 关于调试黄条</h2>
        <p>
          任务替你点击网页时需要 Chrome 调试权限：浏览器顶部会出现黄色提示条， 任务结束或空闲约 30
          秒后自动消失。
        </p>
      </section>

      <footer>
        <button
          type="button"
          className="wa-welcome-quiet"
          onClick={() => {
            setSettingsError(false);
            void chromeExtensionSource.openSettings().catch(() => setSettingsError(true));
          }}
        >
          打开完整设置
        </button>
        {settingsError ? <p role="alert">无法打开设置，请重试。</p> : null}
      </footer>
    </main>
  );
}
