import type { PageTarget } from "@web-assist/contracts";

import type { PageCommand } from "../page-control/types";
import { normalizePageKey } from "./text-quote";

export type RemovedResearchAnchor = { id: string; pageKey: string };

type ClearReadingAidCommand = Extract<PageCommand, { type: "clearReadingAid" }>;
export type ClearReadingAidSender = (
  target: PageTarget,
  command: ClearReadingAidCommand,
) => Promise<unknown>;

/** Clear deleted conversation anchors from every registered page on the same origin. */
export async function clearRemovedResearchAnchors(
  anchors: readonly RemovedResearchAnchor[],
  targets: readonly PageTarget[],
  send: ClearReadingAidSender,
): Promise<void> {
  const idsByOrigin = new Map<string, string[]>();
  for (const anchor of anchors) {
    try {
      const origin = new URL(normalizePageKey(anchor.pageKey)).origin;
      const ids = idsByOrigin.get(origin) ?? [];
      ids.push(anchor.id);
      idsByOrigin.set(origin, ids);
    } catch {
      // A corrupt page key must not block cleanup for other anchors.
    }
  }

  const targetsByOrigin = new Map<string, PageTarget[]>();
  for (const target of targets) {
    if (!target.url) continue;
    try {
      const origin = new URL(normalizePageKey(target.url)).origin;
      const matches = targetsByOrigin.get(origin) ?? [];
      matches.push(target);
      targetsByOrigin.set(origin, matches);
    } catch {
      // Ignore stale or non-web document registrations.
    }
  }

  const notifications = [...idsByOrigin].flatMap(([origin, ids]) =>
    (targetsByOrigin.get(origin) ?? []).map(async (target) => {
      for (let index = 0; index < ids.length; index += 30) {
        await send(target, {
          type: "clearReadingAid",
          ids: ids.slice(index, index + 30),
        }).catch(() => undefined);
      }
    }),
  );
  await Promise.all(notifications);
}
