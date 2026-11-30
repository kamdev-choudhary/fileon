import { describe, expect, it } from 'vitest';
import { findInRuns, indexRuns, normalizeQuery, segmentsByRun } from '../src/viewers/pdf-find.js';

describe('normalizeQuery', () => {
  it('lower-cases, trims and collapses whitespace', () => {
    expect(normalizeQuery('  Page\t\n  ONE ')).toBe('page one');
    expect(normalizeQuery('   ')).toBe('');
  });
});

describe('indexRuns', () => {
  it('joins runs, turning line ends into single spaces', () => {
    const idx = indexRuns([{ str: 'Page one', hasEOL: true }, { str: '  Rendered' }]);
    expect(idx.text).toBe('page one rendered');
    expect(idx.map[8]).toEqual({ run: 0, offset: 8 });
    expect(idx.map[9]).toEqual({ run: 1, offset: 2 });
  });

  it('maps lengthened lower-case units back to their source char', () => {
    const idx = indexRuns([{ str: 'İx' }]);
    expect(idx.text.length).toBe(3);
    expect(idx.map[1]).toEqual({ run: 0, offset: 0 });
    expect(idx.map[2]).toEqual({ run: 0, offset: 1 });
  });
});

describe('findInRuns', () => {
  const runs = [{ str: 'Page one', hasEOL: true }, { str: 'Rendered by pdf.js, PAGE' }];
  const idx = indexRuns(runs);

  it('finds case-insensitive, non-overlapping matches in order', () => {
    const m = findInRuns(idx, 'page');
    expect(m).toEqual([
      { start: { run: 0, offset: 0 }, end: { run: 0, offset: 4 } },
      { start: { run: 1, offset: 20 }, end: { run: 1, offset: 24 } },
    ]);
    expect(findInRuns(indexRuns([{ str: 'aaaa' }]), 'aa')).toHaveLength(2);
  });

  it('matches across runs and line breaks', () => {
    expect(findInRuns(idx, 'one rendered')).toEqual([
      { start: { run: 0, offset: 5 }, end: { run: 1, offset: 8 } },
    ]);
  });

  it('returns nothing for an empty query', () => {
    expect(findInRuns(idx, '')).toEqual([]);
  });
});

describe('segmentsByRun', () => {
  it('splits a multi-run match into per-run ranges', () => {
    const runs = ['Page one', 'x', 'Rendered'];
    const idx = indexRuns(runs.map((str) => ({ str })));
    const m = findInRuns(idx, 'onexrend');
    const segs = segmentsByRun(
      m,
      runs.map((s) => s.length),
    );
    expect([...segs]).toEqual([
      [0, [{ from: 5, to: 8, match: 0 }]],
      [1, [{ from: 0, to: 1, match: 0 }]],
      [2, [{ from: 0, to: 4, match: 0 }]],
    ]);
  });

  it('skips empty ranges', () => {
    const segs = segmentsByRun(
      [{ start: { run: 0, offset: 3 }, end: { run: 1, offset: 0 } }],
      [3, 2],
    );
    expect(segs.size).toBe(0);
  });
});
