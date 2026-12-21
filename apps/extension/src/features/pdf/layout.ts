// PDF.js emits drawing operations, which need not follow reading order.
interface Cell {
  x: number;
  end: number;
  y: number;
  size: number;
  text: string;
}
type Row = Cell[];

function lines(rows: Row[], body: number): string {
  let previous: Cell | undefined;
  return rows
    .map((row) => {
      const first = row[0];
      if (!first) return "";
      const gap = previous && previous.y - first.y > 1.9 * Math.max(first.size, previous.size);
      previous = first;
      const text = row
        .map((c) => c.text)
        .join(" | ")
        .replace(/^[•●▪◦·]\s*/u, "- ");
      const heading = row.length === 1 && first.size >= body * 1.22 && text.length < 100;
      return (gap ? "\n" : "") + (heading ? "## " : "") + text;
    })
    .join("\n");
}

function readingOrder(rows: Row[], body: number): string {
  // A repeated right-hand start after a wide gutter is evidence for a sidebar.
  // Keep multi-cell tables and date/value pairs in row order.
  const starts = new Map<number, number>();
  for (const row of rows) {
    const [left, right] = row;
    if (row.length !== 2 || !left || !right || right.x - left.end < 2 * body) continue;
    const key = Math.round(right.x / body);
    starts.set(key, (starts.get(key) ?? 0) + 1);
  }
  // Columns can have different baselines, with no row containing both parts.
  if (!starts.size) {
    const left = Math.min(...rows.slice(0, 200).map((r) => r[0]?.x ?? Infinity));
    for (const [first, ...rest] of rows) {
      if (!first || rest.length || first.x - left < 8 * body) continue;
      const key = Math.round(first.x / body);
      starts.set(key, (starts.get(key) ?? 0) + 1);
    }
  }
  const candidate = [...starts].sort((a, b) => b[1] - a[1])[0];
  if (!candidate || candidate[1] < 2) return lines(rows, body);
  const split = candidate[0] * body - body * 0.6;
  const blocks: string[] = [];
  let group: Row[] = [];
  function flush() {
    if (!group.length) return;
    const left = group.map((row) => row.filter((c) => c.x < split)).filter((row) => row.length);
    const right = group.map((row) => row.filter((c) => c.x >= split)).filter((row) => row.length);
    const paired = group.filter((r) => r.length === 2);
    const datePairs = paired.filter((r) =>
      r.some((c) => /^(?:19|20)\d\d|^\d{1,2}[./-]\d{2,4}/u.test(c.text)),
    ).length;
    const numericPairs = paired.filter((r) =>
      /^[-+￥$]?\d[\d,.%]*$/u.test(r[1]?.text ?? ""),
    ).length;
    if (
      numericPairs < Math.max(1, paired.length / 2) &&
      left.length >= 2 &&
      right.length >= 2 &&
      (paired.length < 2 || datePairs < paired.length / 2)
    ) {
      blocks.push(lines(left, body), lines(right, body));
    } else blocks.push(lines(group, body));
    group = [];
  }
  for (const row of rows) {
    const first = row[0];
    if (!first) continue;
    if (
      row.some((c) => c.x < split && c.end > split) ||
      (row.length === 1 && first.size > body * 1.6)
    ) {
      flush();
      blocks.push(lines([row], body));
    } else group.push(row);
  }
  flush();
  return blocks.join("\n\n");
}

export function layoutPage(items: readonly unknown[]): string | undefined {
  const cells: Cell[] = [];
  for (const value of items) {
    if (!value || typeof value !== "object") continue;
    const item = value as {
      str?: string;
      transform?: number[];
      width?: number;
      height?: number;
      dir?: string;
    };
    const text = item.str?.replaceAll("\0", "").normalize("NFC").trim();
    if (!text) continue;
    const [a, b, , , x, y] = item.transform ?? [];
    // Keep PDF.js source order for rotated, vertical and RTL writing.
    if (
      x === undefined ||
      y === undefined ||
      !a ||
      a < 0 ||
      Math.abs(b ?? 0) > 0.01 ||
      item.dir === "rtl" ||
      !item.width ||
      !item.height
    )
      return;
    cells.push({ x, y, end: x + item.width, size: item.height, text });
  }
  if (!cells.length) return "";
  const body = cells.map((c) => c.size).sort((a, b) => a - b)[Math.floor(cells.length / 2)] ?? 12;
  const rows: Row[] = [];
  for (const c of cells.sort((a, b) => b.y - a.y)) {
    const row = rows.at(-1);
    if (row?.[0] && row[0].y - c.y < body * 0.32) row.push(c);
    else rows.push([c]);
  }
  const merged = rows.map((row) => {
    const result: Row = [];
    for (const c of row.sort((a, b) => a.x - b.x)) {
      const last = result.at(-1);
      const gap = c.x - (last?.end ?? 0);
      if (!last || gap > body * 1.5) result.push(c);
      else {
        const cjk =
          /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(last.text) &&
          /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(c.text);
        last.text += (gap > body * 0.09 && !cjk ? " " : "") + c.text;
        last.end = Math.max(last.end, c.end);
      }
    }
    return result;
  });
  return readingOrder(merged, body);
}
