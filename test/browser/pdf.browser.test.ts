import { afterEach, describe, expect, it, vi } from 'vitest';
import { openPreview } from '../../src/index.js';
import { $, $$, clickTool, frame, mount, nextLoad, sample } from './helpers.js';

const canvases = (host: Element): HTMLCanvasElement[] => $$(host, '.fp-pdf-canvas');

function inkedPixels(canvas: HTMLCanvasElement): number {
  const ctx = canvas.getContext('2d')!;
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let inked = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! > 0 && (data[i]! < 200 || data[i + 1]! < 200 || data[i + 2]! < 200)) inked++;
  }
  return inked;
}

describe('PDF viewer', () => {
  afterEach(() => document.body.replaceChildren());

  it('renders both pages to non-blank canvases and reports page 1 of 2', async () => {
    const el = await mount(sample('sample.pdf'));
    await vi.waitFor(() => expect(canvases(el)).toHaveLength(2), { timeout: 15_000 });
    for (const canvas of canvases(el)) {
      expect(canvas.width).toBeGreaterThan(0);
      expect(inkedPixels(canvas)).toBeGreaterThan(100);
    }
    const page = $<HTMLInputElement>(el, '.fp-pageinput').value;
    const total = $(el, '.fp-pageind').textContent?.trim();
    expect(`${page} ${total}`).toBe('1 / 2');
  });

  it('keeps the left edge of a zoomed page reachable by scrolling', async () => {
    const el = await mount(sample('sample.pdf'), { width: 500, height: 400 });
    const scroller = $(el, '.fp-pdf');
    for (let i = 0; i < 4; i++) clickTool(el, 'Zoom in');
    await frame();
    expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);

    scroller.scrollLeft = 0;
    await frame();
    const page = $(el, '.fp-pdf-page').getBoundingClientRect();
    expect(page.left).toBeGreaterThanOrEqual(scroller.getBoundingClientRect().left - 0.5);

    scroller.scrollLeft = scroller.scrollWidth;
    await frame();
    expect(page.width).toBeGreaterThan(scroller.clientWidth);
    expect($(el, '.fp-pdf-page').getBoundingClientRect().right).toBeLessThanOrEqual(
      scroller.getBoundingClientRect().right + 0.5,
    );
  });

  it('lets an inline scroller chain to the page but contains it in the modal', async () => {
    const el = await mount(sample('sample.pdf'));
    expect(getComputedStyle($(el, '.fp-pdf')).overscrollBehaviorY).toBe('auto');

    const handle = openPreview(sample('sample.pdf'));
    await nextLoad(handle.element);
    const inner = handle.element.preview;
    expect(getComputedStyle($(inner, '.fp-pdf')).overscrollBehaviorY).toBe('contain');
    handle.close();
    await handle.closed;
  });
});
