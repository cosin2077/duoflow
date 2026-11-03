# 广泛 e2e 的失败与复跑

首轮 201 项：169 通过、29 失败、3 跳过。非视觉失败单线程复跑 20 项：4 通过、16 失败。最终 R6/侧栏/R4C 9 项全部通过（包括编辑权交接时停止确认）。剩余 24 项仍失败或未复跑视觉对照；只对表中明确标注的 4 项完成基线复现，其余不宣称已排除本轮影响。未改快照、像素容差或放宽断言。

基线为当前 worktree 内 `git archive eb04ffc` 的临时副本，使用同一锁定依赖；只将临时测试 fixture 的扩展路径指向基线构建。未访问主工作目录。

| 文件 | 用例 | 收尾状态 | 基线复现 |
| --- | --- | --- | --- |
| alignment-0830.spec.ts | persists templates, opacity, and Mini HUD layout in an isolated extension | 复跑仍失败 | 是 |
| agent-evaluation.spec.ts | verifies iframe from independent fixture state after real Agent tools | 复跑仍失败 | 是 |
| agent-evaluation.spec.ts | verifies cross-tab from independent fixture state after real Agent tools | 通过 | 未验证 |
| callable-script.spec.ts | creates, reads and calls a saved function in one run with version-bound approvals | 复跑仍失败 | 是 |
| cdp.spec.ts | captures a full-page screenshot through the real CDP controller | 复跑仍失败 | 未验证 |
| console-history.spec.ts | retains page console history across actual Worker restarts and respects clear and navigation | 复跑仍失败 | 未验证 |
| console-history.spec.ts | captures all five levels and the exact 500-row MAIN-world history with the pinned diagnostic prefix | 复跑仍失败 | 未验证 |
| console-history.spec.ts | returns diagnostic-like page text after an empty first argument through the real console tool | 复跑仍失败 | 未验证 |
| conversation-manager-approval.spec.ts | expires SidePanel manager consent when its approving UI closes and keeps other tools separate | 复跑仍失败 | 未验证 |
| extension-management.spec.ts | isolates Tools, guides and Prompt through real approvals, reload and protected history | 复跑仍失败 | 未验证 |
| conversation-manager-approval.spec.ts | keeps managers separate and expires consent when Main switches away and back | 复跑仍失败 | 未验证 |
| manual-stop.spec.ts | stops a partially streamed answer without reporting a request failure in mini mode | 复跑仍失败 | 未验证 |
| memory-management.spec.ts | stale Memory drafts cannot revive another page's newer body and index | 复跑仍失败 | 未验证 |
| notifications.spec.ts | surfaces active, recovered, and failed runs through the action badge and Chrome notifications | 复跑仍失败 | 未验证 |
| page-shell.spec.ts | registers the toolbar action and opens the Side Panel on the conversation view | 复跑仍失败 | 未验证 |
| operation-pointer.spec.ts | keeps edge controls visible through resize and accepts a trusted pause | 通过 | 未验证 |
| page-ui-0810.spec.ts | dismisses this document without stopping its task, keeps SPA hidden and restores after reload | 通过 | 未验证 |
| research.spec.ts | retries grouped reading aids in order and continues after one provider failure | 复跑仍失败 | 未验证 |
| research.spec.ts | restores an unsent Inline question from its persisted page anchor after reload | 通过 | 未验证 |
| sidepanel-narrow.spec.ts | native extension page keeps header, attachments, settings and tasks inside five narrow widths | 通过 | 未验证 |
| visual-oracle.spec.ts | matches the upstream empty page Agent geometry and pixels | 未复跑，视觉断言失败 | 是 |
| visual-oracle.spec.ts | matches the upstream Settings shared structure before native upgrades | 未复跑，视觉断言失败 | 未验证 |
| visual-oracle.spec.ts | matches the upstream pending site-save scope before pinning a provider draft | 未复跑，视觉断言失败 | 未验证 |
| visual-oracle.spec.ts | matches the upstream completed conversation surface | 未复跑，视觉断言失败 | 未验证 |
| visual-oracle.spec.ts | matches the upstream completed tool-call conversation surface | 未复跑，视觉断言失败 | 未验证 |
| visual-oracle.spec.ts | matches the upstream in-flight streaming conversation surface | 未复跑，视觉断言失败 | 未验证 |
| visual-oracle.spec.ts | matches upstream critical surfaces in desktop-dark | 未复跑，视觉断言失败 | 未验证 |
| visual-oracle.spec.ts | matches upstream critical surfaces in mobile-light | 未复跑，视觉断言失败 | 未验证 |
| visual-oracle.spec.ts | matches upstream critical surfaces in mobile-dark | 未复跑，视觉断言失败 | 未验证 |

日志：`/tmp/r6ui-playwright-affected.log`、`/tmp/r6ui-playwright-retry.log`、`/tmp/r6ui-playwright-delivery.log`、`/tmp/r6ui-baseline-e2e.log`、`/tmp/r6ui-baseline-more.log`。首轮失败 trace 已在复跑时重写；当前复跑失败 trace 位于 `apps/extension/test-results/`，基线证据在 `/tmp/r6ui-baseline*-e2e/`。
