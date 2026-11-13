# 设置帮助浮层与搜索配置排版（2026-11-13）

对应提交：`33f1f6f`（`fix(settings): show contextual help on hover and repair search key layout`）
构建：版本 0.86.4，buildId `7cbae396a0e392b1`，sourceCommit `33f1f6f4d0c805bda27cc79b922b2aad7434fe95`，sourceDirty `false`（见 `build-info.json`）。

## 用户报告的问题

1. 侧栏设置里「搜索配置」的密钥输入框与后续说明文字重叠，反馈文本挤在同一行。
2. 设置页 summary 需要点击展开、展开后占据布局，用户希望改为 hover 显示说明浮层。

## 改动

- 说明型折叠项（字段帮助、Provider 诊断详情、轨迹存储/备份说明、搜索服务与密钥说明）改为共用 `SettingsHelp`：hover、键盘聚焦或点击打开，Esc 关闭，滚动设置区关闭；浮层渲染在同一 UI 根内并限制在视口内，不再改变表单高度。
- 真正包含配置控件的高级折叠区仍保持可展开，属于可编辑区域。
- 侧栏取消无样式的「搜索配置」折叠壳；AnySearch 密钥输入、已识别数量、测试按钮各占独立行，反馈文本从与 textarea 同行的 grid 位置移除。
- 设置搜索跳转优先聚焦真实输入控件，排除新增的帮助按钮。
- `settings-help.css` 经 `shared.css` 显式导入，options 与 side panel 两个 ShadowRoot surface 都能拿到样式。

## 验证

- 扩展 E2E `e2e/settings-help.spec.ts` 在干净构建产物（`.output/chrome-mv3`，0.86.4）上 2/2 通过；合并本轮相关 spec 后共 9/9 通过，覆盖侧栏 320/360/400/600px 深浅色、多密钥反馈与测试按钮不重叠、hover/focus/Esc、滚动关闭、键盘焦点保持，以及 options 帮助不改变输入框位置。
- 单元测试：Provider/Settings 相关 92 项通过，布局定向复跑 29 项通过。
- `scripts` 68 项通过；Extension typecheck 通过；Biome check 0 error（保留存量 warnings）。
- 证据截图取自上述干净构建的 Playwright 运行：侧栏 320/360/400/600px 深浅色帮助浮层、400px 无重叠的搜索配置、options 字段帮助。

## 证据边界

- 未在原生 Chrome 侧栏窗口手动复验，未调用真实外部搜索 API；搜索测试按钮的实际网络请求不在本轮范围内。
- `screens/` 与 `SHA256SUMS` 对应本次干净构建运行产物，未混入历史截图。

## 真实 Chrome 复验（2026-11-13 补充）

用系统自带 **Google Chrome 154.0.8037.97**（非 Chromium-for-testing）加载同一份 0.86.4 构建产物（`Extensions.loadUnpacked`，buildId `7cbae396a0e392b1`，sourceCommit `33f1f6f`），经真实 UI 路径（侧栏「更多对话操作 → 设置」）进入设置并操作联网搜索分组，量取真实布局：

| 视口宽 | 输入框底边到「已识别 N 个 Key」 | 反馈文字到「测试搜索」 | 右侧溢出 | 浮层可见/在视口内 | 打开浮层后分组高度变化 |
| --- | --- | --- | --- | --- | --- |
| 320px | 8px 间隙（无重叠） | 25px | 无（-39px） | 是 / 是 | 0px |
| 360px | 8px | 25px | 无 | 是 / 是 | 0px |
| 400px | 8px | 25px | 无 | 是 / 是 | 0px |
| 600px | 8px | 25px | 无 | 是 / 是 | 0px |

Esc 在每个宽度都能关闭浮层（4/4）。options 页 1280px 下悬停「Context 窗口说明」浮层可见，`main` 高度变化 0px，Esc 关闭。

真实外部请求验证：在 options 页填入一个不存在的测试 Key 点击「测试搜索」，浏览器实际发出 `POST https://api.anysearch.com/v1/search`，返回 **401**，界面显示「第 1 个 Key：Key 无效」，与源码把 401 归为无效 Key 的分支一致。这一步证明测试按钮确实打到真实外部端点且错误分类正确。

## 仍未验证

- 没有真实 AnySearch 凭据，因此 **200 成功路径与多 Key 限流轮换** 未在真实网络下验证；本机环境变量、`.bashrc`、`.secrets`、Chrome 配置与仓库内 LLM 配置文件均未找到 AnySearch Key。
- 未能在原生 Chrome 侧栏窗口内截图：Chrome 的 `sidePanel.open()` 只接受工具栏动作手势，本机自动化只能触达页面级输入；`--load-extension` 在 Chrome 154 已失效，走 CDP `Extensions.loadUnpacked` 安装后，合成快捷键与工具栏 AX 点击均未唤出原生侧栏。上述 320–600px 数据取自同一 `sidepanel.html` 在真实 Chrome 中的渲染，侧栏外框本身未参与验证。


