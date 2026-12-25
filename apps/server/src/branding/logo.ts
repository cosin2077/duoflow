import { readFileSync } from "node:fs";

// 与 userscript 安装图标共用从 web-assist.png 缩放的资源（用于客户端 / OpenAPI 文档标识）。
export const DUOFLOW_LOGO_DATA_URL = `data:image/png;base64,${readFileSync(
  new URL("../../assets/duoflow-icon.png", import.meta.url),
).toString("base64")}`;

// Admin 控制台专属品牌标识（深曜靛底色 + 翡翠菱形控制核，用于控制台启动页、侧栏、登录页与 favicon）。
export const DUOFLOW_ADMIN_LOGO_DATA_URL = `data:image/svg+xml;base64,${readFileSync(
  new URL("../../assets/console/admin-logo.svg", import.meta.url),
).toString("base64")}`;

export const DUOFLOW_ADMIN_FAVICON_DATA_URL = `data:image/svg+xml;base64,${readFileSync(
  new URL("../../assets/console/admin-favicon.svg", import.meta.url),
).toString("base64")}`;
