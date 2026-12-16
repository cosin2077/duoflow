# Security Policy

## Reporting a Vulnerability / 报告安全漏洞

If you discover a security or privacy vulnerability, **please do not open a public GitHub Issue**. Report it privately via:

1. **GitHub Private Security Advisory** (preferred): Repository **Security** tab → **"Report a vulnerability"**.
2. **Email**: [cosinco2077@gmail.com](mailto:cosinco2077@gmail.com)

Please include the affected version or commit, reproduction steps, and expected impact. We will acknowledge promptly and coordinate disclosure after a fix is available.

如果你发现安全或隐私问题，**请不要提交公开 Issue**，请优先通过仓库 **Security → Report a vulnerability** 或发送邮件至 [cosinco2077@gmail.com](mailto:cosinco2077@gmail.com) 私下联系。

## Known Security Boundaries (By Design) / 已知设计边界

The following behaviors are intentional product choices; please review [docs/security.md](docs/security.md) and [PRIVACY.md](PRIVACY.md) before reporting:

- **Default `<all_urls>` injection**: The extension injects lightweight components into regular HTTP(S) pages; Chrome internal pages and the Chrome Web Store remain restricted.
- **MAIN world shares origin with host pages**: Page-world bridges are not a security sandbox; privileged operations go through extension-side grants, sender validation, and digest verification.
- **Plaintext credentials in `chrome.storage.local`**: Provider API keys and optional GitHub Sync tokens/remembered passphrases are stored in Chrome's isolated extension storage without an OS-keychain wrapper. Avoid using sensitive keys on shared browser profiles; uncheck *"Remember passphrase"* in GitHub Sync if you do not want the passphrase persisted locally.
- **Opt-in elevated capabilities**: User scripts, lifecycle hooks, CDP page control, Vision Stream (`hybrid`/`live`), protected-field direct fill, and self-hosted Server/VPS execution are opt-in or require explicit user approval.

## Commitments / 承诺

- Zero built-in telemetry or third-party analytics.
- No server-side storage of your model credentials or conversations unless you explicitly configure your own self-hosted server, cloud sync, or trajectory recording.
