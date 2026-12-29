<p align="center">
  <a href="https://duoflow.baserun.link/en/">
    <img src="docs/images/duoflow-hero.png" alt="DuoFlow — Your browser workflow, as a duo." width="860" />
  </a>
</p>

<h1 align="center">DuoFlow</h1>

<p align="center">
  <strong>Human + AI browser workflow duo — a native Chrome Manifest V3 AI Agent.</strong><br />
  Teach skills by showing once, restyle any page live, merge tabs into interactive boards, auto-paginate to CSV, run cited deep research, and collaborate over live voice/visual streams.
</p>

<p align="center">
  <a href="https://github.com/cosin2077/duoflow/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/cosin2077/duoflow/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://duoflow.baserun.link/en/"><img src="https://img.shields.io/badge/Website-duoflow.baserun.link-316bfa?style=flat-square" alt="Website" /></a>
  <a href="https://github.com/cosin2077/duoflow/releases"><img src="https://img.shields.io/badge/Releases-GitHub-1c1d1f?style=flat-square" alt="GitHub Releases" /></a>
  <img src="https://img.shields.io/badge/Chrome-138%2B-4285F4?style=flat-square&logo=googlechrome&logoColor=white" alt="Chrome 138+" />
  <a href="https://doi.org/10.5281/zenodo.25746171"><img src="https://img.shields.io/badge/DOI-10.5281%2Fzenodo.25746171-0f62fe?style=flat-square" alt="Zenodo Paper 1 DOI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-16a34a?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong> · <a href="https://duoflow.baserun.link/en/">Live Demo</a> · <a href="https://duoflow.baserun.link/en/install/">Download &amp; Setup</a> · <a href="docs/getting-started.md">Full-Power Guide</a> · <a href="docs/usecases.md">Use Cases</a> · <a href="https://github.com/cosin2077/blog/blob/main/posts/01-browser-computer-use-paradigm-shift/README.md">Engineering Essay (ZH)</a>
</p>

> [!TIP]
> **Preprints & Deep-Dive Reading**:
> - **Empirical Systems Paper (Zenodo)**: [*Hybrid Visual-DOM Browser Agents in Native Chrome MV3 Extensions*](https://doi.org/10.5281/zenodo.25746171) (`10.5281/zenodo.25746171`)
> - **Position Report (Zenodo)**: [*Three Paradigm Shifts in Browser and Computer Use*](https://doi.org/10.5281/zenodo.25746216) (`10.5281/zenodo.25746216`)
> - **Engineering Retrospective Essay (ZH)**: [GitHub Blog](https://github.com/cosin2077/blog/blob/main/posts/01-browser-computer-use-paradigm-shift/README.md) · [WeChat Edition](https://mp.weixin.qq.com/s/vv3ZGCOfx0oB8PQTc47NMg)

---

## Omni Live Vision Stream Demo (Gemini Live)

Click **`Live`** in the DuoFlow side panel to enter continuous 1 FPS screen streaming powered by Omni live models (`gemini-live-1` / `@opendive/stream`)—complete with **fail-closed sensitive pixel masking** over passwords/API keys (`Masked` badge), real-time visual triage, direct page actions, and instant post-action verification on the live video feed.

<p align="center">
  <img src="docs/images/omni-live-demo.gif" alt="DuoFlow Omni Live Vision Stream Demo — clicking Live, streaming masked 1 FPS frames, executing real page actions, and verifying latency drop from 842 ms to 41 ms" width="860" />
</p>

---

## Why DuoFlow?

Most browser AI extensions stop at page summarization or sidebar chat. **DuoFlow** turns your Chrome side panel into a **Human + AI workflow duo**—you demonstrate, guide, and approve key actions while the agent reads, reshapes, collects, and verifies right beside your page.

| Capability | Ordinary AI Sidebars | DuoFlow |
| --- | --- | --- |
| **Repetitive browser flows** | Re-prompt every time or write brittle RPA | **Teach me once**: demonstrate a flow once and save a parameterized reusable skill |
| **Live page customization** | Read-only chat | **Restyle this page**: hide clutter, refine layout, or inject helper buttons live |
| **Comparing open tabs** | Long wall of plain text | **Cross-tab board**: renders a filterable, sortable interactive HTML board in the side panel |
| **Lists with no export button** | Manual copy-paste | **Auto-paginate to CSV**: paginates, deduplicates, and downloads Excel-ready UTF-8 CSV |
| **Serious research** | Hallucinated stats & broken citations | **`/research` evidence report**: multi-provider search routing with fallback, separating claims from verified sources with traceable links |
| **Live screen & voice collaboration** | Turn-based static screenshots only | **Live Mode (Gemini Live)**: hand off seamlessly from text chat to duplex voice + live screen stream with fail-closed sensitive pixel masking |
| **Cross-session memory** | Starts from zero every session | **Local semantic memory (`memory-core`)**: local BM25 + RRF indexing, conflict resolution, and procedural recall stored in your browser |
| **Privacy & model freedom** | Subscription lock-in | **BYOK + Local-first**: OpenAI-compatible, Anthropic, or Gemini; zero telemetry; no server required |

---

## What It Can Do: Common Use Cases

These 5 starting use cases are built into the welcome page (with 4 high-frequency Quick Start templates pinned by default in the side panel, all customizable in Settings) so you can try them right away—and once installed, you can combine capabilities freely in natural language:

1. **Teach Me Once (Show → Reusable Skill)**  
   Click `⊙ Teach me once` in the composer, perform a repetitive workflow once (timesheets, expenses, dashboard filters—with hover menus, file inputs, and sensitive-field redaction), and reuse it with new parameters anytime—always asking your approval before final submission.
2. **Restyle Any Page in One Sentence (Live CSS / JS Overlay)**  
   Hide distracting sidebars and sticky banners, widen reading layouts, or add a “Copy as Markdown table” button onto legacy web portals—no userscript coding required.
3. **Turn Open Tabs into an Interactive Comparison Board**  
   Link candidate tabs via `@Link pages` and generate a filterable, sortable HTML comparison app directly inside the side panel.
4. **Auto-Paginate & Export CSV**  
   Collect multi-page tables, catalogs, or job boards that deliberately omit an export button, deduplicate rows, and export a clean CSV file for Excel.
5. **Traceable Deep Research (`/research`)**  
   Run `/research <topic>` for multi-source synthesis where every claim links directly back to its verified primary source.

---

## Quick Start

### Option A: Download Prebuilt Package (Recommended)

1. Download the latest `DuoFlow-*.zip` from **[GitHub Releases](https://github.com/cosin2077/duoflow/releases)** or **[duoflow.baserun.link/en/install](https://duoflow.baserun.link/en/install/)** and extract it to a folder you keep.
2. Open `chrome://extensions` in Chrome and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder.
4. **Strongly recommended (unlock full power)**: on `chrome://extensions`, open DuoFlow **Details** and turn on **Allow User Scripts** (and optionally **Allow access to file URLs** for local HTML pages). Without Allow User Scripts, live JS page modifications, `run_js`, custom JS tools, and lifecycle hooks are blocked by Chrome.
5. Click the DuoFlow icon to open the side panel or Welcome page → **Settings → Models**, enter your API Base, API Key, and model name (OpenAI-compatible, Anthropic, or Gemini), and start with any Quick Start card.

> **Maximizing capabilities:** Fresh installs automatically enable Page Source and Browser Control while keeping safe **Ask as needed** approvals. Use the readiness checklist on DuoFlow's Welcome page or **Settings → Permissions** to enable the remaining recommended toggles in one click (and configure web search for `/research`). See **[Full-Power Setup Guide](docs/getting-started.md)** or **[duoflow.baserun.link/en/install/#optional](https://duoflow.baserun.link/en/install/#optional)**.

### Option B: Build from Source

Requires **Node.js 22.18+**, **pnpm 9.15.9**, and **Chrome 138+**.

```bash
pnpm install --frozen-lockfile
pnpm --filter @duoflow/extension build
```

Load `apps/extension/.output/chrome-mv3` as an unpacked extension in Chrome.

---

## Benchmarks (`v0.101.11`)

Evaluated as a pure native Chrome MV3 extension with zero site-specific hacks and strict no-CAPTCHA-bypass boundaries (`seed=42` stratified samples; full methodology, version history, and baseline JSONs in [Public Benchmarks Report (ZH)](docs/evals/reports/public-benchmarks-0.101.11.md)):

| Benchmark | Setup & Sample | DuoFlow `v0.101.11` | Highlights |
| --- | --- | --- | --- |
| **WebArena-Verified** (`v1.2.3`) | Self-hosted deterministic sandbox · Hard stratified 30 (0 WAF) | **90.0%** `pass@2` / **80.0%** `pass@1` (27/30 · 24/30)¹ | **+43.3 pp** over `v0.98.9` baseline (46.7%); Retrieve **100%**, Navigate **100%**, Shopping **90.9%**, Shopping Admin **90.0%**, cross-site **100%**; avg **179.5s** (**-18.8%**, 0 timeouts); KV Cache **92.35%** (**-29.9%** uncached input) |
| **Online-Mind2Web** | Live web (136 sites) · Stratified 100 (official WebJudge) | **88.3%** `pass@2` / **76.6%** `pass@1` (68/77 · 59/77)² | Easy **96.0%**, Medium **91.4%**, Hard **70.6%**; KV Cache **93.27%** (**-27.1%** uncached input); **68.0%** raw (68/100) ahead of published same-100 baselines Claude 3.7 CUA (59.0%) & Operator (55.0%) |

<sub>¹ WebArena-Verified Hard 30 achieved 24/30 (80.0%) `pass@1` and 27/30 (90.0%) `pass@2` across independent reruns of the 6 first-pass failures; timing & KV Cache metrics cover all 30 first-pass runs ([WebArena baseline JSON](docs/evals/baselines/webarena-verified-hard30-0.101.11.json)).</sub>  
<sub>² Online-Mind2Web excludes 23/100 tasks blocked by datacenter-IP WAF, CAPTCHA, DRM, or geo-restrictions (non-agent external blocks); first-pass `pass@1` is 59/77 (76.6%) and `pass@2` is 68/77 (88.3%), with the complete 100-task raw archive (68/100) preserved in [OM2W baseline JSON](docs/evals/baselines/online-mind2web-100-0.101.11.json).</sub>

---

## Privacy, Permissions & Safety

- **Local-first & zero telemetry**: conversations, clips, skills, and workspace files stay in your browser by default; no ads, analytics, or tracking cookies.
- **Three session permission modes**: switch between **Read only**, **Ask as needed** (default—reviews submissions, writes, and code while ordinary browsing proceeds), and **Automatic** (still retains mandatory high-risk confirmations).
- **Direct to your provider**: requests go directly to the model endpoint you configure.

See [PRIVACY.md](PRIVACY.md), [SECURITY.md](SECURITY.md), and [docs/security.md](docs/security.md) (ZH) for the full security and privacy model.

---

## Optional Components & Cloud Sync

All core features run completely standalone inside the Chrome extension with **no backend server required**. Optional add-ons:

- **GitHub Encrypted Config Sync**: opt-in `gist`-scoped sync (OAuth Device Flow or PAT) encrypting settings client-side with AES-256-GCM into a private Gist.
- **Live Voice & Visual Stream Mode (Gemini Live / `@opendive/stream`)**: disabled by default (`visionStream.mode="off"`). Switch seamlessly from text chat into duplex live screen/voice collaboration with context handoff, an optional zero-LLM instant-action lane, and fail-closed sensitive pixel masking.
- **Self-hosted Server, Web Admin Console & stdio MCP Server (`apps/server`)**: Linear-style Web Console (device fleet, remote control, trajectory diagnostics & LLM payload inspector, Console Evals runner & dashboard), A2A 1.0 collaboration & device policies, Fast Path tab APIs (`sessionKey` cross-tab reuse), and zero-dependency `duoflow-mcp` ([apps/server/README.md](apps/server/README.md)).
- **Docker Browser Node (`deploy/browser-node`)**: persistent Chrome Stable + noVNC human takeover + Server + MCP stack ([deploy/browser-node/README.md](deploy/browser-node/README.md)).
- **Native Companion (`apps/companion`)**: explicitly scoped local filesystem and tool access (macOS installer; [apps/companion/README.md](apps/companion/README.md)).

---

## Repository Layout & Development

```text
apps/
  extension/       # Chrome MV3 extension (WXT + React)
  website/         # Static marketing site & interactive 5-scenario demo (Vite + TypeScript)
  server/          # Optional standalone Node.js server (Fastify 5 + OpenAPI + duoflow-mcp)
  companion/       # Optional Native Companion host
packages/
  agent-core/      # Agent runtime state machine, tool orchestration & research flow
  memory-core/     # Local memory indexing, recall & synthesis core
  contracts/       # Shared Zod schemas & RPC contracts
  i18n/            # English & Simplified Chinese message catalogs
  brand/           # Single source of truth for user-facing brand strings
deploy/
  browser-node/    # Persistent Chrome + noVNC + Server Docker Compose setup
```

```bash
pnpm dev            # Run extension WXT dev mode
pnpm server:dev     # Run optional Server dev mode
pnpm check          # Biome lint & format check
pnpm typecheck      # Monorepo TypeScript check
pnpm test           # Run unit tests
pnpm build          # Build all apps
pnpm audit:repo     # Repository credential & hygiene audit
pnpm branding:check # Verify branding consistency
pnpm website:dev    # Run local website preview
```

---

## Preprints & Citation

DuoFlow's Four-Tier Evaluation Pyramid, same-model live KV cache ablation, disaggregated visual stream study, and Browser/Computer Use paradigm-shift analysis are published as two open-access (CC BY 4.0) preprints on Zenodo:

- **Paper 1 (Empirical Systems Study)**: Kai Huang (2026). *Hybrid Visual-DOM Browser Agents in Native Chrome MV3 Extensions: An Empirical Study of Evaluation, Prompt Caching, and Visual Streams*. Zenodo, v5.0.0. DOI: [`10.5281/zenodo.25746171`](https://doi.org/10.5281/zenodo.25746171)
- **Paper 2 (Perspective & Design Space Report)**: Kai Huang (2026). *Three Paradigm Shifts in Browser and Computer Use: From RPA and Code-Act to Omni Multimodal Live Streams*. Zenodo, v5.0.0. DOI: [`10.5281/zenodo.25746216`](https://doi.org/10.5281/zenodo.25746216)

<details>
<summary>BibTeX</summary>

```bibtex
@misc{huang2026duoflow,
  author    = {Huang, Kai},
  title     = {Hybrid Visual-DOM Browser Agents in Native Chrome MV3 Extensions: An Empirical Study of Evaluation, Prompt Caching, and Visual Streams},
  year      = {2026},
  month     = dec,
  publisher = {Zenodo},
  version   = {5.0.0},
  doi       = {10.5281/zenodo.25746171},
  url       = {https://doi.org/10.5281/zenodo.25746171}
}

@misc{huang2026paradigm,
  author    = {Huang, Kai},
  title     = {Three Paradigm Shifts in Browser and Computer Use: From RPA and Code-Act to Omni Multimodal Live Streams},
  year      = {2026},
  month     = dec,
  publisher = {Zenodo},
  version   = {5.0.0},
  doi       = {10.5281/zenodo.25746216},
  url       = {https://doi.org/10.5281/zenodo.25746216}
}
```

</details>

---

## Documentation, Contributing & License

- [Docs Index (ZH)](docs/README.md) · [Full-Power Setup Guide (ZH)](docs/getting-started.md) · [Benchmarks (ZH)](docs/evals/reports/public-benchmarks-0.101.11.md) · [Architecture (ZH)](docs/architecture.md) · [Security (ZH)](docs/security.md) · [Privacy Policy](PRIVACY.md) · [UI/UX Spec (ZH)](docs/design/README.md) · [Changelog](CHANGELOG.md)
- Further reading: for the engineering retrospective behind DuoFlow and how Browser/Computer Use evolved from RPA and Code-Act to live multimodal streams, see our long-form essay [《从 RPA、Code-Act 到 Skydive 与 Gemini Live：Browser Use 与 Computer Use 的三次范式转移》 (ZH)](https://github.com/cosin2077/blog/blob/main/posts/01-browser-computer-use-paradigm-shift/README.md).
- Contributions are welcome via [GitHub Issues](https://github.com/cosin2077/duoflow/issues) and Pull Requests—please read [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
- Licensed under the [MIT License](LICENSE) · [Third-Party Notices](THIRD_PARTY_NOTICES.md).
