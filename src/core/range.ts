import type { RandomAccess } from './zip.js';

/** The server cannot (or may not) serve byte ranges; read the whole file instead. */
export class RangeUnavailable extends Error {
  override readonly name = 'RangeUnavailable';
}

export interface RangeReaderOptions {
  headers?: Record<string, string> | undefined;
  credentials?: RequestCredentials | undefined;
  signal?: AbortSignal | undefined;
  /** Bytes to read from the end when probing, cached for later reads. */
  tail?: number | undefined;
}

interface Chunk {
  start: number;
  total: number;
  bytes: Uint8Array;
}

const CONTENT_RANGE = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i;

async function fetchRange(
  url: string,
  range: string,
  opts: RangeReaderOptions,
  signal = opts.signal,
): Promise<Chunk> {
  let res: Response;
  try {
    res = await fetch(url, {
      signal,
      headers: { ...opts.headers, Range: range },
      credentials: opts.credentials ?? 'same-origin',
      mode: 'cors',
      redirect: 'follow',
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new RangeUnavailable('Range request failed.', { cause: err });
  }

  const match = CONTENT_RANGE.exec(res.headers.get('content-range') || '');
  if (res.status !== 206 || !match) {
    res.body?.cancel().catch(() => {});
    throw new RangeUnavailable(`Range not honoured (status ${res.status}).`);
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new RangeUnavailable('Range body could not be read.', { cause: err });
  }
  const start = Number(match[1]);
  if (bytes.byteLength !== Number(match[2]) - start + 1) {
    throw new RangeUnavailable('Range body length does not match Content-Range.');
  }
  return { start, total: Number(match[3]), bytes };
}

/**
 * Random access over HTTP Range requests. Probes with a suffix range so the
 * tail (where a ZIP keeps its directory) arrives with the first response.
 * Throws {@link RangeUnavailable} when the server does not cooperate.
 */
export async function openRangeReader(
  url: string,
  opts: RangeReaderOptions = {},
): Promise<RandomAccess> {
  const probe = await fetchRange(url, `bytes=-${opts.tail ?? 66 * 1024}`, opts);
  return {
    size: probe.total,
    async read(start, end, signal) {
      end = Math.min(end, probe.total);
      if (end <= start) return new Uint8Array(0);
      if (start >= probe.start && end <= probe.start + probe.bytes.byteLength) {
        return probe.bytes.subarray(start - probe.start, end - probe.start);
      }
      const got = await fetchRange(url, `bytes=${start}-${end - 1}`, opts, signal);
      if (got.start !== start || got.bytes.byteLength !== end - start) {
        throw new RangeUnavailable('The server returned a different range.');
      }
      return got.bytes;
    },
  };
}
