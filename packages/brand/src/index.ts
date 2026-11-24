/**
 * Single source of truth for the user-facing product name.
 *
 * Renaming the product means changing `PRODUCT_NAME` below and rebuilding. Everything that
 * renders the name in the UI, the manifest, the website, or the model's system prompt derives
 * from it; nothing else in `src/` or `entrypoints/` should spell the name out on its own.
 *
 * Deliberately NOT derived from `PRODUCT_NAME`, because renaming them would destroy user data
 * or break wire contracts:
 *
 * - Dexie database name and `chrome.storage` keys (`web-assist:shared-store`, `web-assist.*`)
 * - runtime message channels (`web-assist.shell.ask-ui`, `web-assist.settings.changed`, ...)
 * - the `--wa-*` CSS custom properties, `wa-*` class names and `wa_*` storage prefixes
 * - workspace package names (`@web-assist/*`) and the extension's unpacked directory name
 *   (no manifest `key`, so the unpacked extension ID is derived from that path)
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
 * The product name with an optional Chinese suffix: `product(" 设置")` → "Web Assist 设置".
 * Used for labels, titles and aria names that combine the brand with a surface name.
 */
export function product(suffix = ""): string {
  return `${PRODUCT_NAME}${suffix}`;
}

/**
 * "打开 Web Assist", plus an optional trailing detail: `openProduct("，就绪")`.
 * This phrasing repeats across context menus, the launcher and their tests.
 */
export function openProduct(detail = ""): string {
  return `打开 ${PRODUCT_NAME}${detail}`;
}
