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
