/**
 * ZIP reading over random access: the central directory from the tail, then
 * single entries on demand. Nothing outside those ranges is ever read, so a
 * multi-GB archive (local or served with HTTP Range support) stays cheap.
 */

import { PreviewError } from './errors.js';
import { formatBytes } from './mime.js';

export interface ZipEntry {
  name: string;
  size: number;
  compressedSize: number;
  dir: boolean;
  method: number;
  flags: number;
  encrypted: boolean;
  offset: number;
}

/** Byte-range access to a file. `read` returns `[start, end)`. */
export interface RandomAccess {
  size: number;
  read(start: number, end: number, signal?: AbortSignal): Promise<Uint8Array>;
}

export interface ReadEntryOptions {
  maxBytes?: number | undefined;
  signal?: AbortSignal | undefined;
}

const EOCD = 0x06054b50;
const EOCD64_LOCATOR = 0x07064b50;
const EOCD64 = 0x06064b50;
const CENTRAL_HEADER = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const MAX32 = 0xffffffff;

export function blobReader(blob: Blob): RandomAccess {
  return {
    size: blob.size,
    read: async (start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer()),
  };
}

const toReader = (input: Blob | RandomAccess): RandomAccess =>
  input instanceof Blob ? blobReader(input) : input;

async function view(
  r: RandomAccess,
  start: number,
  end: number,
  signal?: AbortSignal,
): Promise<DataView> {
  const bytes = await r.read(start, end, signal);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export async function listZip(input: Blob | RandomAccess): Promise<ZipEntry[]> {
  const r = toReader(input);
  // EOCD is 22 bytes plus a comment of up to 64 KiB, preceded by the ZIP64 locator.
  const tailStart = Math.max(0, r.size - (22 + 0xffff + 20));
  const tail = await view(r, tailStart, r.size);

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
    const rec = await view(r, at, Math.min(at + 56, r.size));
    if (rec.byteLength < 56 || rec.getUint32(0, true) !== EOCD64) {
      throw new Error('Corrupt ZIP64 directory.');
    }
    count = Number(rec.getBigUint64(32, true));
    cdSize = Number(rec.getBigUint64(40, true));
    cdOffset = Number(rec.getBigUint64(48, true));
  }

  if (cdOffset + cdSize > r.size) throw new Error('Truncated ZIP archive.');
  const cd =
    cdOffset >= tailStart
      ? new DataView(tail.buffer, tail.byteOffset + (cdOffset - tailStart), cdSize)
      : await view(r, cdOffset, cdOffset + cdSize);
  const bytes = new Uint8Array(cd.buffer, cd.byteOffset, cd.byteLength);
  const utf8 = new TextDecoder();
  const entries: ZipEntry[] = [];

  let p = 0;
  for (let i = 0; i < count && p + 46 <= cd.byteLength; i++) {
    if (cd.getUint32(p, true) !== CENTRAL_HEADER) throw new Error('Corrupt ZIP directory.');
    const flags = cd.getUint16(p + 8, true);
    const method = cd.getUint16(p + 10, true);
    let compressedSize = cd.getUint32(p + 20, true);
    let size = cd.getUint32(p + 24, true);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    let offset = cd.getUint32(p + 42, true);
    const nameStart = p + 46;
    const name = utf8.decode(bytes.subarray(nameStart, nameStart + nameLen));

    if (size === MAX32 || compressedSize === MAX32 || offset === MAX32) {
      // ZIP64 extra field (id 1): only the oversized values are present, in this order.
      let q = nameStart + nameLen;
      const end = q + extraLen;
      while (q + 4 <= end) {
        const id = cd.getUint16(q, true);
        const len = cd.getUint16(q + 2, true);
        if (id === 1) {
          let r64 = q + 4;
          const next = (): number => {
            const v = Number(cd.getBigUint64(r64, true));
            r64 += 8;
            return v;
          };
          if (size === MAX32 && r64 + 8 <= end) size = next();
          if (compressedSize === MAX32 && r64 + 8 <= end) compressedSize = next();
          if (offset === MAX32 && r64 + 8 <= end) offset = next();
          break;
        }
        q += 4 + len;
      }
    }

    entries.push({
      name,
      size,
      compressedSize,
      dir: name.endsWith('/'),
      method,
      flags,
      encrypted: (flags & 1) === 1,
      offset,
    });
    p = nameStart + nameLen + extraLen + commentLen;
  }
  return entries;
}

function tooLarge(limit: number): PreviewError {
  return new PreviewError('TOO_LARGE', 'This file is too large to preview.', {
    hint: `It expands to more than ${formatBytes(limit)}. Extract the archive to open it.`,
  });
}

async function inflate(
  data: Uint8Array,
  limit: number,
  signal: AbortSignal | undefined,
): Promise<Uint8Array> {
  const reader = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(data);
      c.close();
    },
  })
    .pipeThrough(new DecompressionStream('deflate-raw') as ReadableWritablePair<Uint8Array>)
    .getReader();

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw tooLarge(limit);
      chunks.push(value);
    }
  } catch (err) {
    reader.cancel().catch(() => {});
    if (err instanceof PreviewError || (err instanceof DOMException && err.name === 'AbortError'))
      throw err;
    throw new PreviewError('DECODE', 'This file in the archive is damaged.', { cause: err });
  }

  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** Extract one entry's bytes. Stored and deflated entries only. */
export async function readEntry(
  input: Blob | RandomAccess,
  entry: ZipEntry,
  opts: ReadEntryOptions = {},
): Promise<Uint8Array> {
  const r = toReader(input);
  const limit = opts.maxBytes ?? Infinity;

  if (entry.encrypted) {
    throw new PreviewError('UNSUPPORTED', 'This entry is encrypted.', {
      hint: 'Password-protected archive entries cannot be previewed. Extract it with the password.',
    });
  }
  if (entry.method !== 0 && entry.method !== 8) {
    throw new PreviewError('UNSUPPORTED', 'This entry is compressed with an unsupported method.', {
      hint: `Only stored and deflated entries can be previewed (this one uses method ${entry.method}).`,
    });
  }
  if (entry.size > limit || entry.compressedSize > limit) throw tooLarge(limit);

  const head = await view(r, entry.offset, Math.min(entry.offset + 30, r.size), opts.signal);
  if (head.byteLength < 30 || head.getUint32(0, true) !== LOCAL_HEADER) {
    throw new PreviewError('DECODE', 'This file in the archive is damaged.', {
      hint: 'Its local header is missing or corrupt.',
    });
  }
  const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const end = start + entry.compressedSize;
  if (end > r.size) {
    throw new PreviewError('DECODE', 'This file in the archive is damaged.', {
      hint: 'Its data runs past the end of the archive.',
    });
  }
  const data = await r.read(start, end, opts.signal);

  if (entry.method === 0) return data;
  return inflate(data, limit, opts.signal);
}
