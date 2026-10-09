export interface ComposerSlashCommand {
  name: string;
  aliases?: readonly string[];
  description: string;
  acceptsArgs?: boolean;
  usage?: string;
  action:
    | "help"
    | "compact"
    | "auto-steering-prompt"
    | "model"
    | "explain"
    | "research"
    | "summarize"
    | "new"
    | "attach"
    | "stop";
}

export const COMPOSER_SLASH_COMMANDS: readonly ComposerSlashCommand[] = [
  { name: "/help", description: "查看可用的斜杠命令", action: "help" },
  { name: "/compact", description: "压缩当前会话上下文", action: "compact" },
  {
    name: "/model",
    acceptsArgs: true,
    usage: "[模型名|--clear]",
    description: "查看或切换本会话后续任务的模型",
    action: "model",
  },
  {
    name: "/super-compact",
    aliases: ["/supercompact"],
    description: "生成更精简的会话摘要",
    action: "compact",
  },
  {
    name: "/auto-steering-prompt",
    acceptsArgs: true,
    usage: "[规则文本|--clear]",
    description: "查看或设置本会话的自动续跑规则",
    action: "auto-steering-prompt",
  },
  {
    name: "/explain",
    acceptsArgs: true,
    usage: "[术语|梗|数量]",
    description: "解释当前页面内容",
    action: "explain",
  },
  {
    name: "/research",
    acceptsArgs: true,
    usage: "<研究主题>",
    description: "启动深度调研并提供可追溯来源",
    action: "research",
  },
  {
    name: "/summarize",
    acceptsArgs: true,
    usage: "[补充要求]",
    description: "总结当前页面内容",
    action: "summarize",
  },
  { name: "/new", description: "新建会话", action: "new" },
  { name: "/attach", description: "选择并添加附件", action: "attach" },
  { name: "/stop", description: "停止当前任务", action: "stop" },
];

export function parseComposerSlashCommand(
  text: string,
): { command: ComposerSlashCommand; args: string } | undefined {
  const match = String(text ?? "")
    .trim()
    .match(/^\/([a-z][a-z0-9-]*)(?:\s+([\s\S]*))?$/iu);
  if (!match) return undefined;
  const name = `/${match[1]?.toLowerCase() ?? ""}`;
  const command = COMPOSER_SLASH_COMMANDS.find(
    (candidate) =>
      candidate.name.toLowerCase() === name ||
      candidate.aliases?.some((alias) => alias.toLowerCase() === name),
  );
  return command ? { command, args: String(match[2] ?? "").trim() } : undefined;
}

export function expandComposerSlashPrompt(text: string): string {
  const parsed = parseComposerSlashCommand(text);
  if (!parsed) return text;
  const { command, args } = parsed;
  if (command.action === "research") {
    return args ? `/research ${args}` : "/research";
  }
  if (command.action === "summarize") {
    return args
      ? `请总结当前页面的主要内容，并按要点简洁说明。补充要求：${args}`
      : "请总结当前页面的主要内容，并按要点简洁说明。";
  }
  if (command.action === "explain") {
    const topic = args ? `重点解释「${args}」` : "解释当前页面的主要内容";
    return `请阅读当前页面，${topic}。用清楚的语言说明相关背景、核心含义和必要例子。`;
  }
  return text;
}
