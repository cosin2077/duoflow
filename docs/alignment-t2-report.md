# T2 Server 能力协商报告

日期：2026-09-10

## 结果

已修复上游 `/tools` 返回 7 项声明时的整组丢失问题。`server_shell` 的
`CODE_EXEC` / `web` metadata 已能被识别，但本轮仍不加入执行 allowlist；原有 6
项可用 Server 工具继续单独协商和注册。

复现路径是：上游 `../web-assist-server/src/tools.ts` 在启用 VPS 时返回
`server_shell`，旧 `ServerToolRuntimeMetadataSchema` 拒绝 `CODE_EXEC` / `web`，
顶层数组解析失败，`ServerClient.tools()` 的 catch 最终返回空数组。修复后逐项
解析声明，单项失败只生成受控诊断，不携带 description、parameters 或服务端错误
原文。

## 接口变动

- `features/server/types.ts`
  - metadata schema 增加 `CODE_EXEC`、`web`，工具名限制为安全的 128 字符标识符。
  - 增加本地 `SERVER_TOOL_METADATA_BY_NAME` 和 6 项
    `SERVER_TOOL_EXECUTION_ALLOWLIST`，并集中定义 `ServerToolDiagnostic`、
    `ServerToolNegotiation`、`ServerConnectionStatus`。
  - `ServerConnection` 增加可选 `toolDiagnostics`，避免破坏已有测试 fixture。
- `features/server/client.ts`
  - 增加 `negotiateServerToolResponse()` 与 `ServerClient.negotiateTools()`。
  - 逐项报告 `invalid_response`、`invalid_tool`、`unsupported_metadata`、
    `metadata_mismatch`、`unsupported_tool`、`duplicate_tool`、`request_failed`。
  - `probe()` 保留 generation 检查；工具清单的非 401 请求失败变为受控诊断，401
    和 AbortSignal 继续抛出；`tools()` 保留数组返回接口，但不再默默吞掉请求异常。
- `features/server/source.ts`、`routes.ts`
  - 增加可选 `ServerSource.status()` 和受控 `server.status` RPC，响应只包含健康
    信息、协商工具数量、诊断和连接代际。
  - RPC 边界把 HTTP 401 转换为 `PERMISSION_DENIED`，保留鉴权失败语义。
- `features/agent/server-tools.ts`
  - 复用集中 metadata 映射；为 `server_shell` 建立 `critical` / `web` 本地风险与
    信任映射，但显式 `enabled: false`，且没有 shell 执行分支。
- `features/settings/ServerView.tsx`
  - 连接成功状态显示版本和协商工具数量；安全展示未支持工具、metadata、重复项和
    清单失败诊断。
  - 连接失败与 401 鉴权失败使用受控文案，不显示异常原文。

## 验证

先加入失败测试确认旧行为，再实现修复。当前结果：

- `rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/server src/features/agent/server-tools.test.ts`：5 个文件、29/29 通过。
- `rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/settings/SettingsView.test.tsx -t "shows safe tool negotiation diagnostics while keeping the Server connected"`：1 个通过、43 个跳过。
- `rtk proxy pnpm --filter @web-assist/extension typecheck`：当前被并行代理改动的
  `apps/extension/src/features/chat/SafeMarkdown.tsx:137` 类型错误阻断；该错误不涉及
  T2 文件，T2 聚焦测试与 Biome 检查均通过。
- `rtk proxy pnpm exec biome check`（本任务涉及 11 个文件）：通过。
- `rtk git diff --check`：通过。

### 追加生命周期回归

- `ServerClient.probe()` 在入口、清单请求 catch 和返回前检查外部 signal，保留自定义取消原因；取消不再降级为 `request_failed` 后报告已连接。
- `ServerView` 用请求代际及当前配置引用隔离晚到响应。修改地址或卸载后，旧 probe 的成功、失败和 finally 不再更新当前连接状态；dump/load 同样受代际约束。
- 三项新增回归先确认失败，再修复；两文件 12/12 通过。扩展到 Server、Agent Server 工具及 SettingsView 后，7 文件 76/76 通过。
- 命令：`rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/server src/features/agent/server-tools.test.ts src/features/settings/ServerView.test.tsx src/features/settings/SettingsView.test.tsx`。
- 类型检查发现 `ServerView.test.tsx` 的 health mock 将 `ok: true` 推断成 boolean，现已修正；后续未过滤的 `rtk proxy pnpm --filter @web-assist/extension exec tsc --noEmit` 未再报告该错误，但工作区仍有并行 T4/T5/T6/T9 的类型错误待收口，不能据此声明整体类型检查通过。

未读取 `.env`，未连接真实 VPS，未执行远端命令，未提交代码。T7 的 Shell 审批、
command hash、超时 deny、取消清理和实际执行链仍未实现。
