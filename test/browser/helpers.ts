import { configure, FilePreviewElement } from '../../src/index.js';
import type { PreviewInput } from '../../src/index.js';

const pdfWorker = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url);

configure({
  pdfWorkerSrc: pdfWorker.href,
  pdfStandardFontDataUrl: new URL('../standard_fonts/', pdfWorker).href,
  pdfCMapUrl: new URL('../cmaps/', pdfWorker).href,
});

export const sample = (name: string): string =>
  new URL(`../../site/public/samples/${name}`, import.meta.url).href;

/** Resolves on the next `fp-load`, rejects on `fp-error`. */
export function nextLoad(target: EventTarget): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (): void => {
      target.removeEventListener('fp-load', onLoad);
      target.removeEventListener('fp-error', onError);
    };
    const onLoad = (): void => {
      done();
      resolve();
    };
    const onError = (e: Event): void => {
      done();
      reject((e as CustomEvent<{ error: Error }>).detail.error);
    };
    target.addEventListener('fp-load', onLoad);
    target.addEventListener('fp-error', onError);
  });
}

/** Mount an inline `<file-preview>` of a fixed size and wait for it to render. */
export async function mount(
  input: PreviewInput,
  size: { width: number; height: number } = { width: 600, height: 500 },
): Promise<FilePreviewElement> {
  const el = new FilePreviewElement();
  el.style.display = 'block';
  el.style.width = `${size.width}px`;
  el.style.height = `${size.height}px`;
  el.style.setProperty('--fp-min-height', '0px');
  document.body.append(el);
  const loaded = nextLoad(el);
  el.file = input;
  await loaded;
  return el;
}

export const $ = <T extends Element = HTMLElement>(host: Element, selector: string): T => {
  const node = host.shadowRoot?.querySelector<T>(selector);
  if (!node) throw new Error(`No ${selector} in ${host.tagName}`);
  return node;
};

export const $$ = <T extends Element = HTMLElement>(host: Element, selector: string): T[] => [
  ...(host.shadowRoot?.querySelectorAll<T>(selector) ?? []),
];

export const clickTool = (host: Element, label: string): void =>
  $<HTMLButtonElement>(host, `button[aria-label="${label}"]`).click();

export const zoomLabel = (host: Element): string => $(host, '.fp-zoomlabel').textContent ?? '';

export const frame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** Text selected inside `host`'s shadow root, read in a way every engine supports. */
export function selectedText(host: Element): string {
  const sel = getSelection();
  if (!sel) return '';
  const composed = (sel as Selection & { getComposedRanges?: (...a: unknown[]) => StaticRange[] })
    .getComposedRanges;
  if (composed && host.shadowRoot) {
    let ranges: StaticRange[];
    try {
      ranges = composed.call(sel, { shadowRoots: [host.shadowRoot] });
    } catch {
      ranges = composed.call(sel, host.shadowRoot);
    }
    const r = ranges[0];
    if (r && !r.collapsed) {
      const range = document.createRange();
      range.setStart(r.startContainer, r.startOffset);
      range.setEnd(r.endContainer, r.endOffset);
      return range.toString();
    }
  }
  return sel.toString();
}

/** Select text the way a person does: press, drag across, release. */
export async function dragSelect(from: Element, to: Element): Promise<void> {
  const { userEvent } = await import('vitest/browser');
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  await userEvent.dragAndDrop(from, to, {
    sourcePosition: { x: 1, y: a.height / 2 },
    targetPosition: { x: Math.max(1, b.width - 1), y: b.height / 2 },
  });
}
