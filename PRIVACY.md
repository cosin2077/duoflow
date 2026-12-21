# Privacy Policy / 隐私政策

*Last updated: December 2026*

DuoFlow is an open-source, local-first Chrome MV3 extension. Your conversations, notes, clips, settings, and task state stay in your local browser profile. DuoFlow has **no account system, no built-in telemetry, no ads, and no tracking cookies**.

> **一句话总结**：DuoFlow 采用本地优先架构，没有账号体系、广告或遥测统计。所有会话、笔记和配置均留在本地浏览器，只有在你主动触发任务或启用云同步时，相关数据才会发送到你自己配置的模型服务商、GitHub Gist、Google Drive 或自托管 Server。

---

## 1. Local Storage on Your Device

- Conversations, bookmarks/notes, attachments, agent traces, and preferences are stored locally in Chrome (`IndexedDB` via Dexie and `chrome.storage.local`).
- Model provider API keys, search API keys, custom headers, and optional server credentials are stored in trusted extension storage (`chrome.storage.local`) and are **never** exposed to page scripts.
- Note that `chrome.storage.local` relies on Chrome's extension storage isolation and does not apply OS-keychain static encryption. Use scoped, revocable API keys and avoid sharing raw Chrome profile directories.

## 2. Browser Permissions & Page Access

DuoFlow declares only the Chrome permissions required by its features (see [`apps/extension/wxt.config.ts`](apps/extension/wxt.config.ts)):

- **Page interaction & context**: `<all_urls>`, `tabs`, `tabGroups`, `webNavigation`, `scripting`, `debugger` (CDP), `cookies`, `downloads`, `clipboardWrite`, `userScripts`, `webRequest` (passive XHR observation with credential redaction stored only in ephemeral `chrome.storage.session`, strictly skipping paused state and excluded sensitive sites).
- **Visual & recording capabilities**: `storage`, `unlimitedStorage`, `offscreen`, `tabCapture` (dual-track video capture for *Teach Me Once* recordings and optional Vision Stream frames), `notifications`, `alarms`, `contextMenus`, `sidePanel`, `identity`.
- **Optional permissions** (requested only when enabled): `nativeMessaging` (Native Companion).

Injecting lightweight page components does **not** automatically send page content to any AI model. Page data or screenshots are processed only when you explicitly invoke an action or enable a background capability (such as a monitor, lifecycle hook, or execution tracing).

- **Excluded sites & zero-hook browsing**: Built-in excluded site patterns (major banking and payment domains, customizable in Settings) prevent page content scripts, floating UI, and background `webRequest` observation on matching domains. MAIN-world `fetch`/`XHR` body hooking (`pageNetworkHookEnabled`) is **disabled by default** so normal browsing leaves host-page network APIs untouched unless you explicitly opt in.

## 3. Model Providers & Optional Vision Stream

DuoFlow does not bundle an AI model. When you run a task, the prompt, selected page context, tool observations, files, or screenshots are sent **directly** to the model provider or search API you configured.

- **Vision Stream (`@opendive/stream`)**: Disabled by default (`mode: "off"`). When enabled (`hybrid` or `live`), DuoFlow captures viewport frames in an offscreen document, masks sensitive fields (such as password and payment inputs) before diffing/encoding, and sends only changed frames or live media streams to the model provider you configured.

## 4. Optional Cloud Sync & Backups

All cloud sync integrations are strictly opt-in:

- **GitHub Encrypted Config Sync**: Authenticates via GitHub OAuth Device Flow (or a personal access token) scoped strictly to `gist`. Settings (including configured provider API keys) are encrypted client-side with **AES-256-GCM** (PBKDF2-SHA-256) using your passphrase before uploading to a **private** GitHub Gist. When the *"Remember passphrase"* option is enabled (on by default for convenience), the passphrase is stored alongside the GitHub token in `chrome.storage.local`; uncheck it if you prefer entering your passphrase each time.
- **Google Drive Backup**: Uses `drive.file` (limited) or `drive` (full Drive management) depending on your choice. Google user data is used strictly for the backup/file feature you enable and never for advertising or unrelated model training.
- **Self-Hosted Server & Native Companion**: Connects exclusively to the server URL or local companion directories you configure. Optional Server trajectory sync (`trajectoryServerUploadEnabled`) and local execution recording (`trajectoryEnabled`) are both **disabled by default**; when explicitly enabled, DuoFlow redacts configured secrets, sensitive headers/fields, Bearer/JWT tokens, and oversized inline data URIs before syncing JSON trajectories solely to your own Server.

## 5. User Control & Contact

You can revoke optional permissions, disconnect cloud sync, clear local storage, export data, or uninstall the extension at any time.

- **Contact**: [cosinco2077@gmail.com](mailto:cosinco2077@gmail.com)
- **Security issues**: See [`SECURITY.md`](SECURITY.md)
- **Source code**: [https://github.com/cosin2077/duoflow](https://github.com/cosin2077/duoflow)
