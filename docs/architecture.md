# Web Assist Architecture

Date: 2026-08-25

## Product Definition

Web Assist is an experimental, browser-level AI agent for informed users. It is
installed as a Chrome Manifest V3 extension, injects a lightweight executor on
all supported pages by default, and can read, reason about, and operate across
tabs, frames, navigation, and browser restarts.

The agent belongs to the browser extension, not to a page. Page executors and
user interfaces may be destroyed and recreated without destroying the logical
agent run.

## Goals

1. Provide a browser-level Agent Supervisor that survives page refreshes,
   cross-origin navigation, new tabs, content-script replacement, and service
   worker termination.
2. Combine fast DOM execution with an on-demand Chrome DevTools Protocol (CDP)
   controller for frames, native input, screenshots, network events, and hard
   pages.
3. Keep the page-visible UI, page executor, trusted extension contexts, model
   credentials, and optional native process behind explicit interfaces.
4. Support multi-session chat, multiple concurrent agents, steering, forks,
   context projection, checkpoint recovery, artifacts, annotations,
   translation, memories, and research helpers.
5. Make page modification, arbitrary user scripts, local file access, and
   external writes visible and controllable through code-enforced grants.
6. Keep the extension useful without a native component, while allowing an
   optional HTTP Server to add CORS-free fetch, filesystem access,
   Edge TTS, and configuration sync; Native Companion remains an independent
   optional capability.
7. Use a clean TypeScript codebase with focused modules, typed contracts,
   deterministic tests, and no secret-bearing fixtures.

## Non-Goals

- Chrome Web Store acceptance is not a first-release constraint.
- Firefox, Safari, and mobile browser support are not first-release targets.
- Chrome-internal pages and the Chrome Web Store are not controllable because
  Chrome does not permit ordinary extension injection there.
- The first release does not continue work after Chrome has fully exited.

## Technology

- Package manager: pnpm workspace.
- Extension framework: WXT, Manifest V3, minimum Chrome 138.
- Language: TypeScript with `strict`, `noUncheckedIndexedAccess`, and
  `exactOptionalPropertyTypes`.
- UI: React 19, Zustand, React Hook Form, Zod, CSS Modules/design tokens,
  Radix primitives where native controls are insufficient, and Lucide icons.
- Rich text: react-markdown, remark-gfm, and rehype-sanitize.
- Persistence: Dexie over extension-origin IndexedDB.
- Formatting and linting: Biome.
- Tests: Vitest, Testing Library, and Playwright against a built unpacked
  extension.
- Server: optional HTTP API described in the HTTP Server section below.
- Companion: Node.js and TypeScript over Chrome Native Messaging.

Dependency versions are pinned by the workspace lockfile.

## Workspace Layout

```text
apps/
  extension/              WXT extension and Chrome-facing implementations
  server/                 optional authenticated HTTP service
  companion/              optional Native Messaging host
packages/
  agent-core/             provider-neutral run loop and context projection
  contracts/              Zod schemas and shared TypeScript contracts
docs/
  architecture.md
  security.md
```

The extension groups code by behavior under `features/` and keeps Chrome API
adapters under `platform/`. Entry points contain composition code only.

## Runtime Architecture

```text
Injected panel  Side Panel  Options
       \           |          /
        +------ typed RPC ----+
                    |
          Browser Agent Supervisor
          - run state machines
          - provider dispatch
          - grants and audit
          - tab/document registry
          - tool routing
                    |
       +------------+-------------+
       |            |             |              |
 Content executor  CDP adapter  HTTP Server   Native Companion
```

### Browser Agent Supervisor

The Manifest V3 service worker is an event-driven supervisor, not a presumed
resident process. It reconstructs in-memory indexes from persisted state and
owns all authoritative writes.

Responsibilities:

- create, pause, resume, stop, and recover agent runs;
- map runs to tabs, frames, and documents;
- stream model and tool events to any connected UI;
- enforce capability grants before dispatch;
  - route tool calls to content, CDP, user-script, background, Server, or companion
  executors;
- commit run checkpoints and tool outcomes transactionally;
- reconcile uncertain work after termination.

### Persistent Runtime Tasks

声明式 Runtime Task 与 Runtime Plugin 存在 IndexedDB，最近一次唤醒交给 `chrome.alarms`；
Service Worker 不使用常驻定时器维持调度。任务执行前以事务 claim，过期 claim 可恢复，旧 claim
不能提交。执行期间定时续租；续租失败会中止 Agent，等待在途续租结束后拒绝旧执行者提交。
Agent 动作只使用 queue、run-if-idle 或经显式授权的 steer，并由会话当前状态决定继续、排队或
延期。新启动的 Agent 必须等真实 Run 终态；写入活动会话队列的任务记录为 `queued`。interval
失败直接推进下一周期，不重跑当前 occurrence；结果不确定的单次任务也不自动重放。同时到期的
任务按 conversation 分组：同一会话保持顺序，不同会话并发执行。取消运行中任务会先触发其
`AbortSignal`，再删除持久任务记录。

Runtime Plugin 订阅按会话隔离。页面所有的插件还固定到注册 Origin，只接收同 host 事件；
`document.ready` 同时携带当前 host 与会话。事件 payload 与调用 scope 的会话冲突时不调度，防止
页面或定时事件把指令送入其他会话。页面 Runtime Plugin 默认关闭，即使已启用 Enhanced Page
Control 与 `run_js` 仍需用户打开独立授权；注册和注销同时校验当前 tab、document、Origin 与会话。

`open_tab` 是独立的后台标签页任务：先创建并持久化子 Run 与任务信封，再启动子 Agent。信封记录
源 Run、子 Run、标签页、URL、关闭策略和稳定结果消息 ID。Worker 重启后按信封重建监听；终态
投递可重试，结果消息按 ID 幂等写入源会话，成功后才完成信封。成功任务可关闭标签页，失败或
用户手动关闭时保留可诊断终态并回填源会话。
回填内容以 `user/background-tab-outcome` 进入模型上下文，并在 UI 标为不可编辑的“后台任务”；
它代表不可信页面结果，而不是 Assistant 已确认的事实。

### Page Executors

Two content entry points are statically registered on `<all_urls>` at
`document_start`:

- a top-frame shell that mounts the page UI, selection tools, annotations, and
  the primary executor;
- a minimal all-frame executor that registers frame identity and exposes DOM
  and accessibility operations without mounting UI.

Executors identify themselves by `tabId`, `frameId`, `documentId`, and URL. A
snapshot produces a revision. Element operations must present the current
revision; stale operations fail instead of acting on a replacement document.

### Navigation Recovery

The run is independent of the current document:

1. Persist the tool intent and the run checkpoint.
2. Navigate through `chrome.tabs` or the page executor.
3. Mark the run `waiting_document`.
4. Receive the new executor registration.
5. Bind the run to the new `documentId` and obtain a fresh snapshot.
6. Commit the navigation tool result and continue the next model turn.

After Chrome restarts, old numeric tab identifiers are not trusted. Runs return
as paused and are rebound only when a restored tab is uniquely identifiable or
the user chooses a target.

### Service Worker Recovery

The service worker may be terminated after inactivity, during a long request,
or during an extension update. Each step is persisted with this lifecycle:

```text
planned -> approved -> dispatched -> acknowledged -> committed
                                   -> failed
                                   -> uncertain
```

- committed work is never replayed;
- safe read operations may be retried;
- dispatched page writes are reconciled against observable page state;
- external writes that cannot be reconciled become uncertain and require user
  direction;
- incomplete model streams are discarded and retried from the last committed
  transcript boundary.

## Page Control

### Content Controller

The default controller provides low-latency DOM snapshots, text extraction,
click, input, keyboard events, selection, scrolling, upload, annotation, and
reversible page modification. It excludes Web Assist UI and redacts password
values and credential-like fields.

### CDP Controller

The manifest declares the non-optional `debugger` permission. The controller
attaches only when a tool needs a CDP domain and detaches after the run or an
idle timeout.

CDP is used for:

- cross-origin and out-of-process frames;
- native input dispatch;
- DOMSnapshot and Accessibility data;
- viewport and full-page capture;
- Network, Console, Page, Performance, and Target events;
- hard interactions that cannot be represented safely through DOM events.

Opening DevTools may detach the debugger session. The controller reports the
detach reason and falls back to the content controller when possible.

### Enhanced Page Control

The user-facing term is "Enhanced Page Control", not "CSP bypass". The setting
explains that extension execution worlds, user scripts, and CDP can operate
outside restrictions that ordinary page JavaScript encounters.

The feature requires an explicit acknowledgement checkbox. Enabling it allows:

- `USER_SCRIPT` world scripts supplied by the user;
- a dynamically registered MAIN world page API and deep network observer;
- CDP attachment and advanced page inspection;
- network and console observation with default secret redaction.

The page shell and isolated executors remain statically enabled because they are
core to the product. The MAIN world script is an unlisted build artifact: the
service worker registers it with `chrome.scripting` only while enhanced control
and `run_js` are both enabled, injects it into already-open tabs, and unregisters
and disposes its wrappers when disabled. Arbitrary strings are never evaluated
by extension pages or the service worker. Dynamic user code runs only through
`chrome.userScripts` or through an explicitly approved page-provided tool.

## Tool Model

Each tool declares its operational contract:

```ts
interface ToolCapability {
  scope: "page" | "browser" | "network" | "local";
  effect: "read" | "reversible-write" | "external-write";
  risk: "low" | "medium" | "high" | "critical";
  executor: "content" | "cdp" | "background" | "user-script" | "page" | "companion" | "server";
  replay: "safe" | "reconcile" | "never";
  permissions: string[];
}
```

Tool calls carry `runId`, `toolCallId`, target identity, snapshot revision, an
idempotency key, and an optional approval grant. Results separate the model
observation from artifact references and audit metadata.

### Initial Capability Domains

- Agent: sessions, forks, steering, stop, retry, compaction, usage, sub-agents.
- Browser: tabs, windows, frames, tab groups, downloads, notifications,
  history, and bookmarks.
- Page: snapshots, text, click, input, keys, select, hover, check, drag, upload,
  scroll, navigation, screenshot, wait, and network/console observation.
- Research: search, extraction, annotations, translation, inline questions,
  site/global memory, and read-only sub-agent research.
- Artifacts: generated text files, screenshots, safe preview, export, and
  download.
- Modification: structured UI presentation, element/style edits, CSS injection,
  and tracked reversible changes.
- Extensibility: declarative tools, user scripts, and companion-provided tools.

There is no direct tool for dumping cookies or password values.

### Runtime Tool Resolution

The built-in registry contains the reference page/research tools plus browser
native tools for waiting on DOM state, storage, search batching, conversation
history, downloads, logs, and context compaction. Five DOM modification tools
are included only while DOM editing is enabled; `run_js` is included only
while both Enhanced Page Control and the `run_js` setting are enabled. The
registry keeps every executor installed so a settings change does not require a
service-worker rebuild, but disabled conditional definitions are not sent to a
provider.

Each model turn resolves additional tools in this order:

1. built-in extension tools;
2. global/site configured tools and persisted Skills;
3. fixed and dynamically declared HTTP Server tools;
4. fixed and dynamically declared Native Companion tools;
5. tools registered by the bound document through
   `window.webAssistAgent.registerTools(...)`.

The first definition for a name wins. A lower layer cannot shadow a higher
layer. Page-provided tools are tied to the current `documentId`, are rediscovered
after navigation, and must be registered again by the new document. They carry
critical, non-replayable page capability metadata because definitions and
implementations originate in an untrusted MAIN-world application.

### Artifact Preview

HTML artifacts open in safe mode by default. Safe mode uses a per-preview nonce
and blocks artifact scripts. A separate explicit run mode permits inline scripts
inside a unique-origin `sandbox="allow-scripts"` iframe while CSP blocks network
connections, forms, nested frames, objects, and workers. Neither mode grants
same-origin access to the extension or parent page.

## Authorization

The model cannot assert its own approval. A grant is generated by trusted UI
and binds a run, capability set or exact tool call, target site, expiration,
and replay policy.

Run modes:

- Observe: read-only.
- Autonomous: reads, navigation, normal input, and reversible changes run
  automatically; external submissions, deletion, purchase, account changes,
  and equivalent actions require confirmation.
- Full Control: a user grants high-risk capabilities for one run. MAIN world
  scripts, local writes, and critical operations remain visibly audited.

Child agents begin read-only. A parent must delegate specific write
capabilities and targets. Default child concurrency is three.

## Data Architecture

### Storage Ownership

- `chrome.storage.local`: compact settings, site policies, provider profiles,
  and feature acknowledgements. Access is restricted to trusted contexts.
- `chrome.storage.session`: decrypted session-only credentials, active
  connections, and short-lived grants.
- IndexedDB/Dexie: sessions, conversations, messages, runs, events, tool calls,
  queues, Runtime Tasks/Plugins, background-tab envelopes, annotations, memories,
  Skills, run variables, cross-page messages, memos, and artifact blobs.
- Companion storage: user-selected filesystem roots and a separate backup root.

后台标签页任务信封只用于当前 Chrome 配置中的活动标签页恢复，不进入可移植备份；恢复备份时会清理
旧信封，避免把失效的 tabId 或旧页面任务带入另一份浏览器状态。

Content scripts never own persistent data and do not receive raw provider
credentials.

### Core Records

The data model includes `AgentSession`, `Conversation`, `Message`, `AgentRun`,
`RunEvent`, `RunStep`, `ToolCall`, `ApprovalGrant`, `PageTarget`,
`DocumentBinding`, `Artifact`, `Annotation`, `MemoryEntry`, and
`ProviderProfile`.

Identifiers use `crypto.randomUUID()`. Aggregates include a revision and
timestamps. Extension schema versions support future extension releases only.

### Transactions and Leases

Each run transition appends a `RunEvent` and updates the run snapshot and
related tool/message records in one IndexedDB transaction. The Supervisor is
the single authoritative writer in the extension Service Worker. Per-conversation
leases serialize continuation, rename, deletion, compaction and external result
append operations; per-Run recovery leases prevent two recovery paths from
replaying the same checkpoint. Durable queue and scheduler claims bind work to
an owner before execution and reject stale completion.

### Artifacts

Messages reference artifacts by ID. Blob data is stored separately and
deduplicated by SHA-256. Screenshots have independent thumbnails. The extension
requests `unlimitedStorage`, calls `navigator.storage.persist()`, exposes space
usage, and never silently removes conversations or artifacts.

### Credentials

Persistent credentials and Google Drive OAuth tokens are stored only in trusted
`chrome.storage.local`. The passphrase used for Drive automatic backup is kept
in `chrome.storage.session`. Credentials are excluded from model messages,
content-script messages, logs, exports, and artifacts.

## Model Providers

`packages/agent-core` defines a provider-neutral streaming interface. Initial
adapters cover OpenAI-compatible, Anthropic, and Gemini APIs, including text,
vision, reasoning, tool calls, usage, aborts, and normalized errors.

The tool loop, checkpoint logic, context projection, and retry policy remain
owned by Web Assist rather than a provider SDK. SSE parsing uses a focused
parser rather than ad hoc line splitting.

Search is a separate provider interface. Initial adapters cover AnySearch and a
generic HTTP/MCP connector. The extension includes no service keys.

## User Experience

### Surfaces

- Page FAB and floating panel: primary current-page conversation and controls.
- Selection toolbar and Inline Agent: translate, annotate, highlight, and ask
  against selected content.
- Side Panel: browser-level runs, tabs, conversations, artifacts, and recovery.
- Options Page: providers, site policies, enhanced control, tools, data,
  Companion, and diagnostics.
- Toolbar action: toggle or focus the page panel.
- Context menus and commands: selection actions and primary panel access.

There is no popup application.

### UI Behavior

React components are shared across page and side-panel shells, while their
layout remains context-specific. The page UI is mounted in a Shadow Root. UI
state is not stored in the page global namespace.

The interface defaults to Chinese, follows system theme and reduced-motion
settings, supports keyboard and IME input, and keeps touch targets and text
within responsive bounds. Strings are centralized for future localization.

### Status

Each tab displays agent state in its page panel. The extension action badge and
Side Panel show browser-level run counts and outcomes. Page title/favicon
changes are not the primary extension channel and are avoided unless a later
user setting explicitly enables them.

## Research and Knowledge Features

- Annotations use resilient text quotes plus structural context and are scoped
  by normalized page identity.
- Inline conversations reference annotations or selections without duplicating
  the full page.
- Translation can use a dedicated model profile and optional search grounding.
- Conversation projection can compact model context while preserving the full
  canonical transcript.
- Site and global memories are typed records with provenance and explicit
  management UI.
- Sub-agents publish findings to the parent run and cannot silently inherit
  write grants.

## HTTP Server

`apps/server` is a strict TypeScript, Zod-validated Node.js service built with
the pnpm workspace and Biome. It defaults to `127.0.0.1:8787` and refuses to
start without at least one Bearer/Basic identity. `WA_AUTH_USERS` or
`ROOT/wa_auth_users.env` can declare multiple users; configuration, state, and
conversation data is isolated below a readable plus SHA-256-derived user and
Origin directory. JSON configuration writes are atomic and mode `0600`.

The extension joins the configured base URL under `/api`, probes `/health`,
fetches `/tools`, and exposes only server-declared tools while the connection
is healthy. The Server implements bounded public fetch and batch fetch,
root-confined confirmed filesystem writes, Edge TTS, configuration sync, and
explicit state/conversation endpoints. Public fetch rejects credentials and
loopback, private, reserved and mapped addresses. It validates every DNS result
and pins the socket to a selected validated address while preserving the
original HTTP Host and TLS SNI, so the request does not re-resolve an
attacker-controlled hostname. Up to five redirects are accepted only after each
target repeats the full URL, DNS and IP validation. Responses are byte-bounded
and explicitly marked when truncated. Filesystem reads validate real paths;
writes reject symlink targets and ancestor escapes. The authentication file is
an explicit sensitive-file boundary.
The Server URL and credentials are stripped from `/config/dump`; TTS MP3 bytes
are forwarded only to the bound extension page for playback.

## Native Companion

The optional Node.js host uses Chrome Native Messaging over length-prefixed
JSON. All messages are validated by shared Zod contracts. Standard output is
reserved for protocol frames; diagnostics use standard error.

Capabilities include filesystem access within user-selected roots, a bounded
public HTTP fetch/batch-fetch service, macOS system TTS, and backup files within
a separate configured root. The extension remains
functional when the host is absent and automatic TTS falls back to browser
speech synthesis.

The host may additionally expose declarative tools through `tools.list` and
execute them through `tools.call`. The extension accepts only schema-valid
Companion capabilities, rejects name collisions, limits observations, and
continues with fixed Companion tools if dynamic discovery fails.

Messages from the host to Chrome are limited to one megabyte, so large data is
chunked or represented by an artifact reference. The first installer targets
macOS user-level registration; protocol and paths remain portable.

HTTP retrieval rejects credentials, private or loopback targets, redirects, and
responses over the configured byte limit. Batch retrieval returns one result per
URL so a single failing target does not hide successful results. The first
release pauses runs after Chrome exits. A separately resident Companion is a
later capability, not an implicit daemon.

## Backup and Portability

The extension provides versioned encrypted export/import and Companion
filesystem backup. It also supports Google Drive backup through OAuth 2.0
Authorization Code with PKCE and the `drive.file` scope. Backups use
PBKDF2-SHA-256 and AES-256-GCM, exclude provider credentials and custom
authentication headers, and are encrypted before leaving the extension. The
automatic-backup passphrase remains session-only.

## Error Handling and Observability

All public operations return typed success or error envelopes. Domain errors
include provider, permission, stale target, detached debugger, unavailable
companion, uncertain side effect, quota, invalid configuration, and unsupported
page errors. UI responses never expose stack traces or credentials.

Run events form the durable audit trail. Diagnostic export redacts secrets and
large page content. Logs include correlation IDs for run, tool call, tab,
document, and companion request.

## Testing

- Unit tests: contracts, context projection, provider parsing, grants, state
  transitions, recovery, selectors, redaction, and artifact handling.
- Integration tests: IndexedDB transactions, Supervisor RPC, executor routing,
  provider fixtures, user scripts, CDP adapters, and native framing.
- Extension E2E: real built extension in Chromium, top/all-frame injection,
  cross-origin navigation, tab creation, worker termination, debugger detach,
  OOPIF, restart recovery, selection tools, UI states, and settings.
- Companion E2E: install manifest generation, handshake, filesystem root
  enforcement, chunking, TTS failure paths, and disconnect recovery.

Paid or external APIs use deterministic local fixtures by default. Optional
manual smoke tests read existing local environment configuration without
persisting or printing credentials.

Final verification includes typecheck, Biome, all tests, production build,
unpacked-extension smoke tests, screenshot review at desktop and narrow widths,
artifact/process cleanup, and a clean Git status.

## Completion Criteria

1. A run continues across refresh, navigation, and agent-created tabs while
   Chrome remains open.
2. Service worker termination cannot lose committed messages or repeat a
   non-replayable action silently.
3. Content and CDP controllers pass the same page-operation contracts, with CDP
   covering cross-origin frames and native input.
4. Page UI, Side Panel, Options, annotations, translation, artifacts, memories,
   multi-agent controls, and provider setup work in a real extension build.
5. Enhanced control, MAIN world scripts, local writes, and external writes are
   governed by trusted grants and visible audit state.
6. The extension remains useful without the Companion and gains the documented
   capabilities when it connects.
7. No credential reaches page globals, model transcripts, logs, fixtures, build
   output, or Git history.
8. Automated and browser verification pass, temporary resources are removed,
   and the final repository structure matches this specification.
