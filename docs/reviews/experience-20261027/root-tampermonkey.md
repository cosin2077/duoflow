# 主会话油猴实安装补验

2026-10-27 UTC；主会话Codex，不归给六位独立角色。资源experience-root-tampermonkey，独立headless Chromium155、1365×900，未连接main/task。

## 实际完成
1. 通过Chrome Web Store官方更新端点下载未修改Tampermonkey5.5.1 CRX，SHA见tampermonkey-provenance.json；仅解压到本任务目录。启动参数加载官方扩展是安装辅助，不证明商店一键安装。
2. 实际chrome://extensions详情页面确认Tampermonkey5.5.1，正常点击Allow User Scripts开关至checked。截图tm-detail.png、allow.png。
3. 访问本任务.user.js地址，Tampermonkey真实ask.html安装确认显示web-assist v0.83.0、作者You、全站与file匹配范围。实际点Install后确认页关闭。截图snapshot-install.png。
4. 访问公开虚构书店页面，脚本真实运行：64px取景框FAB、操作指针与待机状态出现。正常点击FAB打开主对话，输入区、三个快捷项、附件/菜单/权限入口可见。截图practice.png、fab.png、setup-open.png。
5. 基于最新截图经真实鼠标点击打开权限四项菜单、更多菜单；更多包含文件工作区、压缩上下文、设置、切换到Mini HUD。截图setup-gear2.png、more.png。

## 未完成与边界
设置和Mini菜单的点击未获得可验证状态变化；没有配置模型、完成油猴首问、选区动作、脚本管理/备份/跨站验收，不把六位对Chrome扩展的成功计入油猴。未证明原生侧栏或系统窗口。普通DOM有旧隐藏控件，AX快照未含完整可见UI，locator初试失败；通过实际截图操作，不使用内部函数或存储注入。抓图初试遇后台页超时，切前台后恢复，这属驱动边界，不作产品故障。

官方包与脚本均未改源码/图标/版本；安装只在一次性profile，没有改用户持久浏览器。已停止浏览器PID560738并release登记，移除本任务profile，保留截图与操作驱动作证据。
