# 0.86.3 收尾截图

本轮主 Agent 已逐张查看以下 8 张原图：特殊页面下标签未逐字换行，窄屏输入区完整可见；普通页面空闲态无新增错位。图片来自同一 development 构建，详情见 [evidence.json](evidence.json)。这是隔离 Chromium 加载真实 MV3 扩展与本地 fixture 的验证，不代表用户登录态或生产发布。

| 场景 | 浅色 | 深色 |
| --- | --- | --- |
| body transform/filter/contain，1280px | [原图](screenshots/body-style-light-1280.png) | [原图](screenshots/body-style-dark-1280.png) |
| body transform/filter/contain，360px | [原图](screenshots/body-style-light-360.png) | [原图](screenshots/body-style-dark-360.png) |
| 普通页空闲，360px | [原图](screenshots/page-idle-light-360.png) | [原图](screenshots/page-idle-dark-360.png) |
| 普通页空闲，800px | [原图](screenshots/page-idle-light-800.png) | [原图](screenshots/page-idle-dark-800.png) |
