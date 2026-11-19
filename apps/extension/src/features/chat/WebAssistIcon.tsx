import type { SVGProps } from "react";

export type WebAssistIconName =
  | "activity"
  | "archive"
  | "chat"
  | "clock"
  | "copy"
  | "cloud"
  | "cube"
  | "download"
  | "eye"
  | "eyeOff"
  | "folder"
  | "maximize"
  | "restore"
  | "image"
  | "paperclip"
  | "keyboard"
  | "menu"
  | "pin"
  | "messageSquare"
  | "pen"
  | "plus"
  | "puzzle"
  | "refresh"
  | "fork"
  | "search"
  | "sparkles"
  | "settings"
  | "server"
  | "trash"
  | "x";

export interface WebAssistIconProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  name: WebAssistIconName;
}

const iconTitles: Record<WebAssistIconName, string> = {
  activity: "活动记录",
  archive: "归档",
  chat: "对话",
  clock: "时间",
  copy: "复制",
  cloud: "云端",
  cube: "模型",
  download: "导出",
  eye: "显示",
  eyeOff: "隐藏",
  folder: "文件工作区",
  image: "图片",
  maximize: "最大化",
  restore: "恢复尺寸",
  paperclip: "附件",
  keyboard: "快捷键",
  menu: "菜单",
  pin: "固定",
  messageSquare: "消息",
  pen: "新建会话",
  plus: "新建",
  puzzle: "扩展",
  refresh: "刷新",
  fork: "分叉",
  search: "搜索",
  sparkles: "Agent",
  settings: "设置",
  server: "服务器",
  trash: "删除",
  x: "关闭",
};

export function WebAssistIcon({ name, ...props }: WebAssistIconProps) {
  const decorative = props["aria-hidden"] === true || props["aria-hidden"] === "true";
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: Decorative instances are labelled by their button; informative instances render the title below.
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {decorative ? null : <title>{iconTitles[name]}</title>}
      {name === "maximize" ? <path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5" /> : null}
      {name === "restore" ? <path d="M3 8h5V3M21 8h-5V3M16 21v-5h5M8 21v-5H3" /> : null}
      {name === "paperclip" ? (
        <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
      ) : null}
      {name === "image" ? (
        <>
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <polyline points="21 15 16 10 5 21" />
        </>
      ) : null}
      {name === "folder" ? (
        <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10l2 2h6.5A2.5 2.5 0 0 1 21 8.5v8A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-10Z" />
      ) : null}
      {name === "search" ? (
        <>
          <circle cx="11" cy="11" r="7" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </>
      ) : null}
      {name === "copy" ? (
        <>
          <rect x="9" y="9" width="13" height="13" rx="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </>
      ) : null}
      {name === "pin" ? (
        <>
          <path d="M12 17v5" />
          <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
        </>
      ) : null}
      {name === "eye" ? (
        <>
          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
          <circle cx="12" cy="12" r="3" />
        </>
      ) : null}
      {name === "eyeOff" ? (
        <>
          <path d="m2 2 20 20" />
          <path d="M6.7 6.7C3.9 8.6 2 12 2 12s4 8 10 8c1.6 0 3-.5 4.3-1.2" />
          <path d="M10.7 4.2A9 9 0 0 1 12 4c7 0 10 8 10 8a15 15 0 0 1-2.2 3.2" />
          <path d="M14.1 14.1a3 3 0 0 1-4.2-4.2" />
        </>
      ) : null}
      {name === "archive" ? (
        <>
          <polyline points="21 8 21 21 3 21 3 8" />
          <rect x="1" y="3" width="22" height="5" />
          <line x1="10" y1="12" x2="14" y2="12" />
        </>
      ) : null}
      {name === "activity" ? (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="M3 12h4l2.2-7 4.6 14 2.2-7H21" />
        </>
      ) : null}
      {name === "download" ? (
        <>
          <path d="M12 3v12m0 0 4-4m-4 4-4-4" />
          <path d="M5 17v3h14v-3" />
        </>
      ) : null}
      {name === "trash" ? <path d="M3 6h18M8 6V4h8v2m-11 0 1 15h12l1-15M10 11v6m4-6v6" /> : null}
      {name === "menu" ? (
        <>
          <line x1="4" y1="6" x2="20" y2="6" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <line x1="4" y1="18" x2="20" y2="18" />
        </>
      ) : null}
      {name === "pen" ? <path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" /> : null}
      {name === "plus" ? (
        <>
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </>
      ) : null}
      {name === "sparkles" ? (
        <>
          <path d="m12 3-1.2 3.1a3 3 0 0 1-1.7 1.7L6 9l3.1 1.2a3 3 0 0 1 1.7 1.7L12 15l1.2-3.1a3 3 0 0 1 1.7-1.7L18 9l-3.1-1.2a3 3 0 0 1-1.7-1.7L12 3Z" />
          <path d="m5 3-.4 1.1a1.5 1.5 0 0 1-.9.9L3 5.3l.7.3a1.5 1.5 0 0 1 .9.9L5 7.6l.4-1.1a1.5 1.5 0 0 1 .9-.9l.7-.3-.7-.3a1.5 1.5 0 0 1-.9-.9L5 3Z" />
          <path d="m19 15-.6 1.5a2 2 0 0 1-1.1 1.1l-1.5.6 1.5.6a2 2 0 0 1 1.1 1.1l.6 1.5.6-1.5a2 2 0 0 1 1.1-1.1l1.5-.6-1.5-.6a2 2 0 0 1-1.1-1.1L19 15Z" />
        </>
      ) : null}
      {name === "cube" ? (
        <>
          <path d="m21 16-9 5-9-5V8l9-5 9 5v8Z" />
          <path d="m3.3 7.7 8.7 5 8.7-5M12 22V12.7" />
        </>
      ) : null}
      {name === "server" ? (
        <>
          <rect x="3" y="3" width="18" height="6" rx="2" />
          <rect x="3" y="15" width="18" height="6" rx="2" />
          <path d="M7 6h.01M7 18h.01M11 6h6M11 18h6" />
        </>
      ) : null}
      {name === "cloud" ? (
        <path d="M17.5 19H6a4 4 0 0 1-.5-8 6.5 6.5 0 0 1 12.4-1.7A4.8 4.8 0 0 1 17.5 19Z" />
      ) : null}
      {name === "puzzle" ? (
        <path d="M8.5 2a2.5 2.5 0 1 0 5 0H17a2 2 0 0 1 2 2v3.5a2.5 2.5 0 1 1 0 5V16a2 2 0 0 1-2 2h-3.5a2.5 2.5 0 1 1-5 0H5a2 2 0 0 1-2-2v-3.5a2.5 2.5 0 1 0 0-5V4a2 2 0 0 1 2-2h3.5Z" />
      ) : null}
      {name === "refresh" ? (
        <>
          <polyline points="23 4 23 10 17 10" />
          <polyline points="1 20 1 14 7 14" />
          <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
        </>
      ) : null}
      {name === "fork" ? (
        <>
          <line x1="6" y1="3" x2="6" y2="15" />
          <circle cx="18" cy="6" r="3" />
          <circle cx="6" cy="18" r="3" />
          <path d="M18 9a9 9 0 0 1-9 9" />
        </>
      ) : null}
      {name === "messageSquare" ? (
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      ) : null}
      {name === "clock" ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </>
      ) : null}
      {name === "keyboard" ? (
        <>
          <rect x="2" y="5" width="20" height="14" rx="2" />
          <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M14 13h4M7 16h10" />
        </>
      ) : null}
      {name === "settings" ? (
        <>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </>
      ) : null}
      {name === "x" ? (
        <>
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </>
      ) : null}
      {name === "chat" ? (
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
      ) : null}
    </svg>
  );
}
