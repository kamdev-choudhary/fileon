import { describe as group, expect, it } from 'vitest';
import JSZip from 'jszip';
import { listZip } from '../src/core/zip.js';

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
    expect(entry).toEqual({
      name: 'huge.bin',
      size: 5_000_000_000,
      compressedSize: 4_900_000_000,
      dir: false,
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
