# 当前验证记录

2026-10-09。本轮固定上游 **73c23e348706d361752fb4f78662b243a9530e74，Client 0.78.16 / Server 0.23.0**。功能提交为 `68b923d`、`2899012`、`b7e62ee`、`fda88ab`、`f7a1bca`、`6e6c29d`、`7c9c3fb`，均在main；本轮不push/deploy。旧证据已归档到[历史验证](docs/validation/history-20261004-08.md)，不能当作当前构建全量通过。

## 当前结论

已知结果核验、文件提交、录制和Drive逻辑缺陷已修复，核心实现与接线可运行、可供内部试用。完整上游区域行为仍待验收：Client40unreviewed/12mapped/1oracle/1native，Server36source/2native。mapped仅是源码/路径映射，不是行为等价。

Google/Drive按用户本轮要求只检查逻辑，未发起真实OAuth、访问用户Drive或修改用户文件。无需等待Google账号专项确认。其余真实用户Chrome/OOPIF、Linux/systemd/Bubblewrap及双向外部恢复未完成环境验收。

## 本地检查

执行环境：macOS、Node23.11.1、已安装/usr/local/bin/pnpm；所有测试使用本地数据或fixture，不输出真实凭据。

| 检查 | 结果与实际范围 |
| --- | --- |
| Typecheck | 六包通过；最后Drive读取屏障另跑extension tsc通过，无禁用规则 |
| Build | 正式MV3 0.78.16、Server0.23.0、Companion通过；扩展约6.30MB，既有chunk warning保留 |
| Biome | 全仓退出0，54 warnings/14 infos，主要是既有测试、CSS及字符串风格提示 |
| Extension全量 | 246文件、2,587项通过（6e6c29d功能）；随后7c9c3fb授权读取屏障及新增两案在Drive36项定向通过，不冒称再跑全量 |
| Contracts / Core | 64 / 282项通过；会话模型控制字符Schema重构后Contracts64与模型冻结2案补验通过 |
| Server / Companion / scripts | 219 / 26 / 45项通过；Server使用node --import tsx，含本机HTTP和临时目录；没有Linux实机验证 |
| upstream / surface / Server AST | 71工具、75行为文件、38Server源文件固定；36运行AST相同、2登记原生差异；surface一致 |
| source ledger progress | 39文件/92区域/80,039行范围及hash覆盖通过；严格完成仍有52区缺完整行为证据 |
| repository credential / diff | 通过；没有输出或持久化真实密钥 |

首轮扩展全量失败主要来自旧Oracle按行号切取新源码、旧SSE开关断言及JSDOM合成审批点击；按原固定Git对象保留历史对照，真实可信审批在既有MV3测试验收。Archive/Server config现改验有效请求录制设置，随后全量通过。首次Server脚本的内层pnpm尝试联网失败；改用已有tsx loader和已构建dist后219项通过，没有下载或更换依赖。

## 实际Chromium扩展验证

仓库Playwright runner、专属临时profile、显式加载实际MV3构建、本机HTTP/脚本化Provider；不是用户登录态。

- 新功能首轮20项：16通过，4失败是v3请求仍按全量正文断言及新Oracle GM_info/旧Server hash夹具。修正引用展开与GM_info后3项通过，最后固定元数据1项通过；不表述为一次20/20。
- `fda88ab`实际MV3最终关键8项全部通过：/model设置/刷新/清除、注解刷新/编辑/删除、Inline锚点继续/删除、模型假完成仍失败到页面证据通过、完整文件hash核验、Worker恢复后最新JSON/安全预览、v3原图字节去重、主请求失败与反思终态完整导出。
- 前一20项中的HTTP概要先于诊断正文、WS跨会话归属、SSE真实重连归属仍通过；后续仅Drive逻辑和格式修复，没有重跑所有浏览器用例。

## 真实Provider与Google逻辑

定位本机已有CLIProxyAPI配置，使用项目真实OpenAI-compatible Provider客户端调用 `https://cpa.example.test/v1`、模型gpt-6-luna。凭据仅从环境读取，正文录制开关保持用户手动控制。

| 小范围真实请求 | 结果 |
| --- | --- |
| SSE正文 | HTTP200、finish=completed、精确OK；usage输入11/输出5 |
| 无副作用工具规划 | HTTP200、finish=tool_calls、report_check(ok=true)匹配；usage输入61/输出18；未实际派发外部工具 |

此证据不覆盖长流、取消、限流、多模型或真实任务成功率。用户Chrome CUA最小预检仍是Kevin、tabs为空、`Codex auth token is unavailable`；这是桥接鉴权边界，未改账号/凭据或绕过。

Google公开[Drive v3 Discovery schema](https://www.googleapis.com/discovery/v1/apis/drive/v3/rest) revision20261005确认File无etag字段；AnySearch官方HTML提取失败后使用该公开一手schema，不访问用户Google资源。逻辑检查覆盖OAuth state/redirect与PKCE、刷新token保留、手动授权恢复、目录精确选择与重复文件拒绝、v3合法字段/HTTP ETag条件写入、缺ETag零写入、分页不完整/重复cursor拒绝、下载大小与取消、归档hash/文件ID和恢复、断开/换账号后的旧授权拒绝。36项Drive定向通过。

## 独立复核

两轴复核定位并修复：超时hash误判、旧核验覆盖、Run归属/回放历史、lease恢复与事务回滚不一致、命令晚回执清草稿、空闲窗口忽略会话模型、初始核验UI旧回执/条件丢失、v3外层凭据漏入定义、pack/unpack边界不一致、队列低估、离线缺段无告知、Drive字段/无条件覆盖及授权断开竞态。最后固定7c9c3fb Spec与Standards未发现新增确定阻断；不是52区完整行为通过。

## 保留边界与清理

TaskOutcome只核验声明条件，保留观察时刻和最近20次历史；研究交付仅结构证明，Skill guide-loaded仅加载证明。本地写入对账限FileSystem/create_file，任意网站/远程写入仍须独立验收器。录制等待辅助工作最多5秒后明确缺段；待写64/128MiB、展开256MiB预算不伪称完整。

专属profile/HTTP fixture由runner清理；真实Provider临时探针、日志、公开schema及本轮test-results在收尾删除。用户原有Chrome/profile/文件保留；当前仅main和主worktree。Google实测按用户要求暂缓，无权限问题待确认。
