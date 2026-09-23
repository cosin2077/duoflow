import { readFileSync } from "node:fs";

// 与 userscript 安装图标共用从 web-assist.png 缩放的资源。
export const WEB_ASSIST_LOGO_DATA_URL = `data:image/png;base64,${readFileSync(
  new URL("../../assets/web-assist-icon.png", import.meta.url),
).toString("base64")}`;
