# 官网与真实扩展对齐：三轮交叉评审

日期：2026-10-24。范围：`apps/website`，不修改扩展业务、不部署。

评审分工：product_parity（产品源码一致性）、site_experience（内容与体验）、interaction_quality（交互与可访问性）；主 Agent 统一实现及独占浏览器验证。各轮分别复审另外两个方向，避免仅验证自己的建议。

## 第一轮：纠正产品形态

三位评审共同确认旧官网常驻工作空间、富文本编辑器、资料数据库及 Kanban 均不对应当前扩展界面。依据：`PageAgentApp.tsx` 挂载的 `ChatShell`、`Composer.tsx`、`ConversationPermission.tsx`、`ApprovalPrompt.tsx`、`ConversationMenu.tsx` 和 `SidePanelApp.tsx` 的运行列表。

修复：演示改成示例网页旁的对话；场景选择放在产品外；加入预设指令、回复、草稿复制、示例清单及具体提交的批准/拒绝。权限名称对齐“只读 / 按需确认 / 自动执行”。移除模拟资料 CSV、富文本工具条和任务看板。采用当前扩展图标，首屏说明开发版、Chrome 138+、自备模型要求。

验证：网站类型检查与生产构建通过；managed-task 的 Chrome 154 实测中英文改写、批准、拒绝、重复发送后的状态均通过。这里只验证官网交互；产品一致性依据当前扩展源码，未运行真实模型任务。下载动作尚需第二轮继续核验（页面有提示，但 CDP 未捕获下载事件）。

## 第二轮

进行中。

## 第三轮

待执行。
