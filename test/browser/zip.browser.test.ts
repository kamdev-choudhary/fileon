import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { openPreview } from '../../src/index.js';
import type { FilePreviewElement, PreviewHandle } from '../../src/index.js';
import { $, $$, mount, nextLoad, sample } from './helpers.js';

const row = (host: Element, path: string): HTMLButtonElement =>
  $<HTMLButtonElement>(host, `button.fp-filerow[title="${path}"]`);

const nested = (host: Element): FilePreviewElement | null =>
  host.shadowRoot!.querySelector<FilePreviewElement>('.fp-archive-entry file-preview');

async function openEntry(host: Element, path: string): Promise<FilePreviewElement> {
  row(host, path).click();
  await expect.poll(() => nested(host)?.source?.name ?? null, { timeout: 10_000 }).not.toBe(null);
  return nested(host)!;
}

/** Record every request for the archive and the Range header it carried. */
function spyOnArchiveFetches(): Array<string | null> {
  const seen: Array<string | null> = [];
  const real = window.fetch.bind(window);
  vi.spyOn(window, 'fetch').mockImplementation((input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('sample.zip')) {
      seen.push(new Headers(init?.headers).get('range'));
    }
    return real(input, init);
  });
  return seen;
}

describe('archive viewer', () => {
  let handle: PreviewHandle | null = null;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (handle?.element.open) {
      handle.close();
      await handle.closed;
    }
    handle = null;
    document.body.replaceChildren();
  });

  it('lists files as a tree of real buttons', async () => {
    const el = await mount(sample('sample.zip'), { width: 700, height: 500 });
    const files = $$<HTMLButtonElement>(el, 'button.fp-filerow:not(.fp-filerow--dir)');
    expect(files.map((b) => b.title).sort()).toEqual([
      'README.md',
      'assets/logo.svg',
      'package.json',
      'src/index.js',
      'src/utils/debounce.js',
    ]);
    const folders = $$<HTMLButtonElement>(el, 'button.fp-filerow--dir');
    expect(folders.length).toBeGreaterThanOrEqual(3);
    expect(folders.every((f) => f.getAttribute('aria-expanded') === 'true')).toBe(true);
    expect($(el, '.fp-notice').textContent).toMatch(/5 files/);
  });

  it('opens an entry in place, with a breadcrumb and no second toolbar', async () => {
    const el = await mount(sample('sample.zip'), { width: 700, height: 500 });
    const inner = await openEntry(el, 'src/utils/debounce.js');

    await expect
      .poll(() => inner.shadowRoot?.querySelector('.fp-code')?.textContent ?? '', {
        timeout: 10_000,
      })
      .toContain('export const noop');
    expect(inner.shadowRoot!.querySelectorAll('.hljs-keyword').length).toBeGreaterThan(0);
    expect($(el, '.fp-crumbs').textContent?.replace(/\s+/g, ' ')).toMatch(
      /sample\.zip.*src.*utils.*debounce\.js/,
    );
    expect(inner.shadowRoot!.querySelector('.fp-toolbar')!.classList.contains('is-hidden')).toBe(
      true,
    );
  });

  it('renders an SVG entry as an image', async () => {
    const el = await mount(sample('sample.zip'), { width: 700, height: 500 });
    const inner = await openEntry(el, 'assets/logo.svg');
    await expect
      .poll(
        () => inner.shadowRoot?.querySelector<HTMLImageElement>('.fp-image')?.naturalWidth ?? 0,
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
  });

  it('goes back to the list with scroll and focus restored', async () => {
    const el = await mount(sample('sample.zip'), { width: 700, height: 160 });
    const list = $(el, '.fp-viewport--list');
    list.scrollTop = list.scrollHeight;
    const scrolled = list.scrollTop;
    expect(scrolled).toBeGreaterThan(0);

    const target = row(el, 'package.json');
    await openEntry(el, 'package.json');
    $<HTMLButtonElement>(el, '.fp-archive-back').click();

    await expect.poll(() => nested(el)).toBe(null);
    expect($(el, '.fp-viewport--list').scrollTop).toBe(scrolled);
    expect(el.shadowRoot!.activeElement).toBe(target);
  });

  it('reads only the directory and the opened entry from a server that supports ranges', async () => {
    const ranges = spyOnArchiveFetches();
    const el = await mount(sample('sample.zip'), { width: 700, height: 500 });
    expect($(el, '.fp-notice').textContent).toContain('Only the files you open are downloaded.');
    await openEntry(el, 'README.md');

    expect(ranges.length).toBeGreaterThan(0);
    expect(ranges.every((r) => r?.startsWith('bytes='))).toBe(true);
    expect(ranges[0]).toMatch(/^bytes=-\d+$/);
  });

  it('falls back to one full download when the server ignores ranges', async () => {
    const seen: Array<string | null> = [];
    const real = window.fetch.bind(window);
    vi.spyOn(window, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('sample.zip')) return real(input, init);
      const headers = new Headers(init?.headers);
      seen.push(headers.get('range'));
      headers.delete('range');
      return real(input, { ...init, headers });
    });

    const el = await mount(sample('sample.zip'), { width: 700, height: 500 });
    expect($(el, '.fp-notice').textContent).not.toContain('Only the files you open');
    const inner = await openEntry(el, 'src/index.js');
    await expect
      .poll(() => inner.shadowRoot?.querySelector('.fp-code')?.textContent ?? '', {
        timeout: 10_000,
      })
      .not.toBe('');

    expect(seen.filter((r) => r === null)).toHaveLength(1);
  });

  it('in the modal, Escape on an entry goes back instead of closing', async () => {
    handle = openPreview(sample('sample.zip'));
    await nextLoad(handle.element);
    const preview = handle.element.preview;
    const target = row(preview, 'README.md');
    await openEntry(preview, 'README.md');

    $<HTMLButtonElement>(preview, '.fp-archive-back').focus();
    await userEvent.keyboard('{Escape}');
    await expect.poll(() => nested(preview)).toBe(null);
    expect(handle.element.open).toBe(true);
    expect(preview.shadowRoot!.activeElement).toBe(target);

    await userEvent.keyboard('{Escape}');
    await handle.closed;
  });
});
