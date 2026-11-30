import { afterEach, describe as group, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { blobReader, listZip, readEntry } from '../src/core/zip.js';
import type { ZipEntry } from '../src/core/zip.js';
import { openRangeReader, RangeUnavailable } from '../src/core/range.js';

const build = async (fill: (z: JSZip) => void, comment?: string): Promise<Blob> => {
  const zip = new JSZip();
  fill(zip);
  const buf = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    ...(comment ? { comment } : {}),
  });
  return new Blob([buf as BlobPart]);
};

/** Central directory only, with one ZIP64 entry. Local headers are never read. */
function zip64(name: string, size: bigint, compressed: bigint): Blob {
  const nameBytes = new TextEncoder().encode(name);
  const extraLen = 4 + 16;
  const cdLen = 46 + nameBytes.length + extraLen;
  const buf = new ArrayBuffer(cdLen + 56 + 20 + 22);
  const v = new DataView(buf);
  new Uint8Array(buf).set(nameBytes, 46);

  v.setUint32(0, 0x02014b50, true);
  v.setUint16(8, 0x0800, true);
  v.setUint32(20, 0xffffffff, true);
  v.setUint32(24, 0xffffffff, true);
  v.setUint16(28, nameBytes.length, true);
  v.setUint16(30, extraLen, true);
  const x = 46 + nameBytes.length;
  v.setUint16(x, 1, true);
  v.setUint16(x + 2, 16, true);
  v.setBigUint64(x + 4, size, true);
  v.setBigUint64(x + 12, compressed, true);

  const rec = cdLen;
  v.setUint32(rec, 0x06064b50, true);
  v.setBigUint64(rec + 32, 1n, true);
  v.setBigUint64(rec + 40, BigInt(cdLen), true);
  v.setBigUint64(rec + 48, 0n, true);

  const loc = rec + 56;
  v.setUint32(loc, 0x07064b50, true);
  v.setBigUint64(loc + 8, BigInt(rec), true);

  const end = loc + 20;
  v.setUint32(end, 0x06054b50, true);
  v.setUint16(end + 10, 0xffff, true);
  v.setUint32(end + 12, 0xffffffff, true);
  v.setUint32(end + 16, 0xffffffff, true);
  return new Blob([buf]);
}

group('listZip', () => {
  it('lists files with uncompressed sizes, and flags directories', async () => {
    const blob = await build((z) => {
      z.file('readme.txt', 'hello world');
      z.file('src/main.ts', 'x'.repeat(1000));
    });
    const entries = await listZip(blob);
    const byName = Object.fromEntries(entries.map((e) => [e.name, e]));
    expect(byName['readme.txt']?.size).toBe(11);
    expect(byName['src/main.ts']?.size).toBe(1000);
    expect(byName['src/main.ts']!.compressedSize).toBeLessThan(1000);
    expect(byName['src/']?.dir).toBe(true);
  });

  it('decodes UTF-8 names', async () => {
    const blob = await build((z) => z.file('résumé/日本語.txt', 'a'));
    expect((await listZip(blob)).map((e) => e.name)).toContain('résumé/日本語.txt');
  });

  it('finds the directory behind an archive comment', async () => {
    const blob = await build((z) => z.file('a.txt', 'a'), 'c'.repeat(5000));
    expect((await listZip(blob)).map((e) => e.name)).toEqual(['a.txt']);
  });

  it('reads ZIP64 sizes beyond 4 GiB', async () => {
    const [entry] = await listZip(zip64('huge.bin', 5_000_000_000n, 4_900_000_000n));
    expect(entry).toMatchObject({
      name: 'huge.bin',
      size: 5_000_000_000,
      compressedSize: 4_900_000_000,
      dir: false,
      offset: 0,
    });
  });

  it('rejects files that are not ZIP archives', async () => {
    await expect(listZip(new Blob(['just some text']))).rejects.toThrow(/Not a ZIP/);
  });

  it('rejects an archive whose directory points past the end', async () => {
    const bytes = new Uint8Array(await (await build((z) => z.file('a.txt', 'a'))).arrayBuffer());
    const cut = bytes.slice(40);
    await expect(listZip(new Blob([cut]))).rejects.toThrow();
  });
});

const enc = new TextEncoder();

/** A one-entry stored archive written by hand, for header shapes JSZip never emits. */
function handZip(opts: {
  data: Uint8Array;
  name?: string;
  prefix?: number;
  localExtra?: number;
  zip64Offset?: boolean;
}): Blob {
  const name = enc.encode(opts.name ?? 'a.bin');
  const prefix = opts.prefix ?? 0;
  const localExtra = opts.localExtra ?? 0;
  const centralExtra = opts.zip64Offset ? 12 : 0;
  const localLen = 30 + name.length + localExtra;
  const cdOffset = prefix + localLen + opts.data.length;
  const cdLen = 46 + name.length + centralExtra;
  const buf = new Uint8Array(cdOffset + cdLen + 22);
  const v = new DataView(buf.buffer);

  v.setUint32(prefix, 0x04034b50, true);
  v.setUint32(prefix + 18, opts.data.length, true);
  v.setUint32(prefix + 22, opts.data.length, true);
  v.setUint16(prefix + 26, name.length, true);
  v.setUint16(prefix + 28, localExtra, true);
  buf.set(name, prefix + 30);
  buf.fill(0xee, prefix + 30 + name.length, prefix + localLen);
  buf.set(opts.data, prefix + localLen);

  const c = cdOffset;
  v.setUint32(c, 0x02014b50, true);
  v.setUint32(c + 20, opts.data.length, true);
  v.setUint32(c + 24, opts.data.length, true);
  v.setUint16(c + 28, name.length, true);
  v.setUint16(c + 30, centralExtra, true);
  v.setUint32(c + 42, opts.zip64Offset ? 0xffffffff : prefix, true);
  buf.set(name, c + 46);
  if (opts.zip64Offset) {
    const x = c + 46 + name.length;
    v.setUint16(x, 1, true);
    v.setUint16(x + 2, 8, true);
    v.setBigUint64(x + 4, BigInt(prefix), true);
  }

  const e = c + cdLen;
  v.setUint32(e, 0x06054b50, true);
  v.setUint16(e + 8, 1, true);
  v.setUint16(e + 10, 1, true);
  v.setUint32(e + 12, cdLen, true);
  v.setUint32(e + 16, cdOffset, true);
  return new Blob([buf]);
}

const noise = (n: number): Uint8Array => {
  const out = new Uint8Array(n);
  let x = 12345;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
};

const entryNamed = async (blob: Blob, name: string): Promise<ZipEntry> => {
  const e = (await listZip(blob)).find((x) => x.name === name);
  if (!e) throw new Error(`missing ${name}`);
  return e;
};

group('readEntry', () => {
  it('reads stored and deflated entries back byte-identical', async () => {
    const bin = noise(5000);
    const text = 'lorem ipsum '.repeat(4000);
    const zip = new JSZip();
    zip.file('stored.bin', bin, { compression: 'STORE' });
    zip.file('dir/deflated.txt', text, { compression: 'DEFLATE' });
    const blob = new Blob([(await zip.generateAsync({ type: 'uint8array' })) as BlobPart]);

    const stored = await entryNamed(blob, 'stored.bin');
    const deflated = await entryNamed(blob, 'dir/deflated.txt');
    expect(stored.method).toBe(0);
    expect(deflated.method).toBe(8);
    expect(deflated.compressedSize).toBeLessThan(deflated.size);

    expect(await readEntry(blob, stored)).toEqual(bin);
    expect(new TextDecoder().decode(await readEntry(blob, deflated))).toBe(text);
  });

  it('rejects encrypted entries', async () => {
    const bytes = new Uint8Array(
      await (await build((z) => z.file('a.txt', 'secret'))).arrayBuffer(),
    );
    const v = new DataView(bytes.buffer);
    for (let i = 0; i + 4 <= bytes.length; i++) {
      if (v.getUint32(i, true) === 0x02014b50)
        v.setUint16(i + 8, v.getUint16(i + 8, true) | 1, true);
    }
    const blob = new Blob([bytes]);
    const entry = await entryNamed(blob, 'a.txt');
    expect(entry.encrypted).toBe(true);
    await expect(readEntry(blob, entry)).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      message: expect.stringMatching(/encrypted/),
    });
  });

  it('rejects unsupported compression methods', async () => {
    const blob = handZip({ data: enc.encode('x') });
    const [entry] = await listZip(blob);
    await expect(readEntry(blob, { ...entry!, method: 12 })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      message: expect.stringMatching(/unsupported method/),
    });
  });

  it('uses the local header extra length, not the central one', async () => {
    const data = enc.encode('payload after a long local extra');
    const blob = handZip({ data, prefix: 3, localExtra: 37 });
    const [entry] = await listZip(blob);
    expect(entry!.offset).toBe(3);
    expect(await readEntry(blob, entry!)).toEqual(data);
  });

  it('takes the local header offset from the ZIP64 extra field', async () => {
    const data = enc.encode('zip64 offset');
    const blob = handZip({ data, prefix: 11, zip64Offset: true });
    const [entry] = await listZip(blob);
    expect(entry!.offset).toBe(11);
    expect(await readEntry(blob, entry!)).toEqual(data);
  });

  it('rejects a damaged local header', async () => {
    const blob = handZip({ data: enc.encode('x'), prefix: 4 });
    const [entry] = await listZip(blob);
    await expect(readEntry(blob, { ...entry!, offset: 0 })).rejects.toMatchObject({
      code: 'DECODE',
    });
  });

  it('refuses entries whose declared size exceeds the limit', async () => {
    const blob = await build((z) => z.file('big.txt', 'a'.repeat(200_000)));
    const entry = await entryNamed(blob, 'big.txt');
    await expect(readEntry(blob, entry, { maxBytes: 100_000 })).rejects.toMatchObject({
      code: 'TOO_LARGE',
    });
  });

  it('stops inflating once output passes the limit, whatever the directory claims', async () => {
    const blob = await build((z) => z.file('bomb.txt', 'a'.repeat(2_000_000)));
    const entry = await entryNamed(blob, 'bomb.txt');
    expect(entry.compressedSize).toBeLessThan(20_000);
    await expect(
      readEntry(blob, { ...entry, size: 10 }, { maxBytes: 100_000 }),
    ).rejects.toMatchObject({ code: 'TOO_LARGE' });
  });
});

group('openRangeReader', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const serve = (bytes: Uint8Array, mode: 'range' | 'full' | 'no-header' = 'range') =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const range = new Headers(init?.headers).get('range') || '';
      if (mode === 'full') return new Response(bytes as BlobPart, { status: 200 });
      const m = /^bytes=(\d*)-(\d*)$/.exec(range)!;
      const start = m[1] ? Number(m[1]) : Math.max(0, bytes.length - Number(m[2]));
      const end = m[1] && m[2] ? Number(m[2]) + 1 : bytes.length;
      const headers: Record<string, string> =
        mode === 'range' ? { 'content-range': `bytes ${start}-${end - 1}/${bytes.length}` } : {};
      return new Response(bytes.slice(start, end) as BlobPart, { status: 206, headers });
    });

  const bigArchive = async (): Promise<Uint8Array> => {
    const zip = new JSZip();
    zip.file('first.bin', noise(150_000), { compression: 'STORE' });
    zip.file('notes/readme.txt', 'hello from a range', { compression: 'DEFLATE' });
    return zip.generateAsync({ type: 'uint8array' });
  };

  it('lists from the tail and reads only the ranges an entry needs', async () => {
    const bytes = await bigArchive();
    const spy = serve(bytes);
    const reader = await openRangeReader('https://example.com/a.zip', {
      headers: { Authorization: 'Bearer t' },
      credentials: 'include',
    });
    expect(reader.size).toBe(bytes.length);

    const entries = await listZip(reader);
    expect(spy).toHaveBeenCalledTimes(1);
    const init = spy.mock.calls[0]![1]!;
    expect(new Headers(init.headers).get('range')).toBe('bytes=-67584');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer t');
    expect(init.credentials).toBe('include');

    const notes = entries.find((e) => e.name === 'notes/readme.txt')!;
    expect(new TextDecoder().decode(await readEntry(reader, notes))).toBe('hello from a range');

    const first = entries.find((e) => e.name === 'first.bin')!;
    expect(await readEntry(reader, first)).toEqual(noise(150_000));
    const ranges = spy.mock.calls.map((c) => new Headers(c[1]!.headers).get('range'));
    expect(ranges.slice(1)).toEqual(['bytes=0-29', `bytes=39-${39 + 150_000 - 1}`]);
  });

  it('gives up when the server answers 200 with the whole file', async () => {
    serve(await bigArchive(), 'full');
    await expect(openRangeReader('https://example.com/a.zip')).rejects.toBeInstanceOf(
      RangeUnavailable,
    );
  });

  it('gives up when Content-Range is not exposed', async () => {
    serve(await bigArchive(), 'no-header');
    await expect(openRangeReader('https://example.com/a.zip')).rejects.toBeInstanceOf(
      RangeUnavailable,
    );
  });

  it('treats a failed request (CORS preflight) as unavailable', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(openRangeReader('https://example.com/a.zip')).rejects.toBeInstanceOf(
      RangeUnavailable,
    );
  });

  it('lets an abort through rather than falling back', async () => {
    const ac = new AbortController();
    ac.abort();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('aborted', 'AbortError'));
    await expect(
      openRangeReader('https://example.com/a.zip', { signal: ac.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('serves small files whole from the probe', async () => {
    const blob = await build((z) => z.file('a.txt', 'tiny'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const spy = serve(bytes);
    const reader = await openRangeReader('https://example.com/a.zip');
    const [entry] = await listZip(reader);
    expect(new TextDecoder().decode(await readEntry(reader, entry!))).toBe('tiny');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await readEntry(blobReader(blob), entry!)).toEqual(enc.encode('tiny'));
  });
});
