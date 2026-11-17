# 双设置页参考稿重构（0.87.6）

使用隔离 Chromium profile 加载 Chrome MV3 构建，以本地模型服务夹具检验布局、导航和设置保存。`sidepanel.html` 在扩展标签页中打开；截图验证的是侧栏页面本身的样式，未替代原生 Chrome Side Panel 宿主验收。

- [独立 Options，1440px](options-agent-1440.png)、[390px](options-agent-390.png)、[390px 深色](options-agent-dark-390.png)：页面内容最大宽度 860px；安全模式选择卡与顶部状态栏。
- [侧栏模型，340px](sidepanel-model-340.png)、[侧栏安全，340px](sidepanel-agent-340.png)、[440px](sidepanel-agent-440.png)、[440px 深色](sidepanel-agent-dark-440.png)：紧凑标题、分类导航、自动保存提示与滚动表单。

设计稿中的域名信任/隔离规则和温度滑块当前没有对应的设置模型与执行接线；没有加入仅供展示的控件。现有模型、权限、扩展、任务、服务与备份仍可通过分类访问。

定向验证：`pnpm --filter @web-assist/extension exec playwright test e2e/options-reference-redesign.spec.ts`。
