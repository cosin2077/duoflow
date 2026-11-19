import { PRODUCT_NAME } from "@web-assist/brand";
import type { Locale } from "./html.ts";
import { footer, header } from "./html.ts";

export function privacy(locale: Locale): string {
  const en = locale === "en";
  const sections = en
    ? [
        [
          "scope",
          "What this policy covers",
          `<p>This policy covers the ${PRODUCT_NAME} Chrome extension, optional ${PRODUCT_NAME} server and Native Companion software, and this website. Third-party model, search, hosting and OAuth services have their own policies. If you use a server operated by someone else, that operator controls data stored there.</p>`,
        ],
        [
          "website",
          "When you visit this website",
          "<p>This website does not include advertising, analytics scripts or tracking cookies. Fonts and interface assets are served from the same origin. A browser-session preference remembers when you dismiss the announcement. The hosting server and reverse proxy may process normal request data, such as IP addresses, requested paths, timestamps and errors, to serve and secure the site. The interactive demo does not call an AI provider, install an extension, or execute a task.</p>",
        ],
        [
          "pages",
          "Pages and browser permissions",
          "<p>The extension declares access to supported websites and injects page components on those pages. It can inspect page content, selections, tab information and screenshots for features you invoke or enable. Page components also support local console capture, annotations and interactions; injection is not the same as sending the page to a model.</p><p>Browser permissions include tabs, navigation, storage, scripting, downloads, debugger access and other feature-specific capabilities. Bookmarks, browsing history and Native Companion access are optional permissions. User-enabled monitoring, hooks or execution tracing may continue beyond one chat request. Chrome restrictions and your configuration determine what each capability can access.</p>",
        ],
        [
          "data",
          "Content, settings and credentials",
          "<p>Prompts, replies, notes, files, task state and preferences may be stored in your browser profile. Provider, search and server credentials are managed in trusted extension settings. Content scripts do not receive the raw provider credentials.</p><p>When a feature uses a configured external service, the relevant prompt, context, files, images or tool output may be sent to that service. Do not submit sensitive content unless you accept the recipient’s handling of it. We do not sell personal data or use your content for an advertising business.</p>",
        ],
        [
          "providers",
          "Models and connected services",
          "<p>You choose the model provider and endpoint. Model processing, retention, pricing and international transfers depend on that provider. Search, text-to-speech, remote tools and other integrations have separate data flows when used. We do not supply a bundled model or claim control over third-party processing.</p>",
        ],
        [
          "local",
          "Local storage and exports",
          "<p>Local conversations and files persist until removed through the product or browser controls. Exports can contain your content and should be handled as private files. Portable Backup v6 uses a user-supplied password for encryption; Archive v5 is a different archive protocol and is not the same encrypted format. Do not assume every backup or remote archive is end-to-end encrypted.</p>",
        ],
        [
          "server",
          "Servers and Native Companion",
          "<p>Connecting a server can send archive content, files or task data to that server. The operator controls its authentication, retention, backups and access. A self-hosted server stays under your control; a server run by another operator is subject to that operator’s practices.</p><p>Native Companion accesses explicitly allowed local directories and tools. Optional remote command execution requires server configuration and follows its own approval rules. Enable these integrations only for machines and data you are authorized to use.</p>",
        ],
        [
          "drive",
          "Google Drive and OAuth",
          "<p>When you enable a Drive integration, the chosen access mode determines the requested scope: limited file access uses drive.file; full Drive management requests broader drive access. Authorization information is handled by the configured direct OAuth or broker flow. You can revoke access through your Google account and disable the integration. Disconnecting a service does not automatically delete existing files stored there.</p><p>Google user data is used for the selected user-facing integration, not advertising, sale, creditworthiness or unrelated model training. Connected-service terms also apply.</p>",
        ],
        [
          "control",
          "Permissions and execution modes",
          "<p>Approval behavior depends on the selected permission mode and the specific action. The permission modes are read-only, confirm as needed, and automatic. Read-only blocks business writes; confirm as needed reviews actions by risk; automatic permits broader execution. Some explicit confirmations and tool-specific checks still apply. Review your configuration before running tasks; not every operation is guaranteed to display a confirmation.</p>",
        ],
        [
          "security",
          "Security and disclosure",
          "<p>Security controls include permission checks, scoped credentials and validation of external content. No software can guarantee absolute security. You are responsible for securing your browser, accounts and servers. Content may be disclosed to connected services to fulfill a feature, to a service operator for support you request, or where applicable law requires it. Send only the minimum necessary information when asking for support.</p>",
        ],
        [
          "choices",
          "Your choices and rights",
          "<p>You can disable features, change providers, revoke optional permissions, remove local data, export supported data, or uninstall the extension. Remote data must be managed through the relevant server or service. Depending on your location, you may have rights of access, correction, deletion or portability. Contact the operator holding the data; we cannot delete content on infrastructure we do not operate.</p>",
        ],
        [
          "changes",
          "Children and policy updates",
          `<p>${PRODUCT_NAME} is not intended for children under 13 or the applicable minimum age of digital consent. This policy may change as the software evolves. The date above identifies the current revision. This version describes the Chrome extension; older userscript versions may have different capabilities.</p>`,
        ],
        [
          "contact",
          "Contact",
          '<p>For privacy questions or requests, contact <a href="mailto:swiftmatrixo2@example.test">swiftmatrixo2@example.test</a>. See also our <a href="/tos/">Terms of Service</a>.</p>',
        ],
      ]
    : [
        [
          "scope",
          "本政策适用范围",
          `<p>本政策适用于 ${PRODUCT_NAME} Chrome 扩展、可选的 ${PRODUCT_NAME} 服务端与 Native Companion，以及本官网。第三方模型、搜索、托管和 OAuth 服务有各自的政策。如果你连接由其他人运营的服务端，该运营者控制保存在其服务器上的数据。</p>`,
        ],
        [
          "website",
          "访问官网时",
          "<p>本官网不包含广告、分析脚本或跟踪 Cookie。字体和界面资源由本站提供。浏览器会话偏好会记录你是否关闭顶部公告。托管服务器和反向代理可能处理 IP 地址、访问路径、时间戳和错误记录等常规请求信息，用于提供和保护网站。官网交互演示不会调用 AI 模型、安装扩展或执行任务。</p>",
        ],
        [
          "pages",
          "页面访问与浏览器权限",
          "<p>扩展声明了受支持网页的访问权限，并会在这些页面中注入组件。你调用或启用的能力可能读取页面内容、选区、标签页信息或截图。页面组件还支持本地控制台采集、标注和交互；页面注入本身不等于向模型发送页面内容。</p><p>浏览器权限包括标签页、导航、存储、脚本、下载、调试器及其他能力所需权限。书签、历史记录和 Native Companion 使用可选权限。用户开启的监控、Hook 或轨迹记录可能持续超过一次聊天请求。实际访问范围取决于浏览器限制与配置。</p>",
        ],
        [
          "data",
          "内容、设置与凭据",
          "<p>提示词、回复、笔记、文件、任务状态与偏好可能保存在浏览器配置中。模型、搜索和服务端凭据在可信扩展设置中管理，页面脚本不会获得模型原始凭据。</p><p>当某项能力使用已配置的外部服务时，相关提示词、上下文、文件、图像或工具结果可能发送到该服务。发送敏感内容前，请确认你接受接收方的数据处理方式。我们不出售个人数据，也不将你的内容用于广告业务。</p>",
        ],
        [
          "providers",
          "模型与连接服务",
          "<p>你选择模型服务商和接口地址。处理、保留期限、费用与跨境传输取决于该服务商。搜索、语音、远程工具及其他集成在使用时有各自的数据流。我们不提供内置模型，也不声称能控制第三方如何处理数据。</p>",
        ],
        [
          "local",
          "本地存储与导出",
          "<p>本地会话与文件会保留，直到你通过产品或浏览器控件移除。导出可能包含用户内容，应作为私有文件保管。Portable Backup v6 使用用户口令加密；Archive v5 是另一种归档协议，并非相同的加密格式。不要假定所有备份或远程归档都具有端到端加密。</p>",
        ],
        [
          "server",
          "服务端与本机 Companion",
          "<p>连接服务端后，归档内容、文件或任务数据可能发送到该服务器。运营者负责鉴权、保留期限、备份与访问控制。自托管服务器由你控制；其他运营者提供的服务器适用其数据处理方式。</p><p>Native Companion 访问明确允许的本地目录与工具。可选远程命令执行需要服务端配置，并遵循独立审批规则。仅在你有权使用的机器和数据范围内开启这些集成。</p>",
        ],
        [
          "drive",
          "Google Drive 与 OAuth",
          "<p>开启 Drive 集成时，选择的访问模式决定授权范围：受限文件访问使用 drive.file；全盘管理申请更广泛的 drive 权限。授权信息由所配置的直连 OAuth 或 broker 流程处理。你可以在 Google 账户中撤销授权并关闭集成。断开服务不会自动删除已经存储在那里的文件。</p><p>Google 用户数据用于所选的用户功能，不用于广告、出售、信用评估或无关的模型训练。连接服务的条款也适用。</p>",
        ],
        [
          "control",
          "权限与执行模式",
          "<p>审批取决于权限模式和具体操作。权限模式为只读、按需确认、自动执行。只读阻止业务写入；按需确认按风险审阅操作；自动执行允许更广泛的执行。部分显式确认和工具专项检查仍然适用。开始任务前请检查配置；并非每个操作都会弹出确认。</p>",
        ],
        [
          "security",
          "安全与披露",
          "<p>安全机制包括权限检查、限定范围的凭据和外部内容校验。任何软件都无法保证绝对安全；你需要保护浏览器、账户和服务器。数据可能为完成能力而提供给连接服务，为你主动请求的支持而提供给服务运营者，或在适用法律要求时披露。寻求支持时，请只提供必要信息。</p>",
        ],
        [
          "choices",
          "你的选择与权利",
          "<p>你可以关闭能力、更换服务商、撤销可选权限、移除本地数据、导出支持的数据，或卸载扩展。远程数据需通过相应服务器或服务管理。根据所在地区，你可能享有访问、更正、删除或数据可携带等权利。请联系持有数据的运营者；我们无法删除不由我们运营的基础设施上的内容。</p>",
        ],
        [
          "changes",
          "儿童与政策更新",
          `<p>${PRODUCT_NAME} 不面向 13 岁以下儿童，或低于当地数字同意最低年龄的人群。政策可能随软件更新而调整，页面顶部日期标识当前版本。本政策描述 Chrome 扩展，旧版用户脚本的能力可能不同。</p>`,
        ],
        [
          "contact",
          "联系我们",
          '<p>隐私问题或相关请求，请联系 <a href="mailto:swiftmatrixo2@example.test">swiftmatrixo2@example.test</a>。另请参阅 <a href="/tos/">服务条款（英文）</a>。</p>',
        ],
      ];
  const toc = sections.map((s) => `<li><a href="#${s[0]}">${s[1]}</a></li>`).join("");
  return `${header(locale, "privacy")}<main id="main" class="container"><div class="page-head"><span class="eyebrow">${en ? "CLEAR INFORMATION. INFORMED CHOICES." : "清楚的信息，更知情的选择"}</span><h1>${en ? "Privacy policy." : "隐私政策。"}</h1><p class="page-meta">${en ? "Updated 5 October 2026 · Chrome extension edition" : "更新于 2026 年 10 月 5 日 · Chrome 扩展版"}</p><p>${en ? "Understand what stays in your browser, what reaches a connected service, and which choices are yours." : "了解哪些内容留在浏览器里，哪些会发送到连接的服务，以及你可以做哪些选择。"}</p></div><details class="mobile-toc"><summary>${en ? "On this page" : "本页目录"}</summary><ol>${toc}</ol></details><div class="legal-layout"><aside class="page-toc" aria-label="${en ? "Contents" : "目录"}"><span>${en ? "CONTENTS" : "本页目录"}</span><ol>${toc}</ol></aside><article class="legal-content"><div class="legal-summary">${en ? "<strong>The essentials.</strong> The extension stores conversations and settings locally. Features can send relevant content to the providers and services you configure. Permissions, enabled capabilities and execution modes determine what it can access and do. This website’s demo is illustrative and sends no AI request." : "<strong>简要说明：</strong>扩展在本地保存会话与设置，相关能力可能向你配置的模型和服务发送必要内容。访问与操作范围取决于权限、已启用的能力和执行模式。官网演示仅作展示，不发送 AI 请求。"}</div>${sections.map((s, i) => `<section><h2 id="${s[0]}">${i + 1}. ${s[1]}</h2>${s[2]}</section>`).join("")}</article></div></main>${footer(locale)}`;
}
