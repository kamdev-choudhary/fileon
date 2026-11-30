import { el, disposer } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { css, makeStyles, applyStyles } from '../ui/styles.js';
import {
  errorPanel,
  unsupportedPanel,
  loadingPanel,
  officeFrame,
  canUseOfficeViewer,
} from '../ui/panels.js';
import { toSource, Source } from '../core/source.js';
import type { PreviewInput } from '../core/source.js';
import { resolveViewer } from '../core/registry.js';
import type { ViewerContext, ViewerInstance } from '../core/registry.js';
import { getConfig } from '../core/config.js';
import { toPreviewError, PreviewError } from '../core/errors.js';
import { formatBytes, shouldPreSniff } from '../core/mime.js';

/** `fp-load` detail. */
export interface LoadDetail {
  source: Source;
  /** Id of the viewer that rendered it. */
  viewer: string;
}

/** `fp-error` detail. */
export interface ErrorDetail {
  source: Source | null;
  error: PreviewError;
}

const sheet = makeStyles(css);

/** Empty canvas around the file: a click here closes the modal. */
const BACKDROP =
  '.fp-stage-host, .fp-stage, .fp-loading, .fp-viewport--center, .fp-viewport--doc, .fp-pdf';

type ComposedRanges = (...args: unknown[]) => StaticRange[];

/** True when text is selected inside `root`. Safari hides shadow selections from isCollapsed. */
export function hasSelectionIn(root: ShadowRoot | null): boolean {
  const sel = getSelection();
  if (!sel) return false;
  if (!sel.isCollapsed) return true;
  const composed = (sel as Selection & { getComposedRanges?: ComposedRanges }).getComposedRanges;
  if (!root || !composed) return false;
  let ranges: StaticRange[];
  try {
    ranges = composed.call(sel, { shadowRoots: [root] });
  } catch {
    // Safari 17 takes the roots as arguments rather than an options object.
    ranges = composed.call(sel, root);
  }
  return ranges.some((range) => !range.collapsed);
}

/** How long the modal's image/video chrome stays up without input. */
const IDLE_MS = 2800;

/** Shorten in the middle so the extension, the useful part, survives. */
export function middleTruncate(name: string, max = 64): string {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf('.');
  const tail = Math.max(12, dot > 0 ? name.length - dot + 8 : 12);
  return `${name.slice(0, max - tail - 1)}…${name.slice(-tail)}`;
}

/**
 * `<file-preview>` — renders one file.
 *
 * Attributes: src, name, type, theme, toolbar, bordered, inline, download
 * Properties: .file (any accepted source), .source (resolved Source)
 * Events:     fp-load, fp-error, fp-close
 */
export class FilePreviewElement extends HTMLElement {
  static readonly observedAttributes = ['src', 'name', 'type', 'theme', 'toolbar', 'download'];

  readonly #root: HTMLElement;
  readonly #stageHost: HTMLElement;
  readonly #stage: HTMLElement;
  readonly #controls: HTMLElement;
  readonly #pillActions: HTMLElement;
  readonly #toolbar: HTMLElement;
  readonly #leadSlot: HTMLElement;
  readonly #titleEl: HTMLElement;
  readonly #subtitleEl: HTMLElement;
  readonly #statusEl: HTMLElement;
  readonly #actionsHost: HTMLElement;
  readonly #zoomGroup: HTMLElement;
  readonly #pageGroup: HTMLElement;
  readonly #zoomLabel: HTMLElement;
  readonly #pageInput: HTMLInputElement;
  readonly #pageTotal: HTMLElement;
  #source: Source | null = null;
  #instance: ViewerInstance | null = null;
  #abort: AbortController | null = null;
  #loadToken = 0;
  /**
   * Viewers that already failed on the *current* file, so the retry path can
   * fall through to the next-best match. Scoped to `#failedFor`: without that,
   * one bad file would permanently blacklist a viewer for every later file
   * loaded into the same element — and the modal reuses a single element.
   */
  readonly #failedViewers = new Set<string>();
  #failedFor: Source | null = null;
  readonly #d = disposer();
  #connected = false;
  #pendingInput: PreviewInput | null | undefined = undefined;
  #usingOfficeFrame = false;
  #idleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: 'open' });
    applyStyles(shadow, sheet);

    this.#titleEl = el('div', { class: 'fp-title' });
    this.#subtitleEl = el('div', { class: 'fp-subtitle' });
    this.#statusEl = el('div', { class: 'fp-status' });
    this.#actionsHost = el('div', { class: 'fp-actions', style: { display: 'contents' } });

    this.#zoomLabel = el('span', { class: 'fp-zoomlabel', text: '100%' });
    // Visibility is driven by the inline `display` style below. Do not add
    // `is-hidden` here: that rule is `!important` and would win permanently.
    this.#zoomGroup = el('div', { class: 'fp-zoomgroup', style: { display: 'none' } });

    this.#pageInput = el('input', {
      class: 'fp-pageinput',
      type: 'number',
      min: '1',
      'aria-label': 'Page number',
    });
    this.#pageTotal = el('span', { text: '/ 1' });
    this.#pageGroup = el('div', { class: 'fp-pagegroup', style: { display: 'none' } });

    // Leading slot: holds the close button in modal chrome, where convention
    // (Drive, OneDrive, Photos) puts dismissal at the top-left, not the right.
    this.#leadSlot = el('div', { class: 'fp-lead' });

    this.#toolbar = el('div', { class: 'fp-toolbar', part: 'toolbar' }, [
      this.#leadSlot,
      el('div', { class: 'fp-titlewrap' }, [this.#titleEl, this.#subtitleEl]),
      el('div', { class: 'fp-spacer' }),
      this.#statusEl,
      this.#actionsHost,
    ]);

    // Page and zoom controls float over the content in a bottom-centre pill
    // rather than competing with the filename for room in the top bar.
    this.#pillActions = el('div', { class: 'fp-pillactions' });
    this.#controls = el('div', { class: 'fp-controls', part: 'controls' }, [
      this.#pageGroup,
      el('div', { class: 'fp-sep fp-sep--controls' }),
      this.#zoomGroup,
      el('div', { class: 'fp-sep fp-sep--actions' }),
      this.#pillActions,
    ]);

    this.#stage = el('div', { class: 'fp-stage', part: 'content' });
    this.#stageHost = el('div', { class: 'fp-stage-host', part: 'stage' }, [
      this.#stage,
      this.#controls,
    ]);
    this.#root = el('div', { class: 'fp-root' }, [this.#toolbar, this.#stageHost]);
    shadow.append(this.#root);

    this.#buildToolbarGroups();

    const wake = (): void => this.#wake();
    for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel']) {
      this.addEventListener(type, wake, { passive: true });
    }

    this.#closeOnBackdropClick();
  }

  /**
   * In the modal, a deliberate click on the empty canvas closes it, like Drive.
   * Not a drag that ends there, not a scrollbar, not while text is selected.
   */
  #closeOnBackdropClick(): void {
    let start: { x: number; y: number } | null = null;
    const onBackdrop = (e: MouseEvent): boolean => {
      const t = e.composedPath()[0];
      if (!(t instanceof HTMLElement) || t.getRootNode() !== this.shadowRoot) return false;
      if (!t.matches(BACKDROP)) return false;
      // Scrollbars belong to the scroller itself; only its client box is canvas.
      const r = t.getBoundingClientRect();
      return (
        e.clientX - r.left - t.clientLeft < t.clientWidth &&
        e.clientY - r.top - t.clientTop < t.clientHeight
      );
    };
    this.#stageHost.addEventListener('pointerdown', (e) => {
      // Read the selection now: pressing on the canvas clears it before `click`.
      const selecting = hasSelectionIn(this.shadowRoot);
      start = e.button === 0 && !selecting && onBackdrop(e) ? { x: e.clientX, y: e.clientY } : null;
    });
    this.#stageHost.addEventListener('click', (e) => {
      const from = start;
      start = null;
      if (!from || this.getAttribute('chrome') !== 'modal') return;
      if (Math.hypot(e.clientX - from.x, e.clientY - from.y) > 6 || !onBackdrop(e)) return;
      this.dispatchEvent(new CustomEvent('fp-close', { bubbles: true, composed: true }));
    });
  }

  /** Show the chrome again, and hide it after a quiet spell when immersive. */
  #wake(): void {
    clearTimeout(this.#idleTimer);
    this.removeAttribute('idle');
    if (this.getAttribute('chrome') !== 'modal' || !this.hasAttribute('immersive')) return;
    this.#idleTimer = setTimeout(() => this.setAttribute('idle', ''), IDLE_MS);
  }

  // -------------------------------------------------------------- lifecycle

  connectedCallback(): void {
    this.#connected = true;
    // `closest()` stops at the shadow boundary, so it can never see the modal
    // that hosts us. Check the shadow root's host as well.
    const root = this.getRootNode();
    const shadowHost = root instanceof ShadowRoot ? root.host : null;
    const insideModal =
      Boolean(this.closest('file-preview-modal')) || shadowHost?.tagName === 'FILE-PREVIEW-MODAL';
    if (!this.hasAttribute('inline') && !insideModal) {
      this.setAttribute('inline', '');
    }
    const toolbar = this.getAttribute('toolbar');
    this.#toolbar.classList.toggle('is-hidden', toolbar === 'false' || toolbar === 'none');
    if (this.#pendingInput !== undefined) {
      const input = this.#pendingInput;
      this.#pendingInput = undefined;
      this.file = input;
    } else if (this.getAttribute('src')) {
      this.#loadFromAttributes();
    }
  }

  disconnectedCallback(): void {
    this.#connected = false;
    clearTimeout(this.#idleTimer);
    this.#teardown();
  }

  attributeChangedCallback(name: string, prev: string | null, next: string | null): void {
    if (prev === next) return;
    if (!this.#connected) return;
    if (name === 'src' || name === 'name' || name === 'type') this.#loadFromAttributes();
    if (name === 'toolbar')
      this.#toolbar.classList.toggle('is-hidden', next === 'false' || next === 'none');
    if (name === 'download') this.#syncToolbar();
  }

  // ------------------------------------------------------------- public API

  /** Any accepted input: URL string, File, Blob, ArrayBuffer, or descriptor. */
  set file(input: PreviewInput | null | undefined) {
    if (!this.#connected) {
      // Setting a property before the element is upgraded/attached is normal;
      // hold it and load on connect rather than dropping it.
      this.#pendingInput = input;
      return;
    }
    if (input == null) {
      this.clear();
      return;
    }
    this.#load(input);
  }

  get file(): Source | null {
    return this.#source;
  }

  /** The resolved Source, once loading has started. */
  get source(): Source | null {
    return this.#source;
  }

  get src(): string {
    return this.getAttribute('src') || '';
  }
  set src(v: string | null) {
    if (v == null) this.removeAttribute('src');
    else this.setAttribute('src', v);
  }

  /** Re-run the current load from scratch. */
  reload(): void {
    if (!this.#source) return;
    this.#failedViewers.clear();
    this.#load(this.#source);
  }

  /** Tear down the current preview and show nothing. */
  clear(): void {
    this.#teardown();
    this.#stage.replaceChildren();
    this.#source = null;
    this.#titleEl.textContent = '';
    this.removeAttribute('immersive');
    this.removeAttribute('idle');
    this.#subtitleEl.textContent = '';
    this.#statusEl.textContent = '';
    this.#syncToolbar();
  }

  /** Trigger a browser download of the current file. */
  async download(): Promise<void> {
    const source = this.#source;
    if (!source) return;
    try {
      // Prefer the already-buffered bytes; only fall back to a raw link when we
      // have nothing local (a cross-origin URL we were never allowed to read).
      const blob = source.blob || (await source.toBlob({ signal: this.#abort?.signal }));
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: source.name || 'download' });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch {
      if (source.url) window.open(source.url, '_blank', 'noopener,noreferrer');
    }
  }

  // ---------------------------------------------------------------- toolbar

  #buildToolbarGroups(): void {
    const tool = (name: string, label: string, onClick: () => void): HTMLElement =>
      el('button', {
        class: 'fp-tool',
        type: 'button',
        title: label,
        'aria-label': label,
        html: icon(name),
        onClick,
      });

    // Zoom
    const zoomOut = tool('zoomOut', 'Zoom out', () => this.#instance?.zoomOut?.());
    const zoomIn = tool('zoomIn', 'Zoom in', () => this.#instance?.zoomIn?.());
    const zoomFit = tool('fit', 'Reset zoom', () => this.#instance?.zoomReset?.());
    this.#zoomGroup.append(zoomOut, this.#zoomLabel, zoomIn, zoomFit);
    Object.assign(this.#zoomGroup.style, { display: 'none', alignItems: 'center', gap: '2px' });

    // Pages
    const prev = tool('prev', 'Previous page', () => this.#stepPage(-1));
    const next = tool('next', 'Next page', () => this.#stepPage(1));
    this.#pageInput.addEventListener('change', () => {
      const n = Number(this.#pageInput.value);
      if (Number.isFinite(n)) this.#instance?.goToPage?.(n);
    });
    this.#pageGroup.append(
      prev,
      el('span', { class: 'fp-pageind' }, [this.#pageInput, this.#pageTotal]),
      next,
    );
    Object.assign(this.#pageGroup.style, { display: 'none', alignItems: 'center', gap: '2px' });
  }

  #stepPage(delta: number): void {
    const n = Number(this.#pageInput.value) + delta;
    this.#instance?.goToPage?.(n);
  }

  /** Rebuild the toolbar for the currently mounted viewer. */
  #syncToolbar(): void {
    this.#actionsHost.replaceChildren();
    this.#leadSlot.replaceChildren();

    // Dismissal sits top-left in modal chrome, matching Drive/OneDrive/Photos.
    if (this.hasAttribute('closable')) {
      this.#leadSlot.append(
        el('button', {
          class: 'fp-tool fp-tool--close',
          type: 'button',
          title: 'Close (Esc)',
          'aria-label': 'Close preview',
          html: icon('close'),
          onClick: () =>
            this.dispatchEvent(new CustomEvent('fp-close', { bubbles: true, composed: true })),
        }),
      );
    }

    this.#pillActions.replaceChildren();
    if (!this.#source) {
      this.#zoomGroup.style.display = 'none';
      this.#pageGroup.style.display = 'none';
      this.#syncControlsVisibility();
      return;
    }

    const tool = (
      name: string,
      label: string,
      onClick: () => void,
      extra: Record<string, unknown> = {},
    ): HTMLElement =>
      el('button', {
        class: 'fp-tool',
        type: 'button',
        title: label,
        'aria-label': label,
        html: icon(name),
        onClick,
        ...extra,
      });

    const frag: HTMLElement[] = [];

    // Viewer-contributed actions (copy, wrap, view source, …)
    for (const action of this.#instance?.actions || []) {
      const btn = el('button', {
        class: `fp-tool${action.toggled ? ' is-toggled' : ''}`,
        type: 'button',
        title: action.label,
        'aria-label': action.label,
        html: icon(action.icon || 'file'),
        onClick: () => {
          action.run();
          btn.classList.toggle('is-toggled', Boolean(action.toggled));
          btn.title = action.label;
          btn.setAttribute('aria-label', action.label);
        },
      });
      frag.push(btn);
    }

    if (canUseOfficeViewer(this.#source, getConfig()) && !this.#usingOfficeFrame) {
      frag.push(tool('external', 'Open in Microsoft Office viewer', () => this.#showOfficeFrame()));
    }

    if (this.getAttribute('download') !== 'false') {
      const download = tool('download', 'Download', () => this.download());
      // The modal keeps the top bar for identity; actions on the file sit in the pill.
      if (this.getAttribute('chrome') === 'modal') this.#pillActions.append(download);
      else frag.push(download);
    }

    if (frag.length) this.#actionsHost.append(...frag);
    this.#syncControlsVisibility();
  }

  /** Hide the floating pill entirely when no group has anything to show. */
  #syncControlsVisibility(): void {
    const pages = this.#pageGroup.style.display !== 'none';
    const zoom = this.#zoomGroup.style.display !== 'none';
    const actions = this.#pillActions.childElementCount > 0;
    this.#controls.classList.toggle('is-hidden', !pages && !zoom && !actions);
    this.#controls
      .querySelector('.fp-sep--controls')
      ?.classList.toggle('is-hidden', !(pages && zoom));
    this.#controls
      .querySelector('.fp-sep--actions')
      ?.classList.toggle('is-hidden', !((pages || zoom) && actions));
  }

  // ------------------------------------------------------------------ load

  #updateSubtitle(source: Source): void {
    const { detected } = source.descriptor;
    const type = detected
      ? `${detected.toUpperCase()}${source.ext ? `, named .${source.ext}` : ''}`
      : source.ext
        ? source.ext.toUpperCase()
        : source.mime;
    this.#subtitleEl.textContent = [type, formatBytes(source.size)].filter(Boolean).join(' · ');
  }

  #loadFromAttributes(): void {
    const src = this.getAttribute('src');
    if (!src) return;
    this.#load({
      url: src,
      name: this.getAttribute('name') || undefined,
      type: this.getAttribute('type') || undefined,
    });
  }

  #teardown(): void {
    this.#abort?.abort();
    this.#abort = null;
    try {
      this.#instance?.destroy?.();
    } catch {
      /* a broken viewer must not block teardown */
    }
    this.#instance = null;
    this.#d.run();
    this.#usingOfficeFrame = false;
  }

  async #load(input: PreviewInput): Promise<void> {
    const token = ++this.#loadToken;
    this.#teardown();
    this.#stage.replaceChildren();

    const config = getConfig();
    let source: Source;
    try {
      source =
        input instanceof Source
          ? input
          : toSource(input, {
              maxBytes: config.maxBytes,
              headers: config.headers,
              credentials: config.credentials,
            });
    } catch (err) {
      this.#renderError(toPreviewError(err), null);
      return;
    }

    // Revoke the previous source's object URL, but never one we were handed.
    if (this.#source && this.#source !== source && this.#source !== input) this.#source.destroy();
    this.#source = source;

    // A new file starts with a clean slate. The retry path re-enters #load()
    // with the *same* Source object, so its blacklist survives that hop only.
    if (this.#failedFor !== source) {
      this.#failedViewers.clear();
      this.#failedFor = source;
    }

    this.#titleEl.textContent = middleTruncate(source.name);
    this.#titleEl.title = source.name;
    this.removeAttribute('immersive');
    this.#wake();
    this.#updateSubtitle(source);
    this.#syncToolbar();

    const abort = new AbortController();
    this.#abort = abort;

    const loader = loadingPanel();
    this.#stage.append(loader.node);

    const ctx: ViewerContext = {
      source,
      container: this.#stage,
      signal: abort.signal,
      config,
      setStatus: (t: string) => {
        if (token !== this.#loadToken) return;
        loader.setStatus(t);
        this.#statusEl.textContent = t || '';
      },
      setProgress: (l: number, t: number | null) => {
        if (token === this.#loadToken) loader.setProgress(l, t);
      },
      requestFallback: () => this.#showUnsupported(),
    };

    try {
      // Magic bytes outrank the filename, so consult them *before* choosing a
      // viewer whenever that is cheap or the signals disagree. Skipping this
      // would let a PNG named ".txt" reach the text viewer and fail to decode.
      if (shouldPreSniff(source)) {
        ctx.setStatus('Identifying file…');
        try {
          await source.refine({ signal: abort.signal, onProgress: ctx.setProgress });
          if (token !== this.#loadToken) return;
          this.#updateSubtitle(source);
        } catch (err) {
          if (token !== this.#loadToken) return;
          this.#renderError(toPreviewError(err), source);
          return;
        }
      }

      let viewer = resolveViewer(source, this.#failedViewers);

      // Still nothing. Read the first bytes and try again — this rescues
      // extensionless URLs and servers that lie about Content-Type.
      if (!viewer && (source.blob || source.url)) {
        ctx.setStatus('Identifying file…');
        try {
          await source.refine({ signal: abort.signal, onProgress: ctx.setProgress });
          if (token !== this.#loadToken) return;
          this.#updateSubtitle(source);
          viewer = resolveViewer(source, this.#failedViewers);
        } catch (err) {
          if (token !== this.#loadToken) return;
          this.#renderError(toPreviewError(err), source);
          return;
        }
      }

      if (!viewer) {
        if (token !== this.#loadToken) return;
        this.#showUnsupported();
        return;
      }

      // Images and video run edge to edge under a fading top bar.
      this.toggleAttribute(
        'immersive',
        viewer.id === 'image' || (viewer.id === 'media' && source.kind === 'video'),
      );
      this.#wake();

      const mod = await viewer.load();
      if (token !== this.#loadToken) return;

      const factory = mod.default;
      const instance = await factory(ctx);
      if (token !== this.#loadToken) {
        instance?.destroy?.();
        return;
      }

      this.#instance = instance ?? {};
      loader.node.remove();
      this.#wireViewerState();
      this.#syncToolbar();

      this.dispatchEvent(
        new CustomEvent('fp-load', {
          bubbles: true,
          composed: true,
          detail: { source, viewer: viewer.id },
        }),
      );
    } catch (err) {
      if (token !== this.#loadToken) return;
      const pe = toPreviewError(err);
      if (pe.code === 'ABORTED') return;

      // A viewer that blew up on a file it claimed is worth retrying with the
      // next-best match — a .docx that is really a zip, say.
      const failedId = resolveViewer(source, this.#failedViewers)?.id;
      if (failedId && !this.#failedViewers.has(failedId) && pe.code === 'DECODE') {
        this.#failedViewers.add(failedId);
        const alt = resolveViewer(source, this.#failedViewers);
        if (alt) {
          this.#load(source);
          return;
        }
      }
      this.#renderError(pe, source);
    }
  }

  #wireViewerState(): void {
    const inst = this.#instance;
    if (!inst) return;

    const hasZoom = typeof inst.zoomIn === 'function';
    this.#zoomGroup.style.display = hasZoom ? 'flex' : 'none';
    // A new viewer starts at 100% until it reports otherwise; never show the last file's zoom.
    this.#zoomLabel.textContent = '100%';
    if (hasZoom) {
      inst.onZoomChange?.((scale: number) => {
        this.#zoomLabel.textContent = `${Math.round(scale * 100)}%`;
      });
    }

    const hasPages = Number(inst.pageCount) > 1;
    this.#pageGroup.style.display = hasPages ? 'flex' : 'none';
    if (hasPages) {
      this.#pageInput.max = String(inst.pageCount);
      this.#pageTotal.textContent = `/ ${inst.pageCount}`;
      inst.onPageChange?.((page: number, total: number) => {
        this.#pageInput.value = String(page);
        this.#pageTotal.textContent = `/ ${total}`;
      });
    }

    this.#syncControlsVisibility();
  }

  #showOfficeFrame(): void {
    if (!this.#source) return;
    this.#teardown();
    this.#stage.replaceChildren();
    this.#usingOfficeFrame = true;
    this.#stage.append(officeFrame(this.#source));
    this.#statusEl.textContent = 'Rendered by Microsoft';
    this.#syncToolbar();
  }

  #showUnsupported(): void {
    if (!this.#source) return;
    this.#stage.replaceChildren();
    const config = getConfig();
    this.#stage.append(
      unsupportedPanel(this.#source, {
        onDownload: () => this.download(),
        onOfficeViewer: canUseOfficeViewer(this.#source, config)
          ? () => this.#showOfficeFrame()
          : null,
      }),
    );
    this.#statusEl.textContent = '';
    this.dispatchEvent(
      new CustomEvent('fp-error', {
        bubbles: true,
        composed: true,
        detail: {
          source: this.#source,
          error: new PreviewError('UNSUPPORTED', 'No preview is available for this file type.'),
        },
      }),
    );
  }

  #renderError(error: PreviewError, source: Source | null): void {
    this.#stage.replaceChildren();
    const config = getConfig();
    this.#stage.append(
      errorPanel(error, source, {
        onRetry: () => this.reload(),
        onDownload: source ? () => this.download() : null,
        onOpenTab: source?.url
          ? () => window.open(source.url, '_blank', 'noopener,noreferrer')
          : null,
        onOfficeViewer:
          source && canUseOfficeViewer(source, config) ? () => this.#showOfficeFrame() : null,
      }),
    );
    this.#statusEl.textContent = '';
    this.dispatchEvent(
      new CustomEvent('fp-error', { bubbles: true, composed: true, detail: { source, error } }),
    );
  }
}

if (!customElements.get('file-preview')) {
  customElements.define('file-preview', FilePreviewElement);
}
