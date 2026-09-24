export interface AnnotationPage<T> {
  items: readonly T[];
  nextCursor: string | null;
}

export async function collectAllAnnotationPages<T>(
  readPage: (cursor?: string) => Promise<AnnotationPage<T>>,
): Promise<T[]> {
  const items: T[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  while (true) {
    const page = await readPage(cursor);
    items.push(...page.items);
    if (!page.nextCursor) return items;
    if (seenCursors.has(page.nextCursor)) {
      throw new Error("页面标注分页游标重复，已停止加载");
    }
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}
