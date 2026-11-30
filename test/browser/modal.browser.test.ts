import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { openPreview } from '../../src/index.js';
import type { ChangeDetail, PreviewHandle } from '../../src/index.js';
import { frame, nextLoad, sample } from './helpers.js';

const dialogOf = (handle: PreviewHandle): HTMLDialogElement =>
  handle.element.shadowRoot!.querySelector('dialog')!;

describe('openPreview modal', () => {
  let handle: PreviewHandle | null = null;

  afterEach(async () => {
    if (handle?.element.open) {
      handle.close();
      await handle.closed;
    }
    handle = null;
    document.body.replaceChildren();
  });

  it('opens a top-layer dialog, closes on Escape and restores focus', async () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open';
    document.body.append(opener);
    opener.focus();

    handle = openPreview(sample('sample.png'));
    await nextLoad(handle.element);
    await frame();

    const dialog = dialogOf(handle);
    expect(dialog.open).toBe(true);
    expect(dialog.matches(':modal')).toBe(true);
    expect(document.activeElement).not.toBe(opener);

    let closed = false;
    void handle.closed.then(() => (closed = true));
    await userEvent.keyboard('{Escape}');
    await handle.closed;

    expect(closed).toBe(true);
    expect(dialog.open).toBe(false);
    expect(handle.element.open).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('moves through a gallery with arrow keys and fires fp-change', async () => {
    const files = [sample('sample.png'), sample('sample.js'), sample('sample.md')];
    const changes: number[] = [];
    handle = openPreview(files, { onChange: (d: ChangeDetail) => changes.push(d.index) });
    await nextLoad(handle.element);
    await frame();

    let loaded = nextLoad(handle.element);
    await userEvent.keyboard('{ArrowRight}');
    await loaded;
    expect(handle.element.index).toBe(1);
    expect(handle.element.preview.source?.name).toBe('sample.js');

    loaded = nextLoad(handle.element);
    await userEvent.keyboard('{ArrowRight}');
    await loaded;
    expect(handle.element.index).toBe(2);

    await userEvent.keyboard('{ArrowRight}');
    expect(handle.element.index).toBe(2);

    loaded = nextLoad(handle.element);
    await userEvent.keyboard('{ArrowLeft}');
    await loaded;
    expect(handle.element.index).toBe(1);
    expect(changes).toEqual([1, 2, 1]);
  });
});
