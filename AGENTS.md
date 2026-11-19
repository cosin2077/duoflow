- web-assist 最新实现位于 @../web-assist-server

- 进本项目实现易于 web-assist 原有实现的功能简洁的记录到 @upgrade.md 文档。
备注：由于 web-assist 只是 tampermonkey 油猴的一个脚本，实现的非常多内容都受限于油猴本身，而本项目是原生 chrome 扩展，理论上和 tampermonkey 一个级别，有非常多可扩展能力，既然是基于 chrome 的原生扩展，那么原有妥协、限制，就可以在本项目上完全、更好、更优秀、优雅的实现了。

- ../wuji-bot 为历史版本，最新已经迁移到 ../web-assist-server

-  如果是基于 paseo 的开发, 可以通过 paseo 自带的多 agents 通信能力使用这几个 agent: codex claude grok antigravity

-  **会话与工程复用**：用 paseo 起多 agent 会话时不要重复新建工程，一律挂到本项目已有的 workspace 下再派活（先 `paseo workspace ls` 查，用 `--workspace <id>` 或项目根目录下的 `--cwd`）；只有需要与主工作区隔离并行写时才开 worktree workspace。agent 用完要清理，收尾 `paseo ls` 检查一遍，一次性会话用 `paseo archive <id>`（软删）或 `paseo delete <id>`（硬删）回收，临时 worktree 用 `paseo workspace archive <id>`，别把 idle/closed 会话挂在那儿不管。

6. 通过 paseo 启动 subagent
用对应 provider 的默认模型，不要指定模型，除非有特殊理由。

创建时一律开最大权限，避免工具调用停下来等人确认。modeId 放在 create_agent 的 settings.modeId（或创建后立刻 set_agent_mode）：

| provider | 最大权限 |
| --- | --- |
| claude | modeId=bypassPermissions |
| codex | modeId=full-access |
| antigravity | modeId=full-access |
| grok | 没有 mode。必须 settings.features.auto_accept=true（默认是 false，不开会弹出 ACP 权限确认） |
| pi | 没有 mode，也没有 auto_accept |

给已有 agent 派任务同样先切到上表，再 send_agent_prompt。已有 grok 会话用 set_agent 无法改 feature 时，新建一个带 auto_accept=true 的会话。

Claude 的 IS_SANDBOX=1：本机 paseo.service 已注入，经 Paseo 创建的 claude 会继承，不要在 prompt 或 mode 里再设一遍。只有绕过 Paseo、直接在 root shell 里跑 claude --dangerously-skip-permissions 时才要自己加 IS_SANDBOX=1（Claude Code 在 root 下否则拒绝该 flag）。

尽量启动不同 agents(比如 codex claude grok antigravity) 来交叉 review，干活用 gpt-6-luna high, 需要高智能场景用 gpt-6.1-sol high

## 改完即提交

本仓库每次改完代码，在同一轮收尾时提交、并入 `main`、推到 `origin/main`。不要等用户提醒。

- 已在 `main`：先提交，再 `git pull` 并入远端 `main`，然后 `git push origin HEAD`。
- 在功能分支：提交后合并进 `main`，再推 `origin/main`。
- 只提交本轮改动。别人留在工作区、与本轮无关的未提交文件不要带上。
- 合并冲突先解决再推。推送失败要在同一轮修好，不要把未推送的提交留在本地就结束。


@local-LLM-key.md 这是 web-assist 真实测试使用的 LLM 相关配置

## UI/UX 与验证

- UI 改动遵循 [Web Assist UI/UX 规范](docs/design/README.md)。先复用已有设计 token 与共享组件，按改动覆盖实际入口。
- 每轮代码改动运行测试和构建。按 [验收与 Agent Eval](docs/agent-evaluation.md) 选取受影响的专项评估。完整视觉评审或真实模型评估按改动范围触发。
