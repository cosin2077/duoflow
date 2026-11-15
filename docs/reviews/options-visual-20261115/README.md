# Options 视觉调整

2026-11-15 使用隔离 Chromium 加载本地 production MV3 0.86.4 构建（候选 buildId `248cfe2f4e1f6ed6`）拍摄。截图展示 1280px 内容容器里的页首、侧栏导航、表单与状态层级；不代表用户持久 Chrome 已更新。

- [1920px 概览](options-wide-1920.png)
- [1920px 模型](options-model-1920.png)
- [400px 模型](options-model-400.png)
- [1920px 深色模型](options-model-dark-1920.png)

`e2e/options-layout.spec.ts` 7/7、`SettingsView.test.tsx` 78/78、Extension typecheck 和 production build 通过。宽屏卡片外框距离视口上下至少 20px；1024px 及以下沿用响应式布局。截图来自未配置真实 Provider 的测试 profile，未验证真实模型连接。
