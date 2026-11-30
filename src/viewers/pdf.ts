import { el, disposer } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { findInRuns, indexRuns, normalizeQuery, segmentsByRun } from './pdf-find.js';
import type { RunIndex, RunMatch } from './pdf-find.js';
import { PreviewError, dependencyError } from '../core/errors.js';
import type { PreviewConfig } from '../core/config.js';
import type { ViewerContext, ViewerInstance } from '../core/registry.js';

type PdfjsModule = typeof import('pdfjs-dist/build/pdf.mjs');
type PdfDocument = Awaited<ReturnType<PdfjsModule['getDocument']>['promise']>;
type PdfPage = Awaited<ReturnType<PdfDocument['getPage']>>;
type PdfRenderTask = ReturnType<PdfPage['render']>;
type PdfTextContent = Awaited<ReturnType<PdfPage['getTextContent']>>;
type PdfTextLayer = InstanceType<PdfjsModule['TextLayer']>;

/** One page's lazily-rendered slot in the scroller. */
interface PageSlot {
  n: number;
  wrap: HTMLElement;
  canvas: HTMLCanvasElement | null;
  task: PdfRenderTask | null;
  rendered: boolean;
  /** Bumped on eviction so a late render knows it is stale. */
  gen: number;
  text: PdfTextLayer | null;
  textEl: HTMLElement | null;
  /** Text divs currently split into find highlights. */
  painted: number[];
}

/** Zeroing the size frees the bitmap now instead of at GC (matters on iOS). */
function freeCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
  canvas.remove();
}

/**
 * PDF via pdf.js.
 *
 * Pages are rendered to <canvas> only as they scroll into view — a 400-page
 * document costs the same on open as a 2-page one. Each page keeps a
 * placeholder of the right aspect ratio so the scrollbar never jumps.
 */

let pdfjsPromise: Promise<PdfjsModule> | null = null;

async function loadPdfjs(config: PreviewConfig): Promise<PdfjsModule> {
  if (pdfjsPromise) return pdfjsPromise;
  pdfjsPromise = (async () => {
    let pdfjs: PdfjsModule;
    try {
      pdfjs = await import('pdfjs-dist/build/pdf.mjs');
    } catch (err) {
      pdfjsPromise = null;
      throw dependencyError('pdfjs-dist', err);
    }
    pdfjs.GlobalWorkerOptions.workerSrc = await resolveWorkerSrc(pdfjs, config);
    return pdfjs;
  })();
  return pdfjsPromise;
}

/**
 * Where pdf.js loads its worker from: the configured URL, else the copy shipped
 * beside this chunk, else a CDN pinned to the imported version. The published
 * build rewrites the specifier below to './pdf.worker.min.mjs' (see
 * vite.lib.config.ts), which bundlers and CDNs serve as a sibling file.
 */
async function resolveWorkerSrc(pdfjs: PdfjsModule, config: PreviewConfig): Promise<string> {
  if (config.pdfWorkerSrc) return config.pdfWorkerSrc;
  const cdn = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;
  let local: string;
  try {
    local = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;
  } catch {
    return cdn;
  }
  // Pre-bundling dev servers (Vite's) can move this chunk away from the worker file.
  try {
    const res = await fetch(local, { method: 'HEAD' });
    if (res.ok && /javascript/i.test(res.headers.get('content-type') ?? '')) return local;
  } catch {
    /* unreachable: fall through to the CDN */
  }
  return cdn;
}

export default async function pdfViewer(ctx: ViewerContext): Promise<ViewerInstance> {
  const { source, container, signal, config } = ctx;
  const d = disposer();

  ctx.setStatus('Loading PDF viewer…');
  const pdfjs = await loadPdfjs(config);

  ctx.setStatus('Downloading…');
  const data = await source.arrayBuffer({ signal, onProgress: ctx.setProgress });
  if (signal.aborted) throw new DOMException('aborted', 'AbortError');

  ctx.setStatus('Rendering…');
  let doc: PdfDocument;
  const task = pdfjs.getDocument({
    // pdf.js transfers and detaches this buffer; hand it a copy so a retry or a
    // "Download" click still has the original bytes to work with.
    data: data.slice(0),
    // CMaps (CJK text) and the standard-14 font data are separate assets.
    // Without standardFontDataUrl, documents relying on built-in fonts like
    // Helvetica render blank text. Both are version-pinned to the imported
    // build so the data can never disagree with the parser.
    cMapUrl: config.pdfCMapUrl ?? `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjs.version}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl:
      config.pdfStandardFontDataUrl ??
      `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjs.version}/standard_fonts/`,
  });
  // Tearing down the loading task also tears down the document and its worker
  // transport. `PDFDocumentProxy` itself exposes no destroy() — the previous
  // `doc.destroy?.()` call was silently a no-op.
  d.add(() => void task.destroy());

  try {
    doc = await task.promise;
  } catch (err) {
    if (err instanceof Error && err.name === 'PasswordException') {
      throw new PreviewError('PASSWORD', 'This PDF is password protected.', {
        cause: err,
        hint: 'Preview is not available for encrypted files. Download it to open in a PDF reader.',
      });
    }
    if (err instanceof Error && err.name === 'InvalidPDFException') {
      throw new PreviewError('DECODE', 'This file is not a valid PDF.', {
        cause: err,
        hint: 'It may have been truncated during upload, or it may not be a PDF at all.',
      });
    }
    throw new PreviewError('DECODE', 'This PDF could not be opened.', { cause: err });
  }

  const total = doc.numPages;
  const scroller = el('div', { class: 'fp-viewport fp-pdf' });
  const pages: PageSlot[] = [];
  let scale = 1;
  let currentPage = 1;
  let pageListener: ((page: number, total: number) => void) | null = null;
  let zoomListener: ((scale: number) => void) | null = null;
  // Once the user zooms deliberately, stop refitting on container resize.
  let userZoomed = false;

  // Base width so the document fills a comfortable column at scale 1.
  const first = await doc.getPage(1);
  const baseViewport = first.getViewport({ scale: 1 });
  const fitWidth = () => {
    const avail = scroller.clientWidth - 48;
    return avail > 0 ? Math.min(2, Math.max(0.4, avail / baseViewport.width)) : 1;
  };

  for (let n = 1; n <= total; n++) {
    const wrap = el('div', { class: 'fp-pdf-page', dataset: { page: String(n) } }, [
      el('div', { class: 'fp-pdf-page-num', text: String(n) }),
    ]);
    pages.push({
      n,
      wrap,
      canvas: null,
      task: null,
      rendered: false,
      gen: 0,
      text: null,
      textEl: null,
      painted: [],
    });
    scroller.append(wrap);
  }

  const sizePlaceholders = () => {
    const ratio = baseViewport.height / baseViewport.width;
    const w = baseViewport.width * scale;
    for (const p of pages) {
      p.wrap.style.width = `${Math.round(w)}px`;
      if (!p.rendered) p.wrap.style.height = `${Math.round(w * ratio)}px`;
    }
  };

  async function renderPage(p: PageSlot | undefined): Promise<void> {
    if (!p) return;
    if (p.rendered || signal.aborted) return;
    p.rendered = true; // claim it early so the observer cannot double-fire
    const gen = p.gen;
    try {
      const page = await doc.getPage(p.n);
      const viewport = page.getViewport({ scale: scale * (globalThis.devicePixelRatio || 1) });
      const canvas = el('canvas', { class: 'fp-pdf-canvas' });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(viewport.width / (globalThis.devicePixelRatio || 1))}px`;
      canvas.style.height = `${Math.floor(viewport.height / (globalThis.devicePixelRatio || 1))}px`;

      // pdf.js v6 prefers the canvas itself over a 2D context; passing the
      // context is the deprecated path.
      p.task = page.render({ canvas, viewport });
      await p.task.promise;
      if (signal.aborted || gen !== p.gen) {
        freeCanvas(canvas);
        return;
      }
      p.canvas?.remove();
      p.canvas = canvas;
      p.wrap.style.height = '';
      p.wrap.prepend(canvas);
      void buildTextLayer(p, page, gen);
    } catch (err) {
      if (gen !== p.gen) return;
      if (err instanceof Error && err.name === 'RenderingCancelledException') {
        p.rendered = false;
        return;
      }
      p.rendered = false;
      p.wrap.append(
        el('div', { class: 'fp-pdf-page-error', text: `Page ${p.n} failed to render` }),
      );
    }
  }

  /** Free off-screen canvases; iOS Safari caps total canvas memory. */
  const evictPage = (p: PageSlot, keepHeight: boolean): void => {
    p.gen++;
    p.task?.cancel?.();
    p.task = null;
    if (p.canvas) {
      if (keepHeight) p.wrap.style.height = `${p.wrap.offsetHeight}px`;
      freeCanvas(p.canvas);
      p.canvas = null;
    }
    p.text?.cancel();
    p.text = null;
    p.textEl?.remove();
    p.textEl = null;
    p.painted = [];
    p.rendered = false;
  };

  // ---- text layer + find

  const textCache = new Map<number, Promise<PdfTextContent>>();
  const textOf = (n: number): Promise<PdfTextContent> => {
    let t = textCache.get(n);
    if (!t) {
      t = doc.getPage(n).then((page) => page.getTextContent());
      t.catch(() => textCache.delete(n));
      textCache.set(n, t);
    }
    return t;
  };
  const indexCache = new Map<number, Promise<RunIndex>>();
  const indexOf = (n: number): Promise<RunIndex> => {
    let t = indexCache.get(n);
    if (!t) {
      t = textOf(n).then((tc) => indexRuns(tc.items.flatMap((i) => ('str' in i ? [i] : []))));
      t.catch(() => indexCache.delete(n));
      indexCache.set(n, t);
    }
    return t;
  };

  interface Hit extends RunMatch {
    page: number;
  }
  let hits: Hit[] = [];
  /** Per page: global index of its first hit, and its hits. */
  let pageHits = new Map<number, { first: number; list: Hit[] }>();
  let cur = -1;
  let findToken = 0;
  let revealPending = false;

  async function buildTextLayer(p: PageSlot, page: PdfPage, gen: number): Promise<void> {
    try {
      const textContentSource = await textOf(p.n);
      if (signal.aborted || gen !== p.gen) return;
      const viewport = page.getViewport({ scale });
      const layer = el('div', { class: 'fp-pdf-text' });
      layer.style.setProperty('--total-scale-factor', String(viewport.scale * viewport.userUnit));
      const text = new pdfjs.TextLayer({ textContentSource, container: layer, viewport });
      p.text = text;
      p.textEl = layer;
      p.canvas?.after(layer);
      await text.render();
      if (gen !== p.gen) return;
      // Catches drags in the gaps between lines, as pdf.js's own viewer does.
      layer.append(el('div', { class: 'endOfContent' }));
      paintPage(p);
      if (revealPending && hits[cur]?.page === p.n) reveal();
    } catch {
      // Cancelled by eviction, or no text: the canvas still shows the page.
    }
  }

  /** Re-split this page's text divs around the current hits. */
  function paintPage(p: PageSlot): void {
    const text = p.text;
    if (!text) return;
    const { textDivs: divs, textContentItemsStr: strs } = text;
    for (const i of p.painted) {
      const div = divs[i];
      if (div) div.textContent = strs[i] ?? '';
    }
    p.painted = [];
    const mine = pageHits.get(p.n);
    if (!mine) return;
    const lengths = strs.map((s) => s.length);
    for (const [i, segs] of segmentsByRun(mine.list, lengths)) {
      const div = divs[i];
      const str = strs[i];
      if (!div || str === undefined) continue;
      const parts: Array<string | Node> = [];
      let at = 0;
      for (const { from, to, match } of segs) {
        if (from > at) parts.push(str.slice(at, from));
        const current = mine.first + match === cur;
        parts.push(
          el('mark', { class: current ? 'fp-find-hit is-current' : 'fp-find-hit' }, [
            str.slice(from, to),
          ]),
        );
        at = to;
      }
      if (at < str.length) parts.push(str.slice(at));
      div.replaceChildren(...parts);
      p.painted.push(i);
    }
  }

  /** Bring the current hit into view, rendering its page first if needed. */
  function reveal(): void {
    const hit = hits[cur];
    if (!hit) return;
    const p = pages[hit.page - 1];
    if (!p) return;
    const mark = p.textEl?.querySelector('.is-current');
    if (!mark) {
      revealPending = true;
      scroller.scrollTop = p.wrap.offsetTop - 16;
      void renderPage(p);
      return;
    }
    revealPending = false;
    const r = mark.getBoundingClientRect();
    const s = scroller.getBoundingClientRect();
    if (r.top < s.top + 64 || r.bottom > s.bottom - 96) {
      scroller.scrollTop += r.top + r.height / 2 - (s.top + s.height / 2);
    }
    if (r.left < s.left || r.right > s.right) {
      scroller.scrollLeft += r.left + r.width / 2 - (s.left + s.width / 2);
    }
  }

  const findInput = el('input', {
    class: 'fp-find-input',
    type: 'text',
    placeholder: 'Find in document',
    'aria-label': 'Find in document',
    autocomplete: 'off',
    enterKeyHint: 'search',
  });
  findInput.spellcheck = false;
  const findCount = el('span', { class: 'fp-find-count', 'aria-live': 'polite' });
  const findTool = (name: string, label: string, onClick: () => void): HTMLElement =>
    el('button', {
      class: 'fp-tool',
      type: 'button',
      title: label,
      'aria-label': label,
      html: icon(name),
      onClick,
    });
  // `data-fp-escape`: the modal hands Escape to us (as `fp-escape`) instead of closing.
  const findBar = el('div', { class: 'fp-find', role: 'search', 'data-fp-escape': '' }, [
    findInput,
    findCount,
    findTool('up', 'Previous match (Shift+Enter)', () => step(-1)),
    findTool('down', 'Next match (Enter)', () => step(1)),
    findTool('close', 'Close find (Esc)', () => closeFind()),
  ]);
  findBar.hidden = true;
  let returnFocus: HTMLElement | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let searching = false;

  const updateCount = (): void => {
    const q = normalizeQuery(findInput.value);
    findBar.classList.toggle('is-empty', Boolean(q) && !searching && !hits.length);
    findCount.textContent = !q
      ? ''
      : searching
        ? '…'
        : hits.length
          ? `${cur + 1} of ${hits.length}`
          : 'No results';
  };

  const setHits = (next: Hit[]): void => {
    hits = next;
    pageHits = new Map();
    next.forEach((h, i) => {
      const entry = pageHits.get(h.page);
      if (entry) entry.list.push(h);
      else pageHits.set(h.page, { first: i, list: [h] });
    });
    const after = next.findIndex((h) => h.page >= currentPage);
    cur = next.length ? Math.max(0, after) : -1;
    for (const p of pages) paintPage(p);
  };

  async function runSearch(): Promise<void> {
    clearTimeout(searchTimer);
    searchTimer = undefined;
    const token = ++findToken;
    const q = normalizeQuery(findInput.value);
    if (!q) {
      searching = false;
      setHits([]);
      updateCount();
      return;
    }
    searching = true;
    updateCount();
    // Text comes from getTextContent, so pages that were never rendered (or were evicted) are searched too.
    let indexes: RunIndex[];
    try {
      indexes = await Promise.all(pages.map((p) => indexOf(p.n)));
    } catch {
      indexes = [];
    }
    if (token !== findToken || signal.aborted) return;
    searching = false;
    setHits(indexes.flatMap((idx, i) => findInRuns(idx, q).map((m) => ({ ...m, page: i + 1 }))));
    updateCount();
    reveal();
  }

  function step(delta: number): void {
    if (!hits.length || searching) return;
    const before = hits[cur]?.page;
    cur = (cur + delta + hits.length) % hits.length;
    const after = hits[cur]?.page;
    for (const n of new Set([before, after])) {
      const p = n ? pages[n - 1] : undefined;
      if (p) paintPage(p);
    }
    updateCount();
    reveal();
  }

  function openFind(): void {
    if (findBar.hidden) {
      const root = container.getRootNode() as Document | ShadowRoot;
      returnFocus = root.activeElement instanceof HTMLElement ? root.activeElement : null;
      findBar.hidden = false;
      if (findInput.value) void runSearch();
    }
    findInput.focus();
    findInput.select();
  }

  function closeFind(): void {
    if (findBar.hidden) return;
    findBar.hidden = true;
    findToken++;
    clearTimeout(searchTimer);
    searching = false;
    revealPending = false;
    setHits([]);
    updateCount();
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }

  d.listen(findInput, 'input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void runSearch(), 150);
  });
  d.listen(findBar, 'keydown', ((e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeFind();
    } else if (e.key === 'Enter' && e.target === findInput) {
      e.preventDefault();
      if (searchTimer !== undefined) void runSearch();
      else step(e.shiftKey ? -1 : 1);
    }
  }) as EventListener);
  d.listen(findBar, 'fp-escape', () => closeFind());

  let hovered = false;
  d.listen(container, 'pointerenter', () => (hovered = true));
  d.listen(container, 'pointerleave', () => (hovered = false));
  d.listen(
    window,
    'keydown',
    ((e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'f')
        return;
      const root = container.getRootNode();
      const host = root instanceof ShadowRoot ? root.host : container;
      if (!hovered && !host.matches(':focus-within')) return;
      e.preventDefault();
      openFind();
    }) as EventListener,
    true,
  );

  // Toggles the class pdf.js uses to grow endOfContent while a drag-select is in progress.
  d.listen(scroller, 'pointerdown', ((e: PointerEvent) => {
    (e.target as Element).closest?.('.fp-pdf-text')?.classList.add('is-selecting');
  }) as EventListener);
  d.listen(window, 'pointerup', () => {
    for (const p of pages) p.textEl?.classList.remove('is-selecting');
  });
  d.add(() => {
    findToken++;
    clearTimeout(searchTimer);
  });

  const pageOf = (target: Element): PageSlot | undefined =>
    pages[Number((target as HTMLElement).dataset.page) - 1];

  // Render inside the 200% margin, evict outside it.
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const p = pageOf(entry.target);
        if (!p) continue;
        if (entry.isIntersecting) void renderPage(p);
        else if (p.rendered) evictPage(p, true);
      }
    },
    { root: scroller, rootMargin: '200% 0px' },
  );
  d.add(() => io.disconnect());

  // Current page = most visible page. Separate observer: no prefetch margin.
  const visibleHeight = new Map<number, number>();
  const tracker = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const p = pageOf(entry.target);
        if (!p) continue;
        if (entry.isIntersecting) visibleHeight.set(p.n, entry.intersectionRect.height);
        else visibleHeight.delete(p.n);
      }
      let best = currentPage;
      let bestHeight = visibleHeight.get(currentPage) ?? -1;
      for (const [n, h] of visibleHeight) {
        if (h > bestHeight + 0.5) {
          best = n;
          bestHeight = h;
        }
      }
      if (best !== currentPage) {
        currentPage = best;
        pageListener?.(currentPage, total);
      }
    },
    { root: scroller, threshold: Array.from({ length: 21 }, (_, i) => i / 20) },
  );
  d.add(() => tracker.disconnect());

  /** Where the viewport centre sits, as a page plus fractions of its size. */
  const captureAnchor = () => {
    const cx = scroller.scrollLeft + scroller.clientWidth / 2;
    const cy = scroller.scrollTop + scroller.clientHeight / 2;
    const p = pages.find((q) => q.wrap.offsetTop + q.wrap.offsetHeight >= cy) ?? pages.at(-1);
    if (!p) return null;
    const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = p.wrap;
    return { p, fx: w ? (cx - x) / w : 0.5, fy: h ? (cy - y) / h : 0 };
  };

  const rerender = () => {
    const anchor = captureAnchor();
    for (const p of pages) evictPage(p, false);
    sizePlaceholders();
    if (anchor) {
      const { p, fx, fy } = anchor;
      scroller.scrollLeft = p.wrap.offsetLeft + fx * p.wrap.offsetWidth - scroller.clientWidth / 2;
      scroller.scrollTop = p.wrap.offsetTop + fy * p.wrap.offsetHeight - scroller.clientHeight / 2;
    }
    // Repaint whatever is on screen right now.
    for (const p of pages) {
      const r = p.wrap.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      if (r.bottom > sr.top - 400 && r.top < sr.bottom + 400) renderPage(p);
    }
  };

  const setScale = (next: number): void => {
    const clamped = Math.min(5, Math.max(0.25, next));
    if (Math.abs(clamped - scale) < 0.001) return;
    scale = clamped;
    zoomListener?.(scale);
    rerender();
  };

  container.append(scroller, findBar);

  // Size against the real layout, which only exists once we are in the DOM.
  scale = fitWidth();
  sizePlaceholders();
  for (const p of pages) {
    io.observe(p.wrap);
    tracker.observe(p.wrap);
  }

  const ro = new ResizeObserver(() => {
    // Only refit while the user has not taken manual control of zoom.
    if (!userZoomed) {
      const next = fitWidth();
      if (Math.abs(next - scale) > 0.02) setScale(next);
    }
  });
  ro.observe(scroller);
  d.add(() => ro.disconnect());

  const manual = (fn: () => void) => (): void => {
    userZoomed = true;
    fn();
  };

  d.listen(
    scroller,
    'wheel',
    ((e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      userZoomed = true;
      setScale(scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
    }) as EventListener,
    { passive: false },
  );

  ctx.setStatus('');

  return {
    element: scroller,
    pageCount: total,
    actions: [{ id: 'find', label: 'Find in document', icon: 'search', run: openFind }],
    zoomIn: manual(() => setScale(scale * 1.25)),
    zoomOut: manual(() => setScale(scale / 1.25)),
    zoomReset: () => {
      userZoomed = false;
      setScale(fitWidth());
    },
    onZoomChange: (cb: (scale: number) => void) => {
      zoomListener = cb;
      cb(scale);
    },
    onPageChange: (cb: (page: number, total: number) => void) => {
      pageListener = cb;
      cb(currentPage, total);
    },
    goToPage: (n: number) => {
      const p = pages[Math.min(total, Math.max(1, n)) - 1];
      if (!p) return;
      renderPage(p);
      p.wrap.scrollIntoView({ block: 'start', behavior: 'smooth' });
    },
    destroy: () => {
      for (const p of pages) p.task?.cancel?.();
      d.run();
    },
  };
}
