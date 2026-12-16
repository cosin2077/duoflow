# Changelog

All notable changes to DuoFlow are documented here. Release assets and checksums are published on [GitHub Releases](https://github.com/cosin2077/duoflow/releases).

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
