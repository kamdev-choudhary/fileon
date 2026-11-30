import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { openPreview } from '../../src/index.js';
import type { PreviewHandle } from '../../src/index.js';
import { $, $$, dragSelect, frame, mount, nextLoad, sample, selectedText } from './helpers.js';

async function open(file: string): Promise<PreviewHandle> {
  const handle = openPreview(sample(file));
  await nextLoad(handle.element);
  await frame();
  return handle;
}

/** Real pointer input at a point inside an element (shadow DOM included). */
async function clickAt(target: Element, x: number, y: number): Promise<void> {
  await userEvent.click(target, { position: { x, y } });
}

describe('modal chrome', () => {
  let handle: PreviewHandle | null = null;

  afterEach(async () => {
    if (handle?.element.open) {
      handle.close();
      await handle.closed;
    }
    handle = null;
    getSelection()?.removeAllRanges();
    document.body.replaceChildren();
  });

  it('puts Download in the bottom pill, not the top bar', async () => {
    handle = await open('sample.pdf');
    const preview = handle.element.preview;
    expect($$(preview, '.fp-controls button[aria-label="Download"]')).toHaveLength(1);
    expect($$(preview, '.fp-toolbar button[aria-label="Download"]')).toHaveLength(0);
    expect($(preview, '.fp-sep--actions').classList.contains('is-hidden')).toBe(false);
  });

  it('shows the pill for files with no page or zoom controls', async () => {
    handle = await open('sample.js');
    const preview = handle.element.preview;
    const pill = $(preview, '.fp-controls');
    expect(pill.classList.contains('is-hidden')).toBe(false);
    expect(pill.querySelector('button[aria-label="Download"]')).not.toBeNull();
    expect($(preview, '.fp-sep--actions').classList.contains('is-hidden')).toBe(true);
  });

  it('keeps Download in the toolbar when inline', async () => {
    const el = await mount(sample('sample.png'));
    expect($$(el, '.fp-toolbar button[aria-label="Download"]')).toHaveLength(1);
    expect($$(el, '.fp-controls button[aria-label="Download"]')).toHaveLength(0);
  });

  it('closes on a click on the empty canvas around an image', async () => {
    handle = await open('sample.png');
    const viewport = $(handle.element.preview, '.fp-viewport--center');
    await clickAt(viewport, 20, viewport.clientHeight / 2);
    await handle.closed;
    expect(handle.element.open).toBe(false);
  });

  it('stays open on a click on the image itself', async () => {
    handle = await open('sample.png');
    await clickAt($(handle.element.preview, '.fp-image'), 10, 10);
    await frame();
    expect(handle.element.open).toBe(true);
  });

  it('stays open when a drag ends on the canvas', async () => {
    handle = await open('sample.png');
    const viewport = $(handle.element.preview, '.fp-viewport--center');
    const r = viewport.getBoundingClientRect();
    await userEvent.dragAndDrop(viewport, viewport, {
      sourcePosition: { x: 20, y: r.height / 2 },
      targetPosition: { x: 200, y: r.height / 2 + 60 },
    });
    await frame();
    expect(handle.element.open).toBe(true);
  });

  it('stays open while text is selected', async () => {
    handle = await open('sample.pdf');
    const preview = handle.element.preview;
    await expect
      .poll(() => $$(preview, '.fp-pdf-text span').length, { timeout: 10_000 })
      .toBeGreaterThan(0);
    const firstPage = $(preview, '.fp-pdf-text');
    const spans = [...firstPage.querySelectorAll('span')].filter((n) => n.textContent?.trim());
    await dragSelect(spans[0]!, spans.at(-1)!);
    expect(selectedText(preview)).toContain('Page one');

    const scroller = $(preview, '.fp-pdf');
    await clickAt(scroller, 10, 40);
    await frame();
    expect(handle.element.open).toBe(true);
  });

  it('closes on the dark margin beside a PDF page, but not on the page', async () => {
    handle = await open('sample.pdf');
    const preview = handle.element.preview;
    const page = $(preview, '.fp-pdf-page');
    await clickAt(page, 30, 30);
    await frame();
    expect(handle.element.open).toBe(true);

    const scroller = $(preview, '.fp-pdf');
    const gap = page.getBoundingClientRect().left - scroller.getBoundingClientRect().left;
    expect(gap).toBeGreaterThan(20);
    await clickAt(scroller, gap / 2, 120);
    await handle.closed;
  });

  it('never closes from a click inside a file opened from a ZIP', async () => {
    handle = await open('sample.zip');
    const preview = handle.element.preview;
    $<HTMLButtonElement>(preview, 'button.fp-filerow[title="assets/logo.svg"]').click();
    await expect
      .poll(() => preview.shadowRoot!.querySelector('.fp-archive-entry file-preview'), {
        timeout: 10_000,
      })
      .not.toBeNull();
    const inner = preview.shadowRoot!.querySelector('.fp-archive-entry file-preview')!;
    await expect
      .poll(() => inner.shadowRoot?.querySelector('.fp-viewport--center') ?? null, {
        timeout: 10_000,
      })
      .not.toBeNull();
    await clickAt(inner.shadowRoot!.querySelector('.fp-viewport--center')!, 8, 8);
    await frame();
    expect(handle.element.open).toBe(true);
  });
});
