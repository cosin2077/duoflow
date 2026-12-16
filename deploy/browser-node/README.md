# DuoFlow Browser Node（常驻真用户 Chrome + 网页接管 + Server + MCP）

这套方案用 Docker Compose 拉起两个常驻服务：
1. **`duoflow-server`**：对外暴露 HTTP/SSE 控制接口，供 Antigravity / Claude Code / Codex 调用；
2. **`duoflow-browser`**：官方稳定版 **Google Chrome Stable**（非 Playwright/测试浏览器）+ 持久化 Profile + **noVNC 网页接管** + `chrome.storage.managed` 自动配置注入。

---

## 一、3 步快速启动

> **平台说明**：浏览器镜像基于官方 `google-chrome-stable`（`linux/amd64`），仅支持 x86_64/amd64 宿主机（ARM64 宿主机需启用 amd64 仿真或单独构建）。如需启用 `COMPOSE_PROFILES=proxy` 代理容器，请先创建配置文件 `./data/proxy/config.yaml`（不要留空让 Docker 建出同名目录）。

### 1. 先构建 DuoFlow 扩展
在仓库根目录执行：
```bash
pnpm --filter @duoflow/extension build
```
构建产物位于 `apps/extension/.output/chrome-mv3`，会自动只读挂载到浏览器容器的 `/opt/duoflow-extension`。

### 2. 配置环境变量（密钥不入库）
```bash
cd deploy/browser-node
cp .env.example .env
# 编辑 .env：填写 WA_AUTH_USERS、DUOFLOW_TOKEN、VNC_PASSWORD 以及你的 LLM API 信息
```

### 3. 启动服务
```bash
docker compose up -d --build
```

---

## 二、首次初始化（只需做一次，之后永久持久化）

1. 浏览器打开网页接管地址：`http://127.0.0.1:6080/vnc.html`（远程服务器建议通过 **Tailscale** 或带鉴权的反代访问，不要直接公网裸奔），输入 `.env` 中的 `VNC_PASSWORD`。
2. 容器启动时 `entrypoint.sh` 会自动将 `/opt/duoflow-extension` 打包为 CRX3 并通过 Chrome 企业策略（`ExtensionInstallForcelist`）自动安装，同时写入 `chrome.storage.managed` 策略——**自动填好 LLM Provider、DuoFlow Server 地址/Token，并开启 Remote Control 连上 Server**（无需手动开启开发者模式加载）。
3. 在同一个 Chrome 里登录你的目标网站（例如 `https://x.com`）。登录态、Cookie 与扩展都会保存在 `./data/chrome-profile`，之后重启容器全部保留。

验证节点已上线：
```bash
curl -fsS -H "Authorization: Bearer <你的 DUOFLOW_TOKEN>" \
  http://127.0.0.1:8787/duoflow/api/remote-control/clients
```

---

## 三、接入外部 Agent（Claude Code / Codex / Antigravity）

先构建 `@duoflow/server`（内含零依赖的 `duoflow-mcp` stdio MCP Server）：
```bash
pnpm --filter @duoflow/server build
```

在 Claude Code / Codex / Antigravity 的 MCP 配置中加入：
```json
{
  "mcpServers": {
    "duoflow": {
      "command": "node",
      "args": ["/abs/path/to/duoflow/apps/server/dist/mcp.js"],
      "env": {
        "DUOFLOW_BASE_URL": "http://127.0.0.1:8787/duoflow/api",
        "DUOFLOW_TOKEN": "<你的 DUOFLOW_TOKEN>",
        "DUOFLOW_TAKEOVER_URL": "http://127.0.0.1:6080/vnc.html"
      }
    }
  }
}
```

### 可用 MCP 工具
- `duoflow_list_clients`：列出在线浏览器节点、打开的 Tab 与接管地址
- `duoflow_run_task`：在指定 Tab 上运行 DuoFlow Agent 指令并等待完成
- `duoflow_open_and_run`：打开新网址并执行任务
- `duoflow_steer_task`：对运行中的任务中途纠偏
- `duoflow_list_conversations` / `duoflow_read_conversation`：查看会话记录
- `duoflow_get_takeover_info`：返回 noVNC 网页接管链接，方便需要登录/2FA/最终确认时交给你人工操作
- **Fast Path 低延迟直连工具**：`duoflow_open_tab`、`duoflow_close_tab`、`duoflow_navigate_tab`、`duoflow_screenshot_tab`、`duoflow_read_tab_content`、`duoflow_eval_tab`

> 外部 Agent 远控操作规范亦可直接加载本仓库自带的 Skill：[skills/duoflow-remote-control/SKILL.md](../../skills/duoflow-remote-control/SKILL.md)。

---

## 四、更新配置或升级扩展

- **更新 LLM / Token**：修改 `.env` 并递增 `DUOFLOW_BOOTSTRAP_REVISION`（例如 `v1` → `v2`），然后 `docker compose up -d` 即可自动重新注入，不丢登录态。
- **升级 DuoFlow 扩展**：在宿主机重新运行 `pnpm --filter @duoflow/extension build`，然后 `docker compose restart duoflow-browser`。

---

## 五、安全边界说明

- `duoflow-browser` 默认通过 `cap_add: [SYS_ADMIN]` 启用 Google Chrome 原生沙箱（`chrome-sandbox`），建议仅部署在受信任的个人主机或隔离虚拟机中；如需更严格隔离，可将 `cap_add: [SYS_ADMIN]` 替换为自定义 Chrome seccomp profile。
- **高权限托管策略提醒**：当 `.env` 中配置了 `DUOFLOW_SERVER_URL` 时，`browser/entrypoint.sh` 默认在托管策略中开启 `executionMode: "autonomous"`、`fullAccessEnabled: true`、`browserControlEnabled: true`、`pageSourceEnabled: true` 与 `enhancedControlEnabled: true`，以便无人值守的远控节点执行自动化任务。请勿在未隔离或不可信的环境中直接复用该默认策略。
- `duoflow-server`（8787）与 noVNC（6080）默认仅绑定 `127.0.0.1`，远程访问请通过 Tailscale 或带认证的 HTTPS 反向代理。
