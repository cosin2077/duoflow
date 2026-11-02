export const TOOL_DEFINITIONS = [
  {
    type: "function",
    xWebAssist: { risk: "READ", outputTrust: "trusted-status", timeoutMs: 8000 },
    function: {
      name: "server_info",
      description: "查看 Web Assist Server 的连接状态与能力。",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    xWebAssist: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60000 },
    function: {
      name: "server_fetch",
      description: "通过 Server 抓取单个 http/https URL。",
      parameters: {
        type: "object",
        properties: { url: { type: "string" }, max_bytes: { type: "integer" } },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    xWebAssist: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 120000 },
    function: {
      name: "server_fetch_batch",
      description: "通过 Server 并发抓取多个 URL。",
      parameters: {
        type: "object",
        properties: {
          urls: { type: "array", items: { type: "string" } },
          max_bytes: { type: "integer" },
        },
        required: ["urls"],
      },
    },
  },
  {
    type: "function",
    xWebAssist: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60000 },
    function: {
      name: "server_fs_read",
      description: "读取当前用户 Server 文件目录内的文本文件。",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  },
  {
    type: "function",
    xWebAssist: { risk: "PERSISTENT_WRITE", outputTrust: "server", timeoutMs: 60000 },
    function: {
      name: "server_fs_write",
      description: "写入当前用户 Server 文件目录内的文本文件。",
      // 不声明 confirmed：路由 schema 是 looseObject({path, content})，该字段会被丢弃，
      // 服务端没有任何对应校验。向模型承诺一个不存在的闸门比不承诺更危险。
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    xWebAssist: { risk: "PAGE_REVERSIBLE", outputTrust: "trusted-status", timeoutMs: 30000 },
    function: {
      name: "tts",
      description:
        "通过 Edge TTS 把文本合成为语音。text 最多 5000 字符；voice 省略时用默认音色 zh-CN-XiaoxiaoNeural。",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "要合成的文本，最多 5000 字符" },
          voice: {
            type: "string",
            description: "Edge 语音标识，如 zh-CN-XiaoxiaoNeural；省略则用默认音色",
          },
        },
        required: ["text"],
      },
    },
  },
  {
    type: "function",
    xWebAssist: { risk: "CODE_EXEC", outputTrust: "web", timeoutMs: 120000 },
    function: {
      name: "server_shell",
      description:
        "在 Web Assist Server 所在机器（VPS）执行 shell 命令。默认在 Server Workspace（沙箱内 /workspace，即该用户的 server-workspace 目录）执行，产物（脚本/下载/生成文件）统一放在 Workspace 内管理。每次执行前经服务端安全审查：只读命令直接执行，有副作用的命令需要用户确认，破坏性命令被拒绝。系统信息（uptime/df/free 等）直接用本工具查询。注意：受保护路径检查是降低误触的启发式（子串匹配），真正的隔离边界是 Bubblewrap 沙箱。",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "要执行的 shell 命令（bash）" },
          cwd: {
            type: "string",
            description: "可选，工作目录（绝对路径）；缺省为 Server Workspace",
          },
        },
        required: ["command"],
      },
    },
  },
] as const;

// /api/tools 按配置过滤：server_shell 仅在 VPS 能力开启（含 judge 可用）时下发
export function serverToolDefinitions(vpsEnabled: boolean): readonly unknown[] {
  return TOOL_DEFINITIONS.filter((tool) => {
    const name = (tool as { function?: { name?: string } }).function?.name;
    return !(name === "server_shell" && !vpsEnabled);
  });
}
