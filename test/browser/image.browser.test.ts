import { afterEach, describe, expect, it } from 'vitest';
import { $, clickTool, frame, mount, sample, zoomLabel } from './helpers.js';

describe('Image viewer', () => {
  afterEach(() => document.body.replaceChildren());

  it('fits a larger image inside the stage without overflow at scale 1', async () => {
    const el = await mount(sample('sample.png'), { width: 320, height: 220 });
    const viewport = $(el, '.fp-viewport--center');
    const img = $<HTMLImageElement>(el, '.fp-image');
    await frame();

    expect(img.naturalWidth).toBe(256);
    expect(zoomLabel(el)).toBe('100%');
    expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth);
    expect(viewport.scrollHeight).toBeLessThanOrEqual(viewport.clientHeight);

    const box = viewport.getBoundingClientRect();
    const r = img.getBoundingClientRect();
    expect(r.height).toBeLessThan(256);
    expect(r.left).toBeGreaterThanOrEqual(box.left - 0.5);
    expect(r.top).toBeGreaterThanOrEqual(box.top - 0.5);
    expect(r.right).toBeLessThanOrEqual(box.right + 0.5);
    expect(r.bottom).toBeLessThanOrEqual(box.bottom + 0.5);
    expect(viewport.classList.contains('is-zoomed')).toBe(false);
  });

  it('marks the viewport zoomed and updates the label on zoom in', async () => {
    const el = await mount(sample('sample.png'));
    const viewport = $(el, '.fp-viewport--center');
    clickTool(el, 'Zoom in');
    await frame();
    expect(viewport.classList.contains('is-zoomed')).toBe(true);
    expect(parseInt(zoomLabel(el), 10)).toBeGreaterThan(100);

    clickTool(el, 'Reset zoom');
    await frame();
    expect(viewport.classList.contains('is-zoomed')).toBe(false);
    expect(zoomLabel(el)).toBe('100%');
  });
});
