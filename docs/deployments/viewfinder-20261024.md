# 正确取景框 Logo 发布

> 历史发布记录：当前已是 1.3.2。用户随后要求彻底清除旧素材；本文提及的旧发布与旧 API 品牌备份已删除，回滚段落不再适用。当前产物与清理结果见[退休素材清理记录](../reviews/retired-branding-20261024.md)。

2026-10-24 **15:54 HKT（07:54 UTC）**，在用户已授权的品牌修复范围更新 <https://wa.example.test/>。此前 1.3.0 错用了旧机器人；本轮依据用户参考与 FAB idle SVG 重新生成，已确认蓝底、四白角和黄心。

| 项目 | 本次值 |
| --- | --- |
| 官网 / 扩展下载 | 1.3.1 / 0.81.1 |
| 生产 API 业务版本 | 保持 0.22.1 |
| 线上油猴 | 0.76.9 → 0.76.10，仅品牌补丁 |
| 源码油猴 | 0.81.1，相邻仓库提交 `47785dc` |
| 发布目录 | `/opt/web-assist-website/releases/1.3.1-20261024-fe19e8150f10` |
| 发布包 SHA-256 | `fe19e8150f1093cf15e6a6145c7a517193925a55420f13990d15e28625f74dad` |
| 扩展 ZIP SHA-256 | `243ded031ee03d883c986f4cdfd0a71e8476934ae2489af94965d32fbed7abbf` |
| 128px PNG SHA-256 | `e27db103b7a4119205c2d40e685b5b7d84538eeaa391a2f0b339939e6b186860` |
| 官网 / API 新 PID | `3043083` / `3043117` |
| 服务用户 | 原有 `web-assist` |

部署前 SSH 确认目标为 `germany-92-119-167-44`。候选先在回环 18790 验证，随后原子切换 `current`。API 仍从 `/opt/web-assist-server/source/dist/main.js` 启动，仅替换 1024px 源图、128px 图标、新增品牌 SVG 与油猴的图片/补丁版本。生产油猴与原文件去除两处 PNG 和两处版本字段后逐字节相同，避免把本地 0.81.1 的业务变更带上线。

由于 API 启动时将 PNG 读入内存常量，本轮同时按既有单元重启官网和 API，使文档图标刷新。没有覆盖业务 dist、模型/provider、OAuth、Drive、凭据或用户数据，也未更改 tunnel、服务用户或防火墙。

## 验证与证据

- 官网类型检查、扩展生产构建、下载打包、品牌重渲检查与针对性 Biome 通过。API OpenAPI 针对测试通过。
- 本地、生产候选和正式服务各通过 704 项检查，强制验收扩展 ZIP 和正确 Logo SHA。[正式检查](viewfinder-20261024/production-verification.json)。
- **21 个公网文件**与构建逐字节一致，覆盖所有页面、脚本/样式、SVG/PNG、favicon、分享图、字体、下载元数据与 ZIP。[资源检查](viewfinder-20261024/public-resources.json)。PNG 中央实际为 `[253,224,71,255]`；分享图新缓存键为 `d8c76c44f495`。
- 真实 Chrome 154、独立 managed-task：13 处品牌 IMG 均为新 SVG 且加载成功；三示例发送、批准/拒绝、390px 英文布局通过针对验证，公网 11 项断言，0 error / 0 warning。没有调用真实模型或执行网页任务。
- API 健康 200、两单元 active。独立导入生产 branding 模块、解码线上油猴两处 PNG，均匹配正确资源；API 业务版本 0.22.1 保持。此项是运行目录/新进程/模块验证，未访问凭据或验证已登录 API 文档 UI。[生产文件 SHA](viewfinder-20261024/api-branding-sha256.txt)。
- 候选进程已停止、18790 释放；managed-task 已释放并停止，用户原 managed-main 环境保留。

[公网桌面](viewfinder-20261024/desktop.png) · [公网 demo](viewfinder-20261024/demo.png) · [公网移动英文](viewfinder-20261024/mobile.png) · [三轮交叉复核](../reviews/viewfinder-logo-20261024.md)

## 回滚

原官网 `/opt/web-assist-website/releases/1.3.0-20261024-35793ad4e4db` 保留；备份目录 `/opt/web-assist-website/backups/1.3.1-20261024-fe19e8150f10` 为 0700，包含原 current、服务配置记录、旧 API 品牌资源与油猴、候选/正式验收和前后进程信息。

紧急回滚时先确认主机，将 current 原子切回 1.3.0，并从 `previous-api-branding.tar.gz` 恢复原图和油猴，只重启这两个现有单元，检查官网与 API 健康。无需恢复用户数据或凭据；回滚会恢复错误机器人，仅作运行故障应急。
