# @web-assist/agent-core

Web Assist 的 Agent 运行时逻辑：Run 状态机、上下文预算、多 Provider 流式客户端与子 Agent 委派。不依赖 `chrome.*`，所有浏览器能力通过注入给出，因此整包可在 Node 下直接跑 Vitest。

包不构建、不发布（`private: true`），通过 `exports` 直接暴露 `src/index.ts`，由消费方（`apps/extension` 的 WXT 打包）编译。

## 内容

| 模块 | 职责 |
| --- | --- |
| `agent/run-agent` | 核心 Agent 循环：工具调用、结果回填与终止判定 |
| `agent/context` | 上下文窗口预算与历史裁剪 |
| `agent/sub-agents` | 子 Agent 委派、资源租约与 checkpoint |
| `agent/steering` / `agent/agent-status` | Steering 判定与运行状态上报 |
| `agent/tool-output` / `agent/prompt-envelope` | 工具输出投影与提示信封 |
| `providers/*` | OpenAI-compatible、Anthropic、Gemini 流式适配器 |
| `providers/errors` | 错误归一化、重试分类与中文摘要 |
| `run-machine` / `recovery` | Run 状态转换与中断恢复 |

## 边界

`lib` 为 `["ES2023", "DOM"]`：需要 `Response` 与 `ReadableStream` 类型描述 Provider 响应，但不得使用 `document`、`window` 等页面全局。

## 开发

```bash
pnpm --filter @web-assist/agent-core test
pnpm --filter @web-assist/agent-core typecheck
```
