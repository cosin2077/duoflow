import { PRODUCT_NAME } from "@duoflow/brand";
import type { Locale } from "./html.ts";
import { footer, GITHUB_REPO_URL, header, SITE_CONTACT } from "./html.ts";

export function privacy(locale: Locale): string {
  const en = locale === "en";
  const sections = en
    ? [
        [
          "local-first",
          "Local-first by design",
          `<p>${PRODUCT_NAME} is an open-source Chrome extension designed to keep your data on your device. Conversations, notes, clips, files, task state, and preferences are stored locally in your browser profile. Model, search, and server credentials stay inside trusted extension settings and are never exposed to page scripts.</p><p>We do not run an account system, sell personal data, or use your content for advertising.</p>`,
        ],
        [
          "website",
          "When you visit this website",
          "<p>This website contains no ads, no analytics scripts, and no tracking cookies. Fonts and assets are served from the same origin, and a browser-session flag only remembers if you dismiss the top notice. Standard web server logs (such as IP address, path, timestamp, and errors) may be processed to serve and protect the site. The interactive demo runs purely in your browser and makes no AI requests.</p>",
        ],
        [
          "permissions",
          "Browser permissions and page access",
          "<p>To work alongside web pages, the extension injects lightweight page components and requests browser permissions such as tabs, tab groups, navigation, storage, scripting, cookies, clipboard write, downloads, offscreen tab capture (for Teach Me Once recordings and optional Vision Stream frames), and debugger access. Bookmarks, browsing history, and Native Companion are optional permissions. Injecting page components does <strong>not</strong> send page content to an AI model on its own — content is only processed when you invoke or enable a feature.</p><p>You control how much autonomy the agent has through three permission modes: <strong>read-only</strong>, <strong>confirm as needed</strong>, and <strong>automatic</strong>. Features you explicitly turn on (such as Vision Stream, monitors, hooks, or execution tracing) may continue running across requests until you disable them.</p>",
        ],
        [
          "providers",
          "Your model providers and connected services",
          `<p>${PRODUCT_NAME} does not bundle a model. When you run a task, the relevant prompt, page context, screenshots, files, or tool results are sent directly to the model provider, search API, or other service <strong>you</strong> configured. Their privacy policies and retention rules apply to that traffic.</p><p>If you optionally connect a self-hosted ${PRODUCT_NAME} server or Native Companion, data flows to the machine or server you choose. A server you host stays under your control; a server run by someone else is governed by its operator.</p>`,
        ],
        [
          "drive",
          "Cloud sync (GitHub Gist & Google Drive)",
          "<p><strong>GitHub Encrypted Config Sync</strong> is optional and requests only the <code>gist</code> scope (via OAuth Device Flow or a personal access token). Settings — including configured provider API keys — are encrypted locally with AES-256-GCM before uploading to a private Gist. If you keep <em>Remember passphrase</em> enabled, your passphrase is stored locally in <code>chrome.storage.local</code>; uncheck it to enter the passphrase manually each time.</p><p><strong>Google Drive backup</strong> is also optional. The requested OAuth scope matches the mode you pick: <code>drive.file</code> for app-created files, or broader <code>drive</code> access if you choose full Drive management. You can revoke access anytime from your Google Account and disconnect in settings (disconnecting does not delete files already saved in Drive).</p><p>Cloud sync data is used solely to provide the user-initiated backup or sync feature you enabled — never for advertising, sale, creditworthiness, or unrelated model training.</p>",
        ],
        [
          "control",
          "Exports, backups, and your choices",
          "<p>Local data remains in your browser until you delete it or uninstall the extension. Password-protected backups are encrypted with the passphrase you supply; plain exports and remote archives are not automatically end-to-end encrypted, so treat exported files as private.</p><p>At any time, you can switch providers, revoke optional permissions, clear local storage, export your data, or uninstall the extension. For data stored on an external provider or server, manage or delete it directly through that service.</p>",
        ],
        [
          "contact",
          "Updates and contact",
          `<p>${PRODUCT_NAME} is not intended for children under 13 (or the minimum age of digital consent in your region). As this open-source project evolves, we may update this page and reflect the latest date at the top.</p><p>Questions or feedback? Open an issue on <a href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer">GitHub</a> or email <a href="mailto:${SITE_CONTACT}">${SITE_CONTACT}</a>. See also our <a href="/tos/">Terms of service</a>.</p>`,
        ],
      ]
    : [
        [
          "local-first",
          "本地优先的设计",
          `<p>${PRODUCT_NAME} 是一个开源 Chrome 扩展，核心设计是把数据留在你自己的设备上。会话记录、笔记、摘录、文件、任务状态和偏好设置都保存在本地浏览器配置中；模型、搜索和服务端凭据仅保存在可信扩展设置里，不会暴露给网页脚本。</p><p>本项目没有账号体系，不出售个人数据，也不会将你的内容用于广告。</p>`,
        ],
        [
          "website",
          "访问官网时",
          "<p>本官网没有任何广告、统计分析脚本或跟踪 Cookie，字体与静态资源均由本站直接提供；仅用浏览器会话状态记住你是否关闭了顶部提示。托管服务器和反向代理可能记录常规请求日志（如 IP、路径、时间和错误）以保障站点正常运行。首页交互演示完全在浏览器本地模拟，不会发起真实 AI 请求。</p>",
        ],
        [
          "permissions",
          "浏览器权限与页面访问",
          "<p>为了在网页旁协作，扩展会注入轻量页面组件，并声明标签页、标签组、导航、存储、脚本、Cookie、剪贴板写入、下载、离屏标签页捕获（用于「教我做一遍」录屏与可选的 Vision Stream 截帧）以及调试器等能力所需权限；书签、历史记录与 Native Companion 为可选权限。页面注入本身<strong>不等于</strong>把网页发给 AI——只有当你主动触发或开启某项能力时，才会读取并处理相应页面内容或截图。</p><p>你可以通过三种权限模式控制 Agent 的自主程度：<strong>只读</strong>、<strong>按需确认</strong>、<strong>自动执行</strong>。如果你主动开启了 Vision Stream、监控、Hook 或轨迹记录，它们会持续运行直到你关闭。</p>",
        ],
        [
          "providers",
          "你选择的模型与外部服务",
          `<p>${PRODUCT_NAME} 不内置模型。当你执行任务时，相关的提示词、页面上下文、截图、文件或工具结果会直接发送到<strong>你自己配置</strong>的模型服务商、搜索 API 或其他外部服务，其数据处理和保留策略由对应服务商决定。</p><p>如果你可选连接了自托管的 ${PRODUCT_NAME} 服务端或 Native Companion，相关数据会发往你指定的机器或服务器；自托管环境完全由你掌控，第三方托管的服务端则适用其运营者的规则。</p>`,
        ],
        [
          "drive",
          "云同步（GitHub 加密同步与 Google Drive）",
          "<p><strong>GitHub 加密同步</strong>完全可选，仅申请 <code>gist</code> 最小权限（OAuth Device Flow 或个人访问令牌）。包含模型 API Key 在内的配置会在本地经 AES-256-GCM 加密后上传至你的私有 Gist。若保持勾选「记住口令」，口令会保存在本地 <code>chrome.storage.local</code> 中；你也可以随时取消勾选改为每次手动输入。</p><p><strong>Google Drive 备份</strong>同样完全可选。申请的授权范围取决于你的选择：受限模式使用 <code>drive.file</code>（仅访问应用创建的文件），全盘管理模式申请更广泛的 <code>drive</code> 权限。你可以随时在 Google 账户中撤销授权并在设置里断开（断开不会删除 Drive 中已有的文件）。</p><p>上述云同步数据仅用于你主动开启的同步或备份功能，绝不用于广告、出售、信用评估或无关的模型训练。</p>",
        ],
        [
          "control",
          "导出、备份与自主控制",
          "<p>本地数据会保留在你的浏览器中，直到你主动清空或卸载扩展。加密备份使用你设置的口令进行加密；普通导出文件与远程归档不默认端到端加密，请将导出的文件作为私密文件妥善保管。</p><p>你可以随时更换模型服务商、撤销可选权限、清理本地数据、导出内容或直接卸载扩展。存放在第三方模型商或远程服务器上的数据，请通过对应服务管理或删除。</p>",
        ],
        [
          "contact",
          "更新与联系",
          `<p>${PRODUCT_NAME} 不面向 13 岁以下儿童（或当地法定数字同意最低年龄以下人群）。随着开源项目演进，本页说明可能相应调整并在顶部注明更新日期。</p><p>如有疑问或建议，欢迎在 <a href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer">GitHub</a> 提交 Issue，或发邮件至 <a href="mailto:${SITE_CONTACT}">${SITE_CONTACT}</a>。另请参阅 <a href="/tos/">服务条款（英文）</a>。</p>`,
        ],
      ];
  const toc = sections.map((s) => `<li><a href="#${s[0]}">${s[1]}</a></li>`).join("");
  return `${header(locale, "privacy")}<main id="main" class="container"><div class="page-head"><span class="eyebrow">${en ? "LOCAL-FIRST · TRANSPARENT DATA FLOW" : "本地优先 · 透明的数据流向"}</span><h1>${en ? "Privacy policy." : "隐私政策。"}</h1><p class="page-meta">${en ? "Updated December 2026 · Open-source Chrome extension" : "更新于 2026 年 12 月 · 开源 Chrome 扩展"}</p><p>${en ? "A plain-language overview of what stays on your device, what goes to the providers you configure, and how you stay in control." : "用直白的语言说明：哪些数据留在你的设备里，哪些发往你自己配置的服务，以及你如何随时掌控它们。"}</p></div><details class="mobile-toc"><summary>${en ? "On this page" : "本页目录"}</summary><ol>${toc}</ol></details><div class="legal-layout"><aside class="page-toc" aria-label="${en ? "Contents" : "目录"}"><span>${en ? "CONTENTS" : "本页目录"}</span><ol>${toc}</ol></aside><article class="legal-content"><div class="legal-summary">${en ? "<strong>In short:</strong> Your chats and settings stay local in Chrome. Nothing is sent to an AI provider unless you configure one and run a task. No accounts, no tracking cookies, no ads." : "<strong>一句话总结：</strong>你的会话和设置都保存在本地 Chrome 中；除非你自行配置并触发任务，否则不会向任何 AI 服务发送数据。无账号、无追踪 Cookie、无广告。"}</div>${sections.map((s, i) => `<section><h2 id="${s[0]}">${i + 1}. ${s[1]}</h2>${s[2]}</section>`).join("")}</article></div></main>${footer(locale)}`;
}
