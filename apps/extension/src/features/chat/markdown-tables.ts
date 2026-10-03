/** Upstream accepts unescaped pipes inside table code spans; GFM needs them escaped. */
export function prepareMarkdownTables(markdown: string): string {
  const lines = markdown.split(/\r?\n/u);
  let fence: string | undefined;
  let table = false;
  return lines
    .map((line, index) => {
      const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
        table = false;
        return line;
      }
      if (fence) return line;
      const next = lines[index + 1] ?? "";
      const header =
        line.includes("|") && /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/u.test(next);
      if (header) table = true;
      else if (!line.trim() || !line.includes("|")) table = false;
      if (!table) return line;
      return line.replace(
        /(`+)(.*?)\1(?!`)/gu,
        (span: string, ticks: string, content: string) =>
          `${ticks}${content.replace(/(?<!\\)(?:\\\\)*\|/gu, (pipe) => `${pipe.slice(0, -1)}\\|`)}${ticks}`,
      );
    })
    .join("\n");
}
