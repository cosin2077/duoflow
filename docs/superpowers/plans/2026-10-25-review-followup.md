# 2026-10-25 体验评审实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让第一次使用只走一条路：看懂开发预览、用同一套词选择权限、连上模型后立刻总结当前页，并让页面与侧栏打开同一条会话。

**Architecture:** 先改可见文案和空状态，不改权限执行语义。`guarded` 继续表示按需确认；`fullAccessEnabled` 继续只在会话 `executionMode === undefined` 且全局不是只读时进入 run。会话选中态新增一个按标签页订阅的 `activeRunId`，草稿编辑锁保留。官网与扩展分两段交付，每段都能单独验证。

**Tech Stack:** pnpm workspace，扩展 Vitest + Playwright，官网静态生成与 `verify-browser.mjs`。

**Spec:** `user-review.md`、`tech-review.md`、`product-review.md`。

## Global Constraints

- 用户可见权限词只有四个：`只读`、`按需确认`、`自动执行`、`跟随全局设置`。`guarded` 的推荐项写作 `按需确认（推荐）`。
- 禁止把 `workflow.ts` 里 `fullAccessEnabled` 的条件放宽。现有测试断言会话选 `guarded` 时 `fullAccessEnabled === false`，必须保持。
- 未配置模型时保留现有发送拦截。页面补的是打开时就能看见的引导，不新造一次失败运行。
- Mini 与完整面板继续可以来回切换。切换文案写明作用于所有网页。审批展开不得把已保存的 `uiMode` 写成另一边。
- 不拆 `PageAgentApp.tsx`，不删除 Inline 的附件、调研或队列。不把两侧草稿改成同时可写。
- README 的 Client 0.81.0 与安装包 0.81.2 是两个数。只写明差别，不改成同一个版本。
- 中文回复与界面文案保持中文。英文站同步对应英文，不机器直译整页。
- 每个任务只改自己列出的文件。先写失败测试，再改实现。不顺手提交，除非执行人被明确要求提交。

## Review Focus

- 会话已选 `guarded` 或 `autonomous` 时，全局打开完全访问，新 run 仍是 `fullAccessEnabled: false`。人会以为选了自动执行就包含完全访问，界面必须写出这个边界。
- `providerConfigured` 还是 `undefined`（正在读取）时，不把面板锁成未配置，也不允许误显示已连接。
- 侧栏 `agent.current` 抛错时，保留已有草稿，显示重试；和「这个标签页确实没有会话」分开。
- 页 1 切到 mini 后页 2 跟着变；从 Mini 打开完整面板处理审批后，已保存的 `uiMode` 仍是 mini。
- 中文导航点「服务条款」不再无提示进入整页英文。

## 文件边界

- 权限词：`ConversationPermission.tsx`、`PermissionsView.tsx`、`SidePanelApp.tsx`、`apps/website/src/privacy.ts`、`apps/website/src/home.ts`。
- 连接引导：`PageAgentApp.tsx`、`SidePanelChat.tsx`、`MiniHud.tsx`、`MessageList.tsx`。
- 当前会话：新增 `apps/extension/src/features/agent/active-run.ts`，改 `source.ts`、`PageAgentApp.tsx`、`SidePanelChat.tsx`。
- 官网承诺：`apps/website/src/home.ts`、`install.ts`、`product-demo.ts`、`html.ts`、`src/legal/`。
- 信息架构与命名：`ExtensionShell.tsx`、`ChatShell.tsx`、`SettingsShell.tsx`、`selection-toolbar.tsx`、`inline-agent.tsx`、`ApprovalPrompt.tsx`。

明确不做：商店上架、内置模型、公共体验 Token、拆巨型文件、改完全访问继承、草稿双写、删除 Inline 能力。

---

### Task 1: 权限词和菜单文字

**Files:**
- Modify: `apps/extension/src/features/chat/ConversationPermission.tsx`
- Modify: `apps/extension/src/features/settings/PermissionsView.tsx:130-170`
- Modify: `apps/extension/src/app/SidePanelApp.tsx` 任务详情模式行
- Modify: `apps/website/src/privacy.ts:118` 与英文对应段
- Test: `apps/extension/src/features/chat/ConversationPermission.test.tsx`（新建）
- Test: `apps/extension/src/features/settings/PermissionsView.tsx` 现有测试或同目录测试

**Interfaces:**
- Consumes: `RunMode | undefined`，现有 `onChange(mode)`。
- Produces: 按钮可见名 `会话运行权限：只读` 这类字符串不变；菜单项新增可见文本，不再只有图标。

- [ ] **Step 1: 写失败测试**

```tsx
render(
  <ConversationPermission
    mode="guarded"
    onChange={async () => undefined}
  />,
);
expect(screen.getByRole("button", { name: "会话运行权限：按需确认" })).toBeVisible();
await user.click(screen.getByRole("button", { name: "会话运行权限：按需确认" }));
expect(screen.getByRole("menuitemradio", { name: "只读" })).toHaveTextContent("仅允许读取");
expect(screen.getByRole("menuitemradio", { name: "按需确认" })).toHaveTextContent("提交、写入和代码需确认");
expect(screen.getAllByRole("menuitemradio")).toHaveLength(4);
```

设置测试断言「工具执行模式」选项包含 `按需确认（推荐）`，不包含 `智能保护`。任务详情把非只读、非自动执行显示为 `按需确认`。

- [ ] **Step 2: 跑测试，确认失败**

Run: `pnpm --filter @web-assist/extension exec vitest run src/features/chat/ConversationPermission.test.tsx src/app/surfaces.test.tsx`

Expected: 菜单项找不到「仅允许读取」；任务详情仍是「智能保护」。

- [ ] **Step 3: 改文案和菜单**

`PermissionsView.tsx` 的 `guarded` 标签改为 `按需确认（推荐）`。下面的说明把「智能保护」换成「按需确认」。完全访问的 `<small>` 写死：

`只在本会话选择跟随全局、且全局不是只读时生效。本会话若选了自动执行，不会打开完全访问。`

`ConversationPermission.tsx` 的菜单按钮内渲染：

```tsx
<option.Icon aria-hidden="true" size={16} />
<span>{option.label}</span>
<small>{option.description}</small>
```

「跟随全局设置」和「按需确认」继续用不同图标。`SidePanelApp.tsx` 的模式标签改为 `只读` / `自动执行` / `按需确认`。`privacy.ts` 中文改为「只读、按需确认、自动执行」，删掉「受保护模式」「自主模式」「full-access」。英文段同步为 read-only、confirm as needed、automatic。

- [ ] **Step 4: 再跑测试**

同一条 Vitest 命令，Expected: PASS。再搜：

Run: `rg -n "智能保护|受保护模式|自主模式|full-access" apps/extension/src apps/website/src`

Expected: 无用户可见匹配。代码标识 `fullAccessEnabled` 可以留下。

- [ ] **Step 5: 核对现有 e2e 选择器**

`e2e/reflection-permissions.spec.ts` 按可访问名点击。可见文字增加后，role name 应仍是 `会话运行权限：…`。若失败，只改选择器，不改权限行为。

### Task 2: 未配置模型的提前引导

**Files:**
- Modify: `apps/extension/src/app/PageAgentApp.tsx:2302-2310`
- Modify: `apps/extension/src/features/mini-hud/MiniHud.tsx`
- Modify: `apps/extension/src/features/chat/MessageList.tsx` 空会话快捷项
- Test: `apps/extension/src/app/PageAgentApp.test.tsx`
- Test: `apps/extension/src/features/sidepanel/SidePanelChat.test.tsx`

**Interfaces:**
- Consumes: 已有 `providerConfigured?: boolean`。`false` 才是未配置，`undefined` 是未知。
- Produces: 未配置时三处都显示「连接模型，开始第一个任务」和按钮「连接模型」。

- [ ] **Step 1: 写失败测试**

页面面板在 `providerConfigured={false}` 时：

```tsx
expect(screen.getByRole("status")).toHaveTextContent("连接模型，开始第一个任务");
expect(screen.getByRole("button", { name: "连接模型" })).toBeVisible();
expect(screen.queryByPlaceholderText("告诉我你想在这页面上做什么…")).not.toBeInTheDocument();
```

同一测试在 `providerConfigured={undefined}` 时不显示这句，避免加载中误锁。侧栏现有引导测试保持通过。

- [ ] **Step 2: 跑测试，确认失败**

Run: `pnpm --filter @web-assist/extension exec vitest run src/app/PageAgentApp.test.tsx src/features/sidepanel/SidePanelChat.test.tsx`

- [ ] **Step 3: 实现**

抽出已有侧栏引导的文案常量，页面主面板和 Mini HUD 复用。`false` 时不渲染可发送输入框。空会话快捷项「总结当前页」改为调用打开设置，不调用 `sendDraft`。`sendDraft` 里现有的拦截保留，错误句改为同一句「请先连接模型，再发送指令。草稿已为你保留。」

- [ ] **Step 4: 跑测试通过**

同一命令，Expected: PASS。

### Task 3: 一个标签页一个当前会话

**Files:**
- Create: `apps/extension/src/features/agent/active-run.ts`
- Modify: `apps/extension/src/features/agent/source.ts`
- Modify: `apps/extension/src/app/PageAgentApp.tsx`
- Modify: `apps/extension/src/features/sidepanel/SidePanelChat.tsx`
- Test: `apps/extension/src/features/agent/active-run.test.ts`

**Interfaces:**
- Produces:
  - `subscribeActiveRun(tabId: number, listener: (runId: string | undefined) => void): () => void`
  - `setActiveRun(tabId: number, runId: string | undefined): Promise<void>`
- 存储用 `chrome.storage.session`，键 `wa-active-run:${tabId}`。写完发 `chrome.runtime` 消息 `wa.active-run.changed`。

- [ ] **Step 1: 写失败测试**

用内存 storage mock：

```ts
await setActiveRun(7, "run-a");
expect(await getActiveRun(7)).toBe("run-a");
await setActiveRun(7, "run-b");
expect(await getActiveRun(7)).toBe("run-b");
expect(await getActiveRun(8)).toBeUndefined();
```

再测订阅：页面对 `run-a` 的 listener 在侧栏写入 `run-b` 后收到 `run-b`。

- [ ] **Step 2: 跑测试，确认失败**

Run: `pnpm --filter @web-assist/extension exec vitest run src/features/agent/active-run.test.ts`

- [ ] **Step 3: 接上两个表面**

页面和侧栏打开时先读 `getActiveRun(tabId)`。有值就 `source.get(runId)`；没有值再走现有的 `agent.current` / 最近一条。用户新建、点会话、从任务列表打开时调用 `setActiveRun`。`source.get` 失败时不要写入空 id。

Inline 新建的 conversation 不调用 `setActiveRun`。

`use-editor-handoff.ts` 的 `readOnly` 行为不改。`PageAgentApp.tsx` 去掉传给它的 `transferredAway: closePanel`。只读时在面板顶部显示「正在侧栏编辑」或「正在页面编辑」。

- [ ] **Step 4: 跑测试通过**

Run: `pnpm --filter @web-assist/extension exec vitest run src/features/agent/active-run.test.ts src/app/PageAgentApp.test.tsx src/features/sidepanel/SidePanelChat.test.tsx`

- [ ] **Step 5: 浏览器核对**

装扩展后：页面打开 A，侧栏是 A；侧栏改选 B，页面变成 B；刷新后仍是 B；选区提问后主标题仍是 B。这一步没有现成 e2e 时，记在任务说明里手测，不假装已经自动化。

### Task 4: 侧栏读取失败

**Files:**
- Modify: `apps/extension/src/features/sidepanel/SidePanelChat.tsx:229-248`
- Test: `apps/extension/src/features/sidepanel/SidePanelChat.test.tsx`

- [ ] **Step 1: 写失败测试**

`source.current` reject `new Error("boom")` 时：

```tsx
expect(await screen.findByRole("alert")).toHaveTextContent("读不到这个标签页的会话");
expect(screen.getByRole("button", { name: "重试" })).toBeVisible();
expect(screen.queryByText("连接模型，开始第一个任务")).not.toBeInTheDocument();
```

`current` resolve `undefined` 时仍走原来的空会话，不显示 alert。

- [ ] **Step 2: 跑测试，确认失败**
- [ ] **Step 3: 去掉这条路径的空 catch**

失败写入 `loadError`。重试只重跑 current/get。不要清空 `draftController`。

- [ ] **Step 4: 跑测试通过**

### Task 5: Mini 切换说明

**Files:**
- Modify: `apps/extension/src/features/settings/SettingsShell.tsx:355-366`
- Modify: `apps/extension/src/features/mini-hud/MiniHud.tsx`
- Modify: `apps/extension/src/app/PageAgentApp.tsx` `changeUiMode`
- Test: `apps/extension/src/features/settings/SettingsShell.test.tsx`

- [ ] **Step 1: 写失败测试**

界面模式按钮可见文字是 `完整面板` 和 `迷你对话`。选中迷你对话后，同区域有文本 `所有网页都改用这种界面`。

- [ ] **Step 2: 跑测试，确认失败**
- [ ] **Step 3: 改文案**

`Mini HUD` 全部用户可见处改为 `迷你对话`。`ChatShell.tsx` 的 `aria-label` 同步。Mini 的「打开完整面板」若只是本页看审批，使用本地 `expandedForApproval`，不要调用 `changeUiMode("full")`。用户主动点「完整面板」才写设置。

- [ ] **Step 4: 跑测试通过**

Run: `pnpm --filter @web-assist/extension exec vitest run src/features/settings/SettingsShell.test.tsx src/features/mini-hud/MiniHud.test.tsx`

### Task 6: 官网承诺、示例和条款

**Files:**
- Modify: `apps/website/src/home.ts`
- Modify: `apps/website/src/install.ts`
- Modify: `apps/website/src/product-demo.ts`
- Modify: `apps/website/src/html.ts:71,87`
- Modify: `apps/website/src/legal/terms.html` 或新增中文条款页
- Test: `apps/website` 现有 `verify-browser.mjs` 与文案测试

**Interfaces:**
- 中文主按钮可见文字：`下载开发预览版`。
- 英文主按钮：`Download the developer preview`。
- 条款：中文页要么链到 `/zh/tos/` 的中文正文，要么链接文字是 `服务条款（英文）`。

- [ ] **Step 1: 写失败断言**

在官网现有浏览器验证里加：

```js
await expect(page.getByRole("link", { name: "下载开发预览版" }).first()).toBeVisible();
await expect(page.getByRole("link", { name: "服务条款（英文）" })).toBeVisible();
```

若本轮直接提供中文条款，则断言正文含「Web Assist 不附带模型」且语言是 `zh-CN`。

- [ ] **Step 2: 跑官网验证，确认失败**

Run: `pnpm --filter @web-assist/website test` 或项目里现有的 website 断言命令。先看 `apps/website/package.json` 的 `scripts`，用已经存在的那条。

- [ ] **Step 3: 改页面**

首页英雄区小字保留 `Chrome 138+`，改成 `开发预览 · 需自备模型 · 基础使用不需要 Server`。安装页开头加三行：商店警告属正常、更新要重新解压、文件夹不能删。

`product-demo.ts` 保留「操作与确认」。另外两个场景改成读一篇文章、改一段工作通知。每个场景只留一个主结果按钮。顶部保留「本地预设，不调用模型或操作真实网页」。

安装页版本旁加一句：`分发包 0.81.2；能力对齐上游 Client 0.81.0。` README 加同一句，不改两个版本号。

- [ ] **Step 4: 跑验证通过，并在浏览器看中文首页、英文首页、安装页、条款链接**

桌面和 390px 各看一次。确认主按钮、示例切换、条款链接。

### Task 7: 审批卡、选区字和源码入口

**Files:**
- Modify: `apps/extension/src/features/chat/ApprovalPrompt.tsx:67-80`
- Modify: `apps/extension/src/features/research/selection-toolbar.tsx`
- Modify: `apps/extension/src/features/research/inline-agent.tsx` 标题
- Modify: `apps/extension/src/app/ExtensionShell.tsx:68-87`
- Test: 对应现有组件测试

- [ ] **Step 1: 写失败测试**

`page_commit` 审批首先显示 `将向此站提交`，`PAGE_COMMIT` 只在 `<details>` 里。选区工具条在测试宽度下有按钮名 `翻译` 和 `问这段`。Inline 标题含 `选区对话`。侧栏导航不再有一级按钮 `源码`；`开发工具` 内可以找到它。

- [ ] **Step 2: 跑测试，确认失败**
- [ ] **Step 3: 实现**

审批主句用 `approvalContext.action` 和域名。工具名、风险码放进「技术信息」。拒绝和批准按钮文案不动。

选区条宽屏显示两个短标签，窄屏保留 `title` 和 `aria-label`。Inline 标题改为 `选区对话，不是当前主会话`。

`ExtensionShell` 的第四个一级按钮改为 `更多`，源码放进里面。不要删源码视图。

- [ ] **Step 4: 跑测试通过**

Run: `pnpm --filter @web-assist/extension exec vitest run src/app/ExtensionShell.test.tsx src/features/research src/features/chat`

按实际测试文件名收窄。失败只修本任务引入的断言。

### Task 8: 模型协议前置

**Files:**
- Modify: `apps/extension/src/features/settings/ProviderForm.tsx`
- Test: `apps/extension/src/features/settings/SettingsView.test.tsx`

- [ ] **Step 1: 写失败测试**

空配置打开模型区，先看到三个单选：`OpenAI-compatible`、`Anthropic`、`Gemini`。选中 Anthropic 后出现该协议的地址示例，不要求先展开 `Chrome Provider 高级设置`。

- [ ] **Step 2: 跑测试，确认失败**
- [ ] **Step 3: 把协议选择移到表单第一节**

选择只改变可见字段和占位示例。保存字段仍写现有 provider profile，不新造配置结构。占位不要只剩 `api.deepseek.com`；三种协议各给自己的示例地址。

- [ ] **Step 4: 跑测试通过**

### Task 9: 整轮验证

- [ ] **Step 1: 扩展定向测试**

Run:

```bash
pnpm --filter @web-assist/extension exec vitest run \
  src/features/chat/ConversationPermission.test.tsx \
  src/features/agent/active-run.test.ts \
  src/features/agent/workflow.test.ts \
  src/app/PageAgentApp.test.tsx \
  src/features/sidepanel/SidePanelChat.test.tsx \
  src/features/settings/SettingsShell.test.tsx
```

Expected: PASS。`workflow.test.ts` 里 `fullAccessEnabled: false` 的断言没有被改掉。

- [ ] **Step 2: 官网**

跑 Task 6 用过的 website 验证。再在浏览器走中文首页、英文首页、安装页、条款、390px。

- [ ] **Step 3: 扩展手工路径**

空配置：FAB 和侧栏都先见「连接模型」。配好模型后，页面与侧栏选中同一条会话。切 mini 时能看见「所有网页」。审批主句没有 `PAGE_COMMIT`。一级导航没有「源码」。

- [ ] **Step 4: 记录未做项**

产品 A 断线前提到、本计划不实施的四条：Chrome 权限警告预告、旧页面与内部页文案、菜单可访问名重复、DeepSeek 占位是否像广告。Task 8 已处理占位的协议问题；另外三条写进 PR 说明，不混进本轮 diff。

## Self-review

- 用户、技术、产品三份 P0 都有任务：权限词 Task 1，连接引导 Task 2，当前会话 Task 3，获客文案 Task 6。
- 交叉审否掉的项没有进实现：不放宽完全访问，不把 Mini 当死路，不把搜索文案当矛盾，不拆文件。
- 计划不含 TBD。Task 3 的浏览器步骤明确是手测。
- 产品 A 没有成稿。其断线前笔记只进入 Task 9 的未做项。
