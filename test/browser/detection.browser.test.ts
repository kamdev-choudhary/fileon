import { afterEach, describe, expect, it } from 'vitest';
import type { FilePreviewElement } from '../../src/index.js';
import { $, mount, nextLoad, sample } from './helpers.js';

describe('detection and element attributes', () => {
  afterEach(() => document.body.replaceChildren());

  it('names the real type when the bytes overrule the file name', async () => {
    const blob = await (await fetch(sample('sample.png'))).blob();
    const el = await mount({ blob, name: 'actually-an-image.txt' });
    expect(el.source?.kind).toBe('image');
    expect($(el, '.fp-subtitle').textContent).toMatch(/^PNG, named \.txt · /);
    expect($(el, '.fp-image')).toBeTruthy();
  });

  it('keeps the plain subtitle when name and bytes agree', async () => {
    const el = await mount(sample('sample.png'));
    // Streamed straight into <img>, so the size may be unknown: "PNG" alone is fine.
    expect($(el, '.fp-subtitle').textContent).toMatch(/^PNG( · |$)/);
    expect($(el, '.fp-subtitle').textContent).not.toContain('named');
  });

  it('honours toolbar="false" written in the markup', async () => {
    const host = document.createElement('div');
    host.innerHTML = `<file-preview toolbar="false" style="display:block;height:300px" src="${sample('sample.png')}"></file-preview>`;
    const el = host.firstElementChild as FilePreviewElement;
    const loaded = nextLoad(el);
    document.body.append(host);
    await loaded;
    expect($(el, '.fp-toolbar').classList.contains('is-hidden')).toBe(true);
  });
});
