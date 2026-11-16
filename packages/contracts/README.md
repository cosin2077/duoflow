# @web-assist/contracts

Web Assist 各进程之间共享的协议与数据契约。唯一运行时依赖是 Zod，不含任何 `chrome.*`、DOM 或 Node 专有 API，因此可在纯 Node 环境单测，也同时供扩展、Companion 与 Service Worker 使用。

包不构建、不发布（`private: true`），通过 `exports` 直接暴露 `src/index.ts`，由消费方的打包器编译。

## 内容

| 模块 | 职责 |
| --- | --- |
| `messages` / `runs` / `agent-status` | 会话消息、Run 状态机与任务状态投影 |
| `providers` / `streams` | Provider 配置、模型能力与流式帧 |
| `tools` / `tool-parameters` / `tool-identity` / `tool-image-result` | 工具声明、参数校验、身份与图片结果 |
| `rpc` / `runtime-events` / `remote-control` | 跨进程 RPC、运行事件与远程控制 |
| `settings` / `agent-storage` / `apps` | 设置、Agent 存储与 Apps 审批 |
| `annotation-v3` / `research` / `page-content` / `page-source` | 页面标注、研究与页面内容 |
| `user-input` / `native` / `browser` / `monitor` / `errors` / `ids` | 用户输入表单、原生桥、浏览器枚举、监控与公共错误 |

## 开发

```bash
pnpm --filter @web-assist/contracts test
pnpm --filter @web-assist/contracts typecheck
```

`tsconfig.json` 将 `lib` 收窄到 `ES2023`：这两个包不应依赖 DOM，误用 `window`/`document` 会直接编译失败。
