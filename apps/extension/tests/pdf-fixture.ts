/**
 * Generates a minimal spec-compliant single-page PDF containing the given ASCII text.
 * Used to exercise the real `pdfjs-dist` extractor without network access.
 */
export function buildMinimalPdfBytes(text: string, layout = false): Uint8Array {
  const escaped = text.replace(/([\\()])/gu, "\\$1");
  const contentStream = layout
    ? [
        "BT /F1 20 Tf 40 780 Td (Resume) Tj ET",
        "BT /F2 12 Tf 260 690 Td <4ea754c17ecf7406> Tj ET",
        "BT /F1 12 Tf 260 730 Td (Experience) Tj ET",
        "BT /F1 12 Tf 40 730 Td (Skills) Tj ET",
        "BT /F1 12 Tf 260 710 Td (Project Orion 2026) Tj ET",
        "BT /F1 12 Tf 40 710 Td (TypeScript) Tj ET",
      ].join("\n") + "\n"
    : `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`;
  const encoder = new TextEncoder();
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 6 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${encoder.encode(contentStream).byteLength} >>\nstream\n${contentStream}endstream\nendobj\n`,
  ];
  // 产品经理 encoded through a standard CMap, with no embedded ToUnicode.
  objects.push(
    "6 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /Heiti /Encoding /UniGB-UTF16-H /DescendantFonts [7 0 R] >>\nendobj\n",
    "7 0 obj\n<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Heiti /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 5 >> >>\nendobj\n",
  );
  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(encoder.encode(body).byteLength);
    body += obj;
  }
  const xrefStart = encoder.encode(body).byteLength;
  body += `xref\n0 ${objects.length + 1}\n`;
  body += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return encoder.encode(body);
}
