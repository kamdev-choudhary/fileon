/**
 * ZIP listing from the central directory alone. Reads only the tail of the
 * Blob, so a multi-GB local archive is never loaded into memory.
 */

export interface ZipEntry {
  name: string;
  size: number;
  compressedSize: number;
  dir: boolean;
}

const EOCD = 0x06054b50;
const EOCD64_LOCATOR = 0x07064b50;
const EOCD64 = 0x06064b50;
const CENTRAL_HEADER = 0x02014b50;
const MAX32 = 0xffffffff;

async function view(blob: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

export async function listZip(blob: Blob): Promise<ZipEntry[]> {
  // EOCD is 22 bytes plus a comment of up to 64 KiB, preceded by the ZIP64 locator.
  const tailStart = Math.max(0, blob.size - (22 + 0xffff + 20));
  const tail = await view(blob, tailStart, blob.size);

  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a ZIP archive.');

  let count = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOffset = tail.getUint32(eocd + 16, true);

  const loc = eocd - 20;
  if (loc >= 0 && tail.getUint32(loc, true) === EOCD64_LOCATOR) {
    const at = Number(tail.getBigUint64(loc + 8, true));
    const rec = await view(blob, at, at + 56);
    if (rec.byteLength < 56 || rec.getUint32(0, true) !== EOCD64) {
      throw new Error('Corrupt ZIP64 directory.');
    }
    count = Number(rec.getBigUint64(32, true));
    cdSize = Number(rec.getBigUint64(40, true));
    cdOffset = Number(rec.getBigUint64(48, true));
  }

  if (cdOffset + cdSize > blob.size) throw new Error('Truncated ZIP archive.');
  const cd = await view(blob, cdOffset, cdOffset + cdSize);
  const bytes = new Uint8Array(cd.buffer);
  const utf8 = new TextDecoder();
  const entries: ZipEntry[] = [];

  let p = 0;
  for (let i = 0; i < count && p + 46 <= cd.byteLength; i++) {
    if (cd.getUint32(p, true) !== CENTRAL_HEADER) throw new Error('Corrupt ZIP directory.');
    let compressedSize = cd.getUint32(p + 20, true);
    let size = cd.getUint32(p + 24, true);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    const nameStart = p + 46;
    const name = utf8.decode(bytes.subarray(nameStart, nameStart + nameLen));

    if (size === MAX32 || compressedSize === MAX32) {
      // ZIP64 extra field (id 1): only the oversized values are present, in this order.
      let q = nameStart + nameLen;
      const end = q + extraLen;
      while (q + 4 <= end) {
        const id = cd.getUint16(q, true);
        const len = cd.getUint16(q + 2, true);
        if (id === 1) {
          let r = q + 4;
          if (size === MAX32 && r + 8 <= end) {
            size = Number(cd.getBigUint64(r, true));
            r += 8;
          }
          if (compressedSize === MAX32 && r + 8 <= end) {
            compressedSize = Number(cd.getBigUint64(r, true));
          }
          break;
        }
        q += 4 + len;
      }
    }

    entries.push({ name, size, compressedSize, dir: name.endsWith('/') });
    p = nameStart + nameLen + extraLen + commentLen;
  }
  return entries;
}
