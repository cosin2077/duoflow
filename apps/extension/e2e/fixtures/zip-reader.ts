import { inflateRawSync } from "node:zlib";
export function readZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  if (view.getUint32(end, true) !== 0x06054b50) throw new Error("ZIP end missing");
  let offset = view.getUint32(end + 16, true);
  const count = view.getUint16(end + 10, true);
  const files = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) throw new Error("ZIP directory invalid");
    const method = view.getUint16(offset + 10, true),
      compressed = view.getUint32(offset + 20, true),
      raw = view.getUint32(offset + 24, true),
      nameLength = view.getUint16(offset + 28, true),
      extra = view.getUint16(offset + 30, true),
      comment = view.getUint16(offset + 32, true),
      local = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    if (files.has(name)) throw new Error("Duplicate ZIP path");
    const begin = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const content = bytes.subarray(begin, begin + compressed);
    const decoded = method === 8 ? new Uint8Array(inflateRawSync(content)) : content.slice();
    if (decoded.length !== raw) throw new Error("ZIP length invalid");
    files.set(name, decoded);
    offset += 46 + nameLength + extra + comment;
  }
  return files;
}
