唯一品牌源是 `apps/extension/src/features/notifications/PageAgentFab.tsx` 的 idle SVG：蓝色渐变圆角底、四个白色取景角、中央黄点。本目录 SVG 是导出结果；修改源后运行 `pnpm branding:sync`，不要另选 PNG 或历史提交里的图片作为源。

`pnpm branding:check` 会从组件重渲所有当前图、归档脚本品牌与扩展 favicon 备用图，再运行 `branding:audit`。后者用已知退休资源的指纹检查文件、内嵌图和 ZIP/TAR 成员，不保留旧图片本体。归档检查需要 Python 3；依赖、Git 历史和凭据目录不在检查范围。

退休的机器人、W、紫色气泡/星芒素材及其旧成片、工程包、下载包和截图已清理。禁止恢复为素材、备用图或回滚包；复原功能代码时应继续保留当前取景框。历史操作文字和指纹只供追溯，不是素材源。
