import { el, disposer } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { errorPanel, loadingPanel } from '../ui/panels.js';
import { PreviewError, toPreviewError } from '../core/errors.js';
import { describe, formatBytes, extensionOf } from '../core/mime.js';
import { blobReader, listZip, readEntry } from '../core/zip.js';
import type { RandomAccess, ZipEntry } from '../core/zip.js';
import { openRangeReader, RangeUnavailable } from '../core/range.js';
import type { Source } from '../core/source.js';
import type { ViewerContext, ViewerInstance } from '../core/registry.js';
import type { FilePreviewElement } from '../elements/file-preview.js';

interface Folder {
  name: string;
  folders: Map<string, Folder>;
  files: ZipEntry[];
  size: number;
  packed: number;
  count: number;
}

type Progress = (loaded: number, total: number | null) => void;

const EXPAND_ALL_LIMIT = 200;

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const byName = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function canRange(source: Source): boolean {
  if (!source.url || source.blob) return false;
  try {
    return /^https?:$/.test(new URL(source.url, location.href).protocol);
  } catch {
    return false;
  }
}

function buildTree(files: ZipEntry[]): Folder {
  const folder = (name: string): Folder => ({
    name,
    folders: new Map(),
    files: [],
    size: 0,
    packed: 0,
    count: 0,
  });
  const root = folder('');
  for (const entry of files) {
    const parts = entry.name.split('/');
    parts.pop();
    let at = root;
    const chain = [root];
    for (const part of parts) {
      if (!part) continue;
      let next = at.folders.get(part);
      if (!next) at.folders.set(part, (next = folder(part)));
      at = next;
      chain.push(at);
    }
    at.files.push(entry);
    for (const f of chain) {
      f.size += entry.size;
      f.packed += entry.compressedSize;
      f.count++;
    }
  }
  return root;
}

function asOpenError(err: unknown): PreviewError {
  if (err instanceof PreviewError) return err;
  if (err instanceof DOMException && err.name === 'AbortError') return toPreviewError(err);
  return new PreviewError('DECODE', 'This archive could not be opened.', {
    cause: err,
    hint: 'Only ZIP-based archives can be listed. RAR, 7z and tar are not supported.',
  });
}

/** ZIP archives: a browsable tree whose files open in a nested preview. */
export default async function archiveViewer(ctx: ViewerContext): Promise<ViewerInstance> {
  const { source, container, signal, config } = ctx;
  const d = disposer();
  const maxBytes = source.maxBytes ?? config.maxBytes;

  let reader: RandomAccess | null = null;
  let ranged = false;

  const download = async (sig: AbortSignal, onProgress: Progress): Promise<RandomAccess> => {
    const blob = await source.toBlob({ signal: sig, onProgress });
    ranged = false;
    return (reader = blobReader(blob));
  };

  if (canRange(source)) {
    ctx.setStatus('Reading archive…');
    try {
      reader = await openRangeReader(source.url, {
        headers: source.headers,
        credentials: source.credentials,
        signal,
      });
      ranged = true;
    } catch (err) {
      if (!(err instanceof RangeUnavailable)) throw toPreviewError(err);
    }
  }

  let all: ZipEntry[] | null = null;
  try {
    if (reader) {
      try {
        all = await listZip(reader);
      } catch (err) {
        if (!(err instanceof RangeUnavailable)) throw err;
      }
    }
    if (!all) {
      ctx.setStatus('Downloading…');
      all = await listZip(await download(signal, ctx.setProgress));
    }
  } catch (err) {
    throw asOpenError(err);
  }
  if (signal.aborted) throw new DOMException('aborted', 'AbortError');

  const files = all.filter((f) => !f.dir);
  if (!files.length) throw new PreviewError('EMPTY', 'This archive is empty.');

  const tree = buildTree(files);
  const countLabel = `${files.length.toLocaleString()} ${files.length === 1 ? 'file' : 'files'}`;
  const expandAll = files.length <= EXPAND_ALL_LIMIT;

  const root = el('div', { class: 'fp-archive' });
  const listView = el('div', { class: 'fp-viewport fp-viewport--list' });
  const backBtn = el('button', {
    class: 'fp-archive-back',
    type: 'button',
    'aria-label': `Back to ${source.name}`,
    html: icon('back'),
  });
  backBtn.append(el('span', { text: 'Back' }));
  const crumbs = el('ol', { class: 'fp-crumbs' });
  const saveBtn = el('button', {
    class: 'fp-tool',
    type: 'button',
    title: 'Download this file',
    'aria-label': 'Download this file',
    html: icon('download'),
  });
  const pane = el('div', { class: 'fp-archive-pane' });
  const entryView = el('div', { class: 'fp-archive-entry', hidden: true }, [
    el('div', { class: 'fp-archive-bar' }, [
      backBtn,
      el('nav', { class: 'fp-crumbnav', 'aria-label': 'Location in archive' }, [crumbs]),
      saveBtn,
    ]),
    pane,
  ]);
  root.append(listView, entryView);

  let entryAbort: AbortController | null = null;
  let nested: FilePreviewElement | null = null;
  let current: File | null = null;
  let lastRow: HTMLElement | null = null;
  let savedScroll = 0;

  const extract = async (entry: ZipEntry, sig: AbortSignal, onProgress: Progress) => {
    const opts = { maxBytes, signal: sig };
    if (reader) {
      try {
        return await readEntry(reader, entry, opts);
      } catch (err) {
        if (!(err instanceof RangeUnavailable)) throw err;
      }
    }
    return readEntry(await download(sig, onProgress), entry, opts);
  };

  const setCrumbs = (path: string): void => {
    const parts = path.split('/').filter(Boolean);
    crumbs.replaceChildren(
      el('li', { text: source.name }),
      ...parts.map((part, i) =>
        el('li', i === parts.length - 1 ? { text: part, 'aria-current': 'page' } : { text: part }),
      ),
    );
    crumbs.title = path;
  };

  const releaseNested = (): void => {
    entryAbort?.abort();
    entryAbort = null;
    nested?.remove();
    nested?.source?.destroy();
    nested = null;
    current = null;
    pane.replaceChildren();
  };

  const showList = (): void => {
    releaseNested();
    entryView.hidden = true;
    listView.hidden = false;
    listView.scrollTop = savedScroll;
    lastRow?.focus({ preventScroll: true });
    ctx.setStatus(countLabel);
  };

  const openEntry = async (entry: ZipEntry, row: HTMLElement): Promise<void> => {
    if (!listView.hidden) savedScroll = listView.scrollTop;
    releaseNested();
    lastRow = row;
    const ac = new AbortController();
    entryAbort = ac;
    listView.hidden = true;
    entryView.hidden = false;
    setCrumbs(entry.name);
    saveBtn.disabled = true;
    backBtn.focus({ preventScroll: true });

    const loader = loadingPanel();
    loader.setStatus('Extracting…');
    pane.append(loader.node);
    ctx.setStatus('');

    try {
      const bytes = await extract(entry, ac.signal, loader.setProgress);
      if (ac.signal.aborted) return;
      const name = baseName(entry.name);
      current = new File([bytes as BlobPart], name, { type: describe({ name }).mime });
      const rootNode = container.getRootNode();
      const host = rootNode instanceof ShadowRoot ? rootNode.host : null;
      const view = document.createElement('file-preview') as FilePreviewElement;
      view.className = 'fp-archive-nested';
      view.setAttribute('inline', '');
      view.setAttribute('toolbar', 'false');
      const theme = host?.getAttribute('chrome') === 'modal' ? 'dark' : host?.getAttribute('theme');
      if (theme) view.setAttribute('theme', theme);
      for (const type of ['fp-load', 'fp-error', 'fp-close']) {
        view.addEventListener(type, (e) => e.stopPropagation());
      }
      view.file = current;
      nested = view;
      pane.replaceChildren(view);
      saveBtn.disabled = false;
    } catch (err) {
      if (ac.signal.aborted) return;
      const pe = toPreviewError(err);
      pane.replaceChildren(
        errorPanel(pe, null, {
          onRetry: pe.code === 'UNSUPPORTED' ? null : () => void openEntry(entry, row),
        }),
      );
    }
  };

  backBtn.addEventListener('click', showList);
  entryView.setAttribute('data-fp-escape', '');
  entryView.addEventListener('fp-escape', showList);
  entryView.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      showList();
    }
  });
  saveBtn.addEventListener('click', () => {
    if (!current) return;
    const url = URL.createObjectURL(current);
    const a = el('a', { href: url, download: current.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  });
  d.add(releaseNested);

  const sizeCells = (size: number, packed: number): HTMLElement[] => [
    el('span', { class: 'fp-filesize', text: formatBytes(size) || '0 B' }),
    el('span', { class: 'fp-filesize fp-filepacked', text: formatBytes(packed) || '0 B' }),
  ];

  const renderFolder = (folder: Folder, depth: number): HTMLElement => {
    const list = el('ul', { class: 'fp-filelist' });
    for (const sub of [...folder.folders.values()].sort((a, b) => byName(a.name, b.name))) {
      const open = expandAll || depth === 0;
      const children = renderFolder(sub, depth + 1);
      children.hidden = !open;
      const row = el(
        'button',
        {
          class: 'fp-filerow fp-filerow--dir',
          type: 'button',
          'aria-expanded': String(open),
          'aria-label': `${sub.name}, folder, ${sub.count.toLocaleString()} ${sub.count === 1 ? 'file' : 'files'}`,
          onClick: () => {
            const next = row.getAttribute('aria-expanded') !== 'true';
            row.setAttribute('aria-expanded', String(next));
            children.hidden = !next;
          },
        },
        [
          el('span', { class: 'fp-filechev', html: icon('next') }),
          el('span', { class: 'fp-fileicon fp-fileicon--dir', html: icon('folder') }),
          el('span', { class: 'fp-filename', text: sub.name }),
          ...sizeCells(sub.size, sub.packed),
        ],
      );
      row.style.setProperty('--fp-depth', String(depth));
      list.append(el('li', {}, [row, children]));
    }
    for (const entry of folder.files.sort((a, b) => byName(a.name, b.name))) {
      const base = baseName(entry.name);
      const row = el(
        'button',
        {
          class: 'fp-filerow',
          type: 'button',
          title: entry.name,
          'aria-label': `${base}, ${formatBytes(entry.size) || '0 B'}`,
          onClick: () => void openEntry(entry, row),
        },
        [
          el('span', {
            class: 'fp-fileicon',
            text: (extensionOf(base) || '?').slice(0, 4).toUpperCase(),
          }),
          el('span', { class: 'fp-filename', text: base }),
          ...sizeCells(entry.size, entry.compressedSize),
        ],
      );
      row.style.setProperty('--fp-depth', String(depth));
      list.append(el('li', {}, [row]));
    }
    return list;
  };

  const summary =
    `${countLabel}, ` +
    `${formatBytes(tree.size) || '0 B'} uncompressed. Select a file to preview it.` +
    (ranged ? ' Only the files you open are downloaded.' : '');

  listView.append(
    el('div', { class: 'fp-notice', text: summary }),
    el('div', { class: 'fp-filehead', 'aria-hidden': 'true' }, [
      el('span', { class: 'fp-filename', text: 'Name' }),
      el('span', { class: 'fp-filesize', text: 'Size' }),
      el('span', { class: 'fp-filesize fp-filepacked', text: 'Packed' }),
    ]),
    renderFolder(tree, 0),
  );

  container.append(root);
  ctx.setStatus(countLabel);

  return { element: root, destroy: () => d.run() };
}
