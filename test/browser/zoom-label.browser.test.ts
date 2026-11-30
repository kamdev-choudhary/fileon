import { afterEach, describe, expect, it } from 'vitest';
import { openPreview } from '../../src/index.js';
import type { PreviewHandle } from '../../src/index.js';
import { clickTool, mount, nextLoad, sample, zoomLabel } from './helpers.js';

const zoomPdfTo200 = (host: Element): void => {
  for (let i = 0; i < 10 && parseInt(zoomLabel(host), 10) < 200; i++) clickTool(host, 'Zoom in');
  expect(parseInt(zoomLabel(host), 10)).toBeGreaterThanOrEqual(200);
};

describe('zoom label', () => {
  let handle: PreviewHandle | null = null;

  afterEach(async () => {
    if (handle) {
      handle.close();
      await handle.closed;
      handle = null;
    }
    document.body.replaceChildren();
  });

  it('resets when an image replaces a zoomed PDF in one <file-preview>', async () => {
    const el = await mount(sample('sample.pdf'));
    zoomPdfTo200(el);

    const loaded = nextLoad(el);
    el.file = sample('sample.png');
    await loaded;
    expect(zoomLabel(el)).toBe('100%');
  });

  it('resets when a modal gallery moves from a zoomed PDF to an image', async () => {
    handle = openPreview([sample('sample.pdf'), sample('sample.png')]);
    await nextLoad(handle.element);
    const inner = handle.element.preview;
    zoomPdfTo200(inner);

    const loaded = nextLoad(handle.element);
    handle.go(1);
    await loaded;
    expect(zoomLabel(inner)).toBe('100%');
  });
});
