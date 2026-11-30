/** Case-insensitive find over pdf.js text runs, mapped back to run offsets. */

export interface TextRun {
  str: string;
  hasEOL?: boolean;
}

export interface RunPos {
  run: number;
  offset: number;
}

/** `end` is exclusive. */
export interface RunMatch {
  start: RunPos;
  end: RunPos;
}

export interface RunIndex {
  text: string;
  /** Source position of each UTF-16 unit of `text`. */
  map: RunPos[];
}

export interface RunSegment {
  from: number;
  to: number;
  /** Index into the matches passed to {@link segmentsByRun}. */
  match: number;
}

const SPACE = /\s/;

/** Lower-cased text with whitespace runs (and line ends) collapsed to one space. */
export function indexRuns(runs: readonly TextRun[]): RunIndex {
  let text = '';
  const map: RunPos[] = [];
  const space = (run: number, offset: number) => {
    if (text && !text.endsWith(' ')) {
      text += ' ';
      map.push({ run, offset });
    }
  };
  runs.forEach(({ str, hasEOL }, run) => {
    for (let offset = 0; offset < str.length; offset++) {
      const c = str.charAt(offset);
      if (SPACE.test(c)) {
        space(run, offset);
        continue;
      }
      // Lower-casing can lengthen a char (e.g. "İ"); every unit maps to its source.
      for (const unit of c.toLowerCase().split('')) {
        text += unit;
        map.push({ run, offset });
      }
    }
    if (hasEOL) space(run, str.length);
  });
  return { text, map };
}

export function normalizeQuery(query: string): string {
  return indexRuns([{ str: query }]).text.trim();
}

/** Non-overlapping matches of an already-normalised query, in document order. */
export function findInRuns(index: RunIndex, query: string): RunMatch[] {
  const out: RunMatch[] = [];
  if (!query) return out;
  for (let i = index.text.indexOf(query); i >= 0; i = index.text.indexOf(query, i + query.length)) {
    const start = index.map[i];
    const last = index.map[i + query.length - 1];
    if (!start || !last) continue;
    out.push({ start, end: { run: last.run, offset: last.offset + 1 } });
  }
  return out;
}

/** Split matches into per-run [from, to) ranges for highlighting. */
export function segmentsByRun(
  matches: readonly RunMatch[],
  runLengths: readonly number[],
): Map<number, RunSegment[]> {
  const out = new Map<number, RunSegment[]>();
  matches.forEach(({ start, end }, match) => {
    for (let run = start.run; run <= end.run; run++) {
      const len = runLengths[run] ?? 0;
      const from = run === start.run ? start.offset : 0;
      const to = Math.min(len, run === end.run ? end.offset : len);
      if (to <= from) continue;
      const list = out.get(run) ?? [];
      list.push({ from, to, match });
      out.set(run, list);
    }
  });
  return out;
}
