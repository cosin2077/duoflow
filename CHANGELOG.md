# Changelog

All notable changes to DuoFlow are documented here. Release assets and checksums are published on [GitHub Releases](https://github.com/cosin2077/duoflow/releases).

## [0.101.21] — 2026-12

### Changed & Fixed
- **Tool reliability & badge attention flow**: Hardened extension tool execution reliability and refined attention badge notifications.
- **Server Console trajectory UX**: Improved Console trajectory diagnostics and interaction ergonomics.
- **Evaluation fixture alignment**: Updated verified accessible button count assertion (`502`) in evaluation test fixtures.

## [0.100.x – 0.101.20] — 2026-12

### Added
- **KV Prompt Cache stabilization & shared-prefix compaction** (`v0.101.6`): Three-layer prompt projection (stable prefix, append-only history, transient runtime tail) with hysteresis image pruning and shared-prefix compaction, lifting KV Cache hit rates to `92.35%` (WebArena) and `93.27%` (Online-Mind2Web) and cutting uncached input tokens by `27–30%`.
- **Public benchmark archive (`v0.101.11`)**: Archived `v0.101.11` WebArena-Verified Hard 30 (`90.0% pass@2 / 80.0% pass@1`, avg `179.5s`) and Online-Mind2Web 100 (`88.3% pass@2 / 76.6% pass@1`, `68.0%` raw) reports and baseline JSONs.
- **Fast Path tab APIs, MCP tools & `sessionKey` cross-tab reuse** (`v0.101.16`–`v0.101.18`): Added P0+P1 Fast Path tab APIs and MCP tools, cross-tab `sessionKey` conversation reuse, and `ephemeral` remote tasks across extension and server (`v0.30.19`–`v0.30.22`).
- **Multi-provider search routing & direct tabless chat** (`v0.101.5`, `v0.101.10`): Compact search provider routing with customizable primary/fallback order, direct agent chat without an active tab, and multi-turn A2A `contextId` support.
- **Local memory core (`@duoflow/memory-core`) & Server Console Evals**: Extracted local memory core package and added Server Console Evals visualization, baseline import, runner dispatch, and live SSE progress (`server v0.30.16`–`v0.30.21`).

### Changed & Fixed
- **Long conversation & storage performance** (`v0.101.16`, `v0.101.19`): Accelerated long-conversation rendering and assistant delta streaming; guarded v3 Dexie `dbcore` middlewares during v1→v3 IndexedDB upgrades.
- **Live visual stream & retry resilience** (`v0.101.12`–`v0.101.14`): Hardened streaming retry budgets, added pre-finish pending-loading guard, improved Normal-to-Live context handoff, preserved interrupted replies, and clarified unconfigured Live setup states.
- **Sync, Remote Control & UI polish** (`v0.101.6`–`v0.101.15`): Closed backup/sync field completeness gaps across cloud, GitHub, and local channels, hardened Remote Control WebSocket reconnect backoff, and polished dark theme, narrow side-panel layout, and execution mode guards.

## [0.99.x] — 2026-12

### Added
- **Open-source release readiness**: Added `THIRD_PARTY_NOTICES.md` (Apache-2.0 / Dexie `NOTICE` / PDF.js / MIT / ISC / OFL), `PRIVACY.md`, `apps/companion/README.md`, root `.env.example`, PR template, and Issue template config.
- **Chrome Web Store packaging**: Added `DUOFLOW_CWS_BUILD=1` build toggle and `scripts/package-extension-release.mjs --store` to produce CWS-ready ZIP archives with `manifest.key` stripped and refreshed `build-info.json`.
- **Unified Cloud Backup & Sync Modals** (`v0.99.18`–`v0.99.19`): Unified multi-device sync guards, cloud snapshot management modals, and global settings toast feedback.
- **Composer toolbar state tint** (`v0.99.16`): Added subtle active/override tinting on Side Panel composer dropdowns when menus are open or permissions/models are overridden.
- **GitHub Encrypted Config Sync** (`v0.99.11`–`v0.99.17`): Client-side AES-256-GCM encrypted config sync over GitHub OAuth Device Flow / PAT (`gist` scope) with single-Gist multi-snapshot management.
- **Vision Stream (`@opendive/stream`)** (`v0.99.5`–`v0.99.10`): Pluggable 4-port visual stream architecture backed by the standalone `@opendive/stream` npm package, with fail-closed sensitive pixel masking, offscreen diffing, hybrid observation routing, zero-LLM instant action lane, and Gemini Live WebSocket runner.

### Changed & Fixed
- **Permission minimization**: Removed unused `bookmarks` and `history` optional permissions from the extension manifest and Settings controller.
- **Security & runtime hardening**: Fixed Gemini Live abort/disconnect handling and setup timeout, eliminated `tabCapture` initial-mask race window, enforced `public: false` check + pagination + passphrase clearing in GitHub Sync, blocked protocol-relative links in `SafeMarkdown`, fixed `duoflow-mcp` entrypoint/JSON-RPC notification handling, and styled `AboutView` links for Dark mode contrast.
- **Website & Companion fixes**: Enabled `.svg` serving and removed inline `style` attributes for strict CSP compliance, fictionalized X demo accounts with original MIT SVG artwork, fixed `/en/install/` localization, and aligned Companion scripts & docs.
- **Permission trigger alignment** (`v0.99.12`): Kept the composer permission trigger icon and label aligned with the selected menu option (`Follow global` / `跟随全局`) while surfacing the inherited global mode in tooltips and menu copy.
- **Server & Companion hardening**: Fail-closed `WA_VPS_ENABLED` when Linux Bubblewrap (`bwrap`) is unavailable, stripped query strings from Fastify access logs, and added explicit macOS platform guard to `install-companion.mjs`.

## [0.98.x] — 2026-12

- Reading-order `page_snapshot` outline with incremental `*` diffing and `get_page_html` folding.
- Deterministic micro-skill compilation and self-healing runner; foreground human takeover guard and coach mode (`guide_overlay`).
- Network-First JSON inspection, snapshot API hints, observed GET replay, and `page_batch_actions` transaction primitive.
- GPU-composited viewport edge glow and lightweight re-enable toast on agent operation pointer.

## [0.95.x – 0.97.x] — 2026-11 – 2026-12

- Deep rebrand to **DuoFlow** (`@duoflow/*`), unified design token system, modular refactor of Settings, Side Panel, Chat, and Page Overlay.
- Remote Control WebSocket multiplexing (`/remote-control/ws`), SSE task streaming, Docker Browser Node (`deploy/browser-node`), and `duoflow-mcp` stdio MCP Server.
- Tier 1/2/3 evaluation harness and offline trajectory replay tooling.
