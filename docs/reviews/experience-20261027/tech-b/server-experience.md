# tech-b 隔离 Server 实体验

2026-10-26 UTC，SERVER_GO 授权；GUI 始终 WAIT，未接管 task/main。对象为固定 90e03212c24ed8473284ec8c70b3d5bac3924851 的 apps/server，Server 自报 0.23.0。相邻独立 Server 未运行。

## 隔离与复现

git archive 固定提交 apps/server 到本目录 server；复制本机 pnpm 90 项依赖闭包到本目录 pnpm，不读取任何 .env/生产鉴权文件。所有运行文件归 coding。显式空 empty.env 与本任务 synthetic-auth.txt，env -i 仅传 HOME=/home/coding、PATH=/usr/bin:/bin、WA_HOST=127.0.0.1、WA_VPS_ENABLED=false。命令数组见 launch.json。独立数据在 data，监听 127.0.0.1:53707。无 LLM/Drive/OAuth 生产凭据，无 VPS 执行。

构建命令：runuser -u coding -- /usr/bin/env -i HOME=/home/coding PATH=/usr/bin:/bin /usr/bin/node <本目录>/server/node_modules/typescript/bin/tsc -p <本目录>/server/tsconfig.build.json。
退出 2：src/http/openapi.ts:31 FastifySchema 不识别 hide / FastifyInstance 不识别 swagger。TS 仍输出 JS，后续以此 JS 完成 HTTP 验证。隔离依赖复制过程也先遇到缺平台依赖，补齐 pnpm 闭包后消除；这些不能直接当作标准 pnpm install 安装失败的证据。源码没改，未运行仓库测试。干净完整安装的构建仍未验证。

初次后台 Popen 在工具单元结束后退出，后改为工具持久会话验证，最终归档回环由 archive-roundtrip.py 同进程监督并 finally 清理。此前失败属于测试进程生命周期，不是产品 bug。

## 第一轮：启动与接入

- /health/live 与 /health/ready 无鉴权均 200。
- /health、/openapi.json 无鉴权 401；错误合成 Bearer 401。
- 正确合成 Bearer /health 200；合成 Basic /health 200。
- 健康能力包括 fetch、fetch_batch、fs、tts、remote_control、archive_v5，不包含 VPS 或托管 Drive。
- OpenAPI 200（保存 openapi.json），/docs/ 200 返回 HTML。仅 HTTP 读取，未浏览器渲染文档。

## 第二轮：虚构文件

根据运行时 OpenAPI，POST /fs/write 写 tech-b/hello.txt，37 字节，200；POST /fs/read 读回逐字相同内容，200。不存在文件返回 400 FILE_READ_FAILED，中文错误明确。只读取测试自己的文件。

## 第三轮：Archive v5 与异常恢复

依据 OpenAPI data:string 首次尝试 base64，服务返回 400 ARCHIVE_CHUNK_HASH_MISMATCH；引用缺失块的快照 409 ARCHIVE_CHUNK_MISSING。随后改传原始 UTF-8 字符串，chunk 上传/读回均 200，合成快照创建/读回/删除均 200，删除后 404。初次 DELETE 携带 application/json 空 body 返回 400；去掉 Content-Type 后成功，属请求构造错误，不列产品 bug。

正向回环脚本与结果见 archive-roundtrip.py、archive-results.json；初始/异常响应见 http-results.json。此回环验证传输和 manifest 存取，不证明扩展备份 UI、真实站点内容恢复、加密、Drive 或 origin 覆盖完整。

## 产品链评价与候选改进

好处：可选 Server 不需真实密钥就可独立跑通；健康与业务鉴权分离，Basic/Bearer 都可接入；错误码和 requestId 有用；Archive 缺块明确拒绝，不保存坏引用。

P3 文档易用性候选：OpenAPI 的归档 data 字段只有 string，缺传输编码说明/示例，新集成者容易按常见二进制 API 误用 base64，得到 hash mismatch。可复现：对原文字节算 SHA-256，却把 base64 字符串放 data；实际 400。预期文档明确 data 是原字符串、hash 对 UTF-8 字节计算。建议补 description 与最小 curl 示例；低成本，验收以只读 OpenAPI 即可构造上传下载回环为准。这是 API 文档改善，不是归档完整性 bug。

构建错误不作为确认产品缺陷。2026-10-27 主会话在固定 90e0321、正常仓库依赖下独立复跑 `pnpm --filter @web-assist/server typecheck`，退出 0（约 1 秒）；该结论属于主会话证据，tech-b 未复跑，且不并入本角色的实测矩阵。据此将前述 tsc 错误归因于隔离副本的依赖复制/解析环境，保留该环境边界。

## 清理

已终止本任务两次启动的 node（持久会话 PID 27626 已 SIGTERM，归档脚本 finally terminate/wait）。cleanup.json 记录端口 connect_ex=111，回环端口已释放。合成数据与副本仅保留作证据，不保留服务。运行日志 archive-server.log / server-session.log；无生产服务被修改或重启。
