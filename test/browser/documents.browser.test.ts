import { afterEach, describe, expect, it } from 'vitest';
import { $, $$, mount, sample } from './helpers.js';

describe('document viewers', () => {
  afterEach(() => document.body.replaceChildren());

  it('highlights source code and numbers every line', async () => {
    const text = await (await fetch(sample('sample.js'))).text();
    const el = await mount(sample('sample.js'));

    expect($$(el, '.fp-code [class^="hljs-"]').length).toBeGreaterThan(5);
    expect($(el, '.fp-code').textContent).toBe(text);
    const numbers = $$(el, '.fp-gutter > span').map((s) => s.textContent);
    expect(numbers).toHaveLength(text.split('\n').length);
    expect(numbers.at(-1)).toBe(String(text.split('\n').length));
  });

  it('renders a docx with headings and a table', async () => {
    const el = await mount(sample('sample.docx'));
    const headings = $$(el, '.fp-doc h1, .fp-doc h2').map((h) => h.textContent?.trim());
    expect(headings).toEqual(expect.arrayContaining(['Overview', 'Findings', 'Notes']));
    const table = $<HTMLTableElement>(el, '.fp-doc table');
    expect(table.rows.length).toBeGreaterThan(1);
    expect(table.getBoundingClientRect().height).toBeGreaterThan(0);
  });

  it('renders a csv as a grid with one row per record', async () => {
    const el = await mount(sample('sample.csv'));
    const grid = $<HTMLTableElement>(el, '.fp-grid');
    const rowHeads = [...grid.querySelectorAll('.fp-grid-rowhead')].map((n) => n.textContent);
    expect(rowHeads).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(grid.querySelectorAll('.fp-grid-colhead')).toHaveLength(6);
    expect(grid.textContent).toContain('Contains a comma, and "quotes"');
  });
});
