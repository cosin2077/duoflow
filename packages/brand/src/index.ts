/**
 * Single source of truth for the user-facing product name.
 *
 * Renaming the product means changing `PRODUCT_NAME` below and rebuilding. Everything that
 * renders the name in the UI, the manifest, the website, or the model's system prompt derives
 * from it; nothing else in `src/` or `entrypoints/` should spell the name out on its own.
 *
 * Deliberately NOT derived from `PRODUCT_NAME` (DO NOT rename after public release without a
 * dedicated migration, because renaming them would destroy user data or break wire contracts):
 *
 * - Dexie database name and `chrome.storage` keys (`duoflow`, `duoflow:shared-store`, `duoflow.*`)
 * - runtime message channels (`duoflow.*`) and Native Messaging Host (`com.duoflow.companion`)
 * - Server default API mount (`/duoflow/api`), Prometheus metrics, and `WA_*` env prefixes
 * - the `--wa-*` CSS custom properties and `wa-*` class names (kept as a compact internal styling prefix)
 * - workspace package names (`@duoflow/*`)
 *
 * The five static entrypoint `<title>` elements and `apps/website/src/legal/terms.html` are
 * plain HTML read outside the bundler; they are the remaining manual spots on a rename.
 */
export const PRODUCT_NAME = "DuoFlow";

/** Manifest `short_name`; kept separate so a shorter store label is a one-line change. */
export const PRODUCT_NAME_SHORT: string = PRODUCT_NAME;

/** Manifest `description`. */
export const PRODUCT_DESCRIPTION = "Human + AI browser workflow duo. Native Chrome MV3 agent.";

/**
 * The product name with an optional Chinese suffix: `product(" 设置")` → "DuoFlow 设置".
 * Used for labels, titles and aria names that combine the brand with a surface name.
 */
export function product(suffix = ""): string {
  return `${PRODUCT_NAME}${suffix}`;
}

/**
 * "打开 DuoFlow", plus an optional trailing detail: `openProduct("，就绪")`.
 * This phrasing repeats across context menus, the launcher and their tests.
 */
export function openProduct(detail = ""): string {
  return `打开 ${PRODUCT_NAME}${detail}`;
}
