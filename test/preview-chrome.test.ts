import { afterEach, describe as group, expect, it, vi } from 'vitest';
import { FilePreviewElement, middleTruncate } from '../src/elements/file-preview.js';

group('middleTruncate', () => {
  it('leaves short names alone', () => {
    expect(middleTruncate('report.pdf')).toBe('report.pdf');
  });

  it('keeps the extension of a long name', () => {
    const name = `${'a1b2c3'.repeat(20)}.jpeg`;
    const out = middleTruncate(name);
    expect(out.length).toBeLessThanOrEqual(64);
    expect(out).toContain('…');
    expect(out.endsWith('.jpeg')).toBe(true);
    expect(out.startsWith('a1b2c3')).toBe(true);
  });
});

group('modal chrome idle state', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  const modalPreview = (): FilePreviewElement => {
    const el = new FilePreviewElement();
    el.setAttribute('chrome', 'modal');
    document.body.append(el);
    return el;
  };

  it('goes idle after a quiet spell only when immersive', () => {
    vi.useFakeTimers();
    const el = modalPreview();
    el.dispatchEvent(new Event('pointermove'));
    vi.advanceTimersByTime(5000);
    expect(el.hasAttribute('idle')).toBe(false);

    el.setAttribute('immersive', '');
    el.dispatchEvent(new Event('pointermove'));
    vi.advanceTimersByTime(5000);
    expect(el.hasAttribute('idle')).toBe(true);
  });

  it('wakes on input', () => {
    vi.useFakeTimers();
    const el = modalPreview();
    el.setAttribute('immersive', '');
    el.dispatchEvent(new Event('pointermove'));
    vi.advanceTimersByTime(5000);
    el.dispatchEvent(new Event('keydown'));
    expect(el.hasAttribute('idle')).toBe(false);
  });

  it('never idles inline', () => {
    vi.useFakeTimers();
    const el = new FilePreviewElement();
    el.setAttribute('immersive', '');
    document.body.append(el);
    el.dispatchEvent(new Event('pointermove'));
    vi.advanceTimersByTime(5000);
    expect(el.hasAttribute('idle')).toBe(false);
  });
});
