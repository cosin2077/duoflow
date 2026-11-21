export interface ComposerSlashCommand {
  name: string;
  aliases?: readonly string[];
  description: string;
  acceptsArgs?: boolean;
  usage?: string;
  runningOnly?: boolean;
  action:
    | "help"
    | "export"
    | "compact"
    | "auto-steering-prompt"
    | "model"
    | "explain"
    | "research"
    | "summarize"
    | "record"
    | "new"
    | "attach"
    | "stop";
}

export const COMPOSER_SLASH_COMMANDS: readonly ComposerSlashCommand[] = [
  { name: "/help", description: "查看可用的斜杠命令", action: "help" },
  {
    name: "/export",
    acceptsArgs: true,
    usage: "[json|markdown|html]",
    description: "导出当前对话",
    action: "export",
  },
  { name: "/compact", description: "压缩当前会话上下文", action: "compact" },
  {
    name: "/super-compact",
    aliases: ["/supercompact"],
    description: "彻底压缩上下文，仅保留摘要",
    action: "compact",
  },
  {
    name: "/model",
    acceptsArgs: true,
    usage: "[模型名] | --clear",
    description: "查看或切换本会话后续任务的模型",
    action: "model",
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
    description: "解释当前页面内容，由 Agent 执行",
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
    description: "总结当前页面内容，由 Agent 执行",
    action: "summarize",
  },
  {
    name: "/record",
    aliases: ["/demo"],
    acceptsArgs: true,
    usage: "[任务目标]",
    description: "演示操作给 Agent，完成后整理成可复用 Skill",
    action: "record",
  },
  { name: "/new", description: "新建会话", action: "new" },
  { name: "/attach", description: "选择并添加附件", action: "attach" },
  { name: "/stop", description: "停止当前任务", action: "stop", runningOnly: true },
];

export function composerCommandHelp(running = false): string {
  return COMPOSER_SLASH_COMMANDS.filter((command) => !command.runningOnly || running)
    .map((command) => `${command.name}：${command.description}`)
    .join(" · ");
}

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
  if (command.action === "record") {
    return args
      ? `请立即调用 manage_skill_recording（action: "start"，goal: ${JSON.stringify(args)}）开始录制我在当前页面的操作演示。开始后简要告知我即可，等我演示完成并点击页面上的「完成并生成 Skill」后再整理成可复用的 skill。`
      : '请立即调用 manage_skill_recording（action: "start"）开始录制我在当前页面的操作演示。开始后简要告知我即可，等我演示完成并点击页面上的「完成并生成 Skill」后再整理成可复用的 skill。';
  }
  if (command.action === "explain") {
    const match = /^(术语|梗|\d+)$/u.exec(args);
    if (args && !match) return text;
    const mode = match?.[1] === "梗" ? "culture" : match?.[1] === "术语" ? "terms" : "all";
    const limit =
      match?.[1] && /^\d+$/u.test(match[1]) ? Math.max(1, Math.min(30, Number(match[1]))) : 15;
    return `<wa_control source="slash-command" trust="runtime" ephemeral="true">\n## 运行时控制\n\n\`\`\`json\n${JSON.stringify({ action: "explain", mode, limit })}\n\`\`\`\n</wa_control>`;
  }
  if (command.action === "export") return "";
  return text;
}
