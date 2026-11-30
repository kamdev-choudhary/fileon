import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { openPreview } from '../../src/index.js';
import type { FilePreviewElement, PreviewHandle } from '../../src/index.js';
import {
  $,
  $$,
  clickTool,
  dragSelect,
  frame,
  mount,
  nextLoad,
  sample,
  selectedText,
} from './helpers.js';

const findCount = (host: Element): string => $(host, '.fp-find-count').textContent ?? '';
const findBar = (host: Element): HTMLElement => $(host, '.fp-find');

async function textLayers(host: FilePreviewElement, n: number): Promise<HTMLElement[]> {
  await expect
    .poll(() => $$(host, '.fp-pdf-text span').length, { timeout: 10_000 })
    .toBeGreaterThan(0);
  await expect
    .poll(() => $$(host, '.fp-pdf-text').length, { timeout: 10_000 })
    .toBeGreaterThanOrEqual(n);
  return $$<HTMLElement>(host, '.fp-pdf-text');
}

async function search(host: FilePreviewElement, query: string): Promise<void> {
  const input = $<HTMLInputElement>(host, '.fp-find-input');
  input.focus();
  input.select();
  await userEvent.keyboard(query);
}

describe('PDF text layer', () => {
  afterEach(() => document.body.replaceChildren());

  it('sits exactly over the canvas', async () => {
    const el = await mount(sample('sample.pdf'), { width: 900, height: 700 });
    const [layer] = await textLayers(el, 1);
    const canvas = $(el, '.fp-pdf-canvas');
    const a = layer!.getBoundingClientRect();
    const b = canvas.getBoundingClientRect();
    expect(Math.abs(a.left - b.left)).toBeLessThan(1.5);
    expect(Math.abs(a.top - b.top)).toBeLessThan(1.5);
    expect(Math.abs(a.width - b.width)).toBeLessThan(1.5);
    expect(Math.abs(a.height - b.height)).toBeLessThan(1.5);
  });

  it('lets the reader select text by dragging across it', async () => {
    const el = await mount(sample('sample.pdf'), { width: 900, height: 700 });
    const [layer] = await textLayers(el, 1);
    const spans = [...layer!.querySelectorAll('span')].filter((n) => n.textContent?.trim());
    await dragSelect(spans[0]!, spans.at(-1)!);
    const text = selectedText(el);
    expect(text).toContain('Page one');
    expect(text).toContain('Rendered by pdf.js');
  });
});

describe('PDF find', () => {
  let handle: PreviewHandle | null = null;

  afterEach(async () => {
    if (handle?.element.open) {
      handle.close();
      await handle.closed;
    }
    handle = null;
    document.body.replaceChildren();
  });

  it('opens with Ctrl+F, counts matches on every page and steps through them', async () => {
    const el = await mount(sample('sample.pdf'), { width: 900, height: 700 });
    await textLayers(el, 1);
    $<HTMLButtonElement>(el, 'button[aria-label="Find in document"]').focus();

    await userEvent.keyboard('{Control>}f{/Control}');
    expect(findBar(el).hidden).toBe(false);
    expect(el.shadowRoot!.activeElement).toBe($(el, '.fp-find-input'));

    await userEvent.keyboard('page');
    await expect.poll(() => findCount(el), { timeout: 10_000 }).toBe('1 of 4');
    await expect.poll(() => $$(el, '.fp-find-hit.is-current').length).toBe(1);
    expect($(el, '.fp-find-hit.is-current').textContent?.toLowerCase()).toBe('page');

    await userEvent.keyboard('{Enter}');
    expect(findCount(el)).toBe('2 of 4');
    await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
    expect(findCount(el)).toBe('1 of 4');
  });

  it('says when nothing matches', async () => {
    const el = await mount(sample('sample.pdf'), { width: 900, height: 700 });
    await textLayers(el, 1);
    clickTool(el, 'Find in document');
    await search(el, 'zebra crossing');
    await expect.poll(() => findCount(el), { timeout: 10_000 }).toBe('No results');
    expect($$(el, '.fp-find-hit')).toHaveLength(0);
  });

  it('finds text on a page that has not been rendered and brings it into view', async () => {
    const el = await mount(sample('sample.pdf'), { width: 420, height: 320 });
    await textLayers(el, 1);
    for (let i = 0; i < 4; i++) clickTool(el, 'Zoom in');
    await frame();

    const scroller = $(el, '.fp-pdf');
    const page2 = $(el, '.fp-pdf-page[data-page="2"]');
    expect(page2.getBoundingClientRect().top).toBeGreaterThan(
      scroller.getBoundingClientRect().bottom,
    );

    clickTool(el, 'Find in document');
    await search(el, 'two');
    await expect.poll(() => findCount(el), { timeout: 10_000 }).toBe('1 of 1');

    await expect
      .poll(() => page2.querySelector('.fp-find-hit.is-current') !== null, { timeout: 10_000 })
      .toBe(true);
    await expect
      .poll(
        () => {
          const hit = page2.querySelector('.fp-find-hit.is-current')!.getBoundingClientRect();
          const view = scroller.getBoundingClientRect();
          return (
            hit.top >= view.top &&
            hit.bottom <= view.bottom &&
            hit.left >= view.left &&
            hit.right <= view.right
          );
        },
        { timeout: 5_000 },
      )
      .toBe(true);
  });

  it('in the modal, Escape closes the find bar first and the modal second', async () => {
    handle = openPreview(sample('sample.pdf'));
    await nextLoad(handle.element);
    const preview = handle.element.preview;
    await textLayers(preview, 1);

    clickTool(preview, 'Find in document');
    await search(preview, 'page');
    await expect.poll(() => findCount(preview), { timeout: 10_000 }).toBe('1 of 4');

    await userEvent.keyboard('{Escape}');
    expect(findBar(preview).hidden).toBe(true);
    expect(handle.element.open).toBe(true);
    expect($$(preview, '.fp-find-hit')).toHaveLength(0);

    $<HTMLButtonElement>(preview, 'button[aria-label="Find in document"]').focus();
    await userEvent.keyboard('{Escape}');
    await handle.closed;
    expect(handle.element.open).toBe(false);
  });
});
