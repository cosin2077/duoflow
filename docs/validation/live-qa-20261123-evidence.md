# 实机验收证据索引（2026-11-23）

原始证据保留在 `/tmp/wa-live-20261123/`（172 张截图 / 19MB + 11 组运行报告），未入库。本文件是定位索引；截图按 `.gitignore` 惯例不进仓库。

## 目录

```
/tmp/wa-live-20261123/
├── shots/                    # 172 张截图
├── runs/<site>/report.json   # 11 组：状态、耗时、usage、工具调用、最终答案、时间线
├── observations.jsonl        # 逐条发现（category / severity / message / detail）
├── console-log.jsonl         # 浏览器控制台与页面错误
├── driver.log                # 驱动全过程日志（含每步耗时）
├── ext-id.txt                # 扩展 ID cabddeonkaifnggblignemmdbgcddnbb
└── profile/                  # 独立 Chrome profile（含 IndexedDB 会话证据）
```

## 缺陷 → 证据对照

| 编号 | 缺陷 | 截图 / 文件 |
| --- | --- | --- |
| H1 | `input_text` 对 time 输入静默失败 | `shots/httpbin-99-final.png`、`shots/httpbin-page-now.png`、`runs/httpbin/report.json` |
| H2 | `get_page_text` selector 被忽略 | `shots/mdn-run-57s.png`、`runs/mdn/report.json` |
| H3 | `file_system` search 无 fileRef | `runs/mdn/report.json` 的 `file_system failed` 序列 |
| H4 | 瞬时网络错误终结 Run | `runs/saucedemo-long/report.json`（首次运行 failed 版本见 driver.log 04:18） |
| H5 | 重启后失效审批卡 | `shots/screen-fab-click.png` |
| H6 | 无可见焦点 | `shots/a11y-focus.png`、`a11y-check.js` 输出 |
| M3 | 内部 JSON 渲染成用户消息 | `shots/pfill-11-submitted.png` |
| M4 | 审批提示只有计数 | `shots/fab-badge-state.png` |
| L2 | tooltip 遮挡抽屉按钮 | `shots/sweep-02-history.png` |
| L3 | 流式未闭合 Markdown | `shots/github-long-run-73s.png` |
| L1 | 中英混排 | `shots/sweep-02-history.png`（中文）对比 `shots/sweep-00-empty.png`（英文） |

## 正向证据

| 结论 | 截图 |
| --- | --- |
| 受保护密码直填成功（页面 password 长度 12） | `shots/pfill-11-submitted.png`、`shots/saucedemo-long-password-1.png` |
| 审批卡批准后恢复运行 | `shots/httpbin-before-approve.png` → `shots/httpbin-after-approve.png` |
| 电商全流程（登录/排序/加购/购物车 1 件 $7.99） | `shots/saucedemo-long-page-73s.png`、`shots/saucedemo-long-99-page-final.png` |
| 划词工具栏 5 入口 | `shots/selection-wikipedia.png` |
| 320px 窄屏无溢出 | `shots/resp-320-empty.png`、`shots/resp-320-longtoken.png` |
| Options 分区与模型设置 | `shots/sweep-11-options-root.png`、`shots/options-models-api.png` |
