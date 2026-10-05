# 当前验证记录

2026-10-04，继续在 `feature/alignment-0758` 实施固定上游 `0.75.8 / 5605017`。使用专属Chromium profile加载实际MV3构建及本机HTTP fixture，不访问真实账号或生产服务。

**关键业务链已实施；完整对齐仍未闭环。** Client保持52 mapped、1 oracle-verified、1 native-upgrade-verified。上游工作区正在合并，有源码冲突且live版本0.76.0，不混入固定证据。

## 当前结果

| 检查 | 结果 | 证据范围 |
| --- | --- | --- |
| 全包Typecheck / Build | 通过 | Extension、Server、Companion；扩展0.75.8，约5.96MB；既有chunk warning保留 |
| Biome | 通过，38 warnings | 未关闭推荐规则；沿用精确vendor排除 |
| 全工作区测试 | 通过 | Extension 214文件/1,819项，Contracts64、Core189、Server217、Companion26、scripts44；合计2,359项 |
| Chromium | 97/97通过（正常模式，4.6分钟） | 八类独立任务、Worker/导航恢复、Hook/原件/设置/归档、固定上游严格视觉；前次失败修正后完整重跑 |
| 独立业务任务 | 八类实际扩展工具链已接线 | 长页、表单、原件上传/下载、跨源iframe、跨Tab、提交后504核对、接管继续；脚本化Provider不能证明真实模型成功率 |
| 一次写入恢复 | 连续3次通过 | 实际保存后504；导航独立状态页，最多3次只读重试；writeCount=1；Worker重启后不重放 |
| 严格视觉 | 全部既有严格视觉用例通过 | 保留原几何/像素阈值；完成态先校验耗时格式再固定值，整数截图原点；实际浮窗位置由独立空态测试验收，指针另有测试 |
| 两轴复核 | 已确认问题闭环 | stat/path、reasoning-only、monitor事务导航/恢复安全、iframe/DOM、导航后旧target、504验收失真 |
| 固定upstream/index/server-parity | 通过 | Git5605017；65工具/73行为文件；Server36AST相同、2原生差异 |
| source-ledger progress | 通过 | 39文件、92区域、81,798行范围覆盖；Client52mapped保持 |
| 严格source-ledger | 失败，52mapped | 局部Oracle与单测总数不代替完整区域行为差分 |
| live upstream | 失败，0.76.0漂移且冲突 | 上游已有50e2f38后续提交；未修改该工作区 |
| audit:repo / diff check | 通过 | 既有凭据模式检查与patch检查 |

## 实现与修复

- `monitor`复用runtimeTasks、Chrome alarms和DocumentRegistry；持久基线/CAS/命中证据/一次通知；Worker重启继续，归档恢复暂停，终态不能由旧scheduler重启。
- 主Agent输出长度最多两次临时恢复，覆盖纯工具JSON与reasoning-only；计入轮次，steer/queue优先；截断参数不派发，子Agent关闭恢复，真实流异常不重放。
- 不可变fileRef原件完整字节/hash、原引用展示、FileSystem上传、JSON/JSONL验证；Hook及特权工具readBytes/stat/path的会话/origin/document/lease、分块/配额和撤权边界。
- `analyze_image`及截图主模型内联/辅助视觉选择，要求完整输出；Provider busy与会话执行记录分组。
- 普通控件值读取、敏感拒读；iframe结构化动作标synthetic/untrusted，坐标CDP不下放；快照/正文等待解析，10秒上限和销毁取消；导航后审批/派发刷新持久Run目标。
- 设置间距/字号/按钮/图标及聚焦竞态；JSON ok:false保留失败回执；RPC只保留枚举错误码/retryable/固定文案，丢弃原始message/details。

## 复现

源码Oracle读sibling Git固定5605017并禁用replace，缺输入时报错。

```bash
rtk proxy /usr/local/bin/pnpm --recursive --if-present run typecheck
rtk proxy /usr/local/bin/pnpm --recursive --if-present run build
rtk proxy /usr/local/bin/pnpm test
rtk proxy /usr/local/bin/pnpm check
rtk proxy /usr/local/bin/pnpm audit:repo
rtk proxy /usr/local/bin/pnpm audit:upstream
rtk proxy /usr/local/bin/pnpm audit:upstream:index
rtk proxy /usr/local/bin/pnpm audit:server-parity
rtk proxy /usr/local/bin/pnpm audit:source-ledger:progress
rtk proxy /usr/local/bin/pnpm audit:source-ledger
rtk proxy /usr/local/bin/pnpm audit:upstream:live
# apps/extension目录
rtk proxy /usr/local/bin/pnpm exec playwright test
```

## 验收边界

八类夹具使用服务器独立状态或随机下载字节hash，并检查reset；completed/模型文案不等于业务成功。504恢复用例不等于通用生产写入对账。

54区域所有行为/全UI逐分支差分、全部源码两轮逐行阅读、真实Provider/OAuth/Drive/生产Server/OOPIF/用户Chrome验收仍未完成。真实测试环境的账号、目标和数据范围已另询问。

本轮未fetch/push/deploy/publish，未修改上游；远端最新状态未确认。自动审批拒绝原样RPC错误传播，已完成只保留错误码的安全替代；后续审批配额故障阻止的文档更新已在恢复后继续。

## 本地交付

实现76f90d6、455acd9、2c34d2f已快进合入本地main。主目录从本机缓存安装锁定依赖，并通过全部包typecheck/build、Biome、固定upstream/Server AST审计与135项针对性测试。实际MV3产物为0.75.8，位于`apps/extension/.output/chrome-mv3`。既有kimi-features保留。

本轮alignment-0758工作区、已合并功能分支及229份临时日志/截图/trace已清理；主工作区保持干净，未关闭用户原有浏览器或修改上游冲突工作区。

主目录嵌套pnpm遇到`ERR_PNPM_PNPM_ENGINE_IDENTITY_UNVERIFIABLE`，签名校验无法联网；改用已安装`/usr/local/bin/pnpm`9.15.2直接递归执行完成复核，未禁用校验、未下载包管理器、未改packageManager或锁文件。

## 官网重做（2026-10-04）

新增 `apps/website`。范围是官网应用与未来 germany 替换准备；没有部署或修改生产配置，也没有将官网通过视为扩展全量对齐通过。

- 官网 TypeScript、针对性 Biome、完整 `website:release` 和仓库凭据审计通过。仓库 Biome 退出码 0，仍有原有扩展测试中的 38 条 warning；官网无诊断。
- 生成 8 个静态页面。正式服务验证 511 条断言通过，覆盖 7 个内容页、内部锚点、资源、旧法律 URL、HEAD/ETag、404/405、安全头、健康检查、分享图和 ZIP 字节/hash。
- Playwright CLI 使用本任务独立临时 profile、正常 Chrome 154.0.0.0。同一会话串行覆盖 7 个页面 × 320/390/768/1440 四种视口，共 28 组页面/溢出检查通过，无 pageerror。
- 浏览器实测：三场景切换、左右/Home/End 键、演示范围展开/收起和焦点保持；手机导航展开、Escape 关闭/焦点返回、选择锚点关闭；FAQ 原生互斥；复制拒绝后的手动操作提示。实际点击下载获得扩展 v0.75.8，SHA-256 与发布元数据一致。最终安装页控制台 0 error/0 warning。
- 官网开发命令启动成功，修改源文件后自动重新生成验证通过。官网正式服务在回环地址运行，CSP 下页面交互正常。扩展重新构建成功；本轮未重跑扩展全量测试。
- 已只读核对 germany 的 `web-assist-site.service`、`web-assist` 用户、8790 回环端口、旧 `/opt/web-assist-site` 目录和 Node 22.23.2。部署/回滚步骤及 drop-in 模板见 [官网 README](apps/website/README.md)。
- 交付包：`apps/website/release/web-assist-website-1.0.0.tar.gz`，附 `.sha256`；无需服务器安装 npm 依赖。中文首页、英文首页和手机预览保存在 `output/playwright/web-assist-home-*.png`，作为本轮交付素材保留。

边界：产品界面为明确标注的官网示意；复制成功依赖浏览器剪贴板权限，已验证拒绝路径；未安装扩展到用户 profile，未调用模型或 OAuth/Drive，未替换公网官网。旧英文服务条款正文保留，隐私页按当前扩展实现更新。实际部署时还需核验公网缓存、下载和独立 API 入口。

收尾：本轮隔离浏览器 `wa-website` 已关闭，4321/4322 服务已停止并核验无监听；移除生成临时页、旧站抓取副本、日志与重复下载，仅保留源码、正式构建、发布包和交付截图。用户原有 Chrome/profile 未关闭。
