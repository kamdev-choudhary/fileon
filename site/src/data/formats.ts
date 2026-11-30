/** Hue groups. Each one owns a colour that the whole site reuses. */
export type Category = 'doc' | 'sheet' | 'image' | 'media' | 'code' | 'archive' | 'font';

export interface FormatRow {
  name: string;
  cat: Category;
  exts: string[];
  engine: string;
  /** Plain-language honesty about how close the preview is to the original. */
  fidelity: string;
  /** Leading bytes that identify the format, as hex. Absent for plain text. */
  sig?: string;
  /** Where the signature starts, when it is not byte 0. */
  sigAt?: number;
}

export const FORMATS: FormatRow[] = [
  {
    name: 'Images',
    cat: 'image',
    exts: ['png', 'jpg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico', 'tiff'],
    engine: 'Native decoding, with zoom and pan',
    fidelity: 'exact',
    sig: '89 50 4E 47',
  },
  {
    name: 'PDF',
    cat: 'doc',
    exts: ['pdf'],
    engine: 'pdf.js, rendered one page at a time',
    fidelity: 'exact',
    sig: '25 50 44 46',
  },
  {
    name: 'Word',
    cat: 'doc',
    exts: ['docx', 'docm'],
    engine: 'mammoth, mapped to semantic HTML',
    fidelity: 'approximate',
    sig: '50 4B 03 04',
  },
  {
    name: 'Legacy Word',
    cat: 'doc',
    exts: ['doc'],
    engine: 'Built-in OLE2 reader, no dependency',
    fidelity: 'text only',
    sig: 'D0 CF 11 E0',
  },
  {
    name: 'PowerPoint',
    cat: 'doc',
    exts: ['pptx', 'pptm'],
    engine: 'Built-in OOXML reader',
    fidelity: 'content only',
    sig: '50 4B 03 04',
  },
  {
    name: 'Spreadsheets',
    cat: 'sheet',
    exts: ['xlsx', 'xlsm'],
    engine: 'Built-in OpenXML parser',
    fidelity: 'values',
    sig: '50 4B 03 04',
  },
  {
    name: 'Legacy sheets',
    cat: 'sheet',
    exts: ['xls', 'ods'],
    engine: 'SheetJS, supplied by you',
    fidelity: 'opt-in',
    sig: 'D0 CF 11 E0',
  },
  {
    name: 'Delimited text',
    cat: 'sheet',
    exts: ['csv', 'tsv'],
    engine: 'Built-in RFC 4180 parser',
    fidelity: 'exact',
  },
  {
    name: 'Markdown',
    cat: 'code',
    exts: ['md', 'markdown', 'mdx'],
    engine: 'marked, sanitised with DOMPurify',
    fidelity: 'rendered',
  },
  {
    name: 'Code',
    cat: 'code',
    exts: ['ts', 'js', 'py', 'go', 'rs', 'java', 'sql', 'yaml', '+40 more'],
    engine: 'highlight.js',
    fidelity: 'highlighted',
  },
  {
    name: 'Structured data',
    cat: 'code',
    exts: ['json', 'jsonl', 'geojson'],
    engine: 'Built-in, pretty-printed',
    fidelity: 'exact',
  },
  {
    name: 'Video',
    cat: 'media',
    exts: ['mp4', 'webm', 'mov', 'ogv'],
    engine: 'Native player, streamed not buffered',
    fidelity: 'exact',
    sig: '66 74 79 70',
    sigAt: 4,
  },
  {
    name: 'Audio',
    cat: 'media',
    exts: ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'opus'],
    engine: 'Native player',
    fidelity: 'exact',
    sig: '49 44 33',
  },
  {
    name: 'Archives',
    cat: 'archive',
    exts: ['zip', 'jar'],
    engine: 'JSZip, listed not extracted',
    fidelity: 'file listing',
    sig: '50 4B 03 04',
  },
  {
    name: 'Fonts',
    cat: 'font',
    exts: ['woff', 'woff2', 'ttf', 'otf'],
    engine: 'FontFace, shown as a live specimen',
    fidelity: 'specimen',
    sig: '77 4F 46 32',
  },
];

export interface SampleFile {
  file: string;
  label: string;
  cat: Category;
}

/** Generated into `public/samples` by `pnpm run samples`. */
export const SAMPLES: SampleFile[] = [
  { file: 'sample.pdf', label: 'PDF', cat: 'doc' },
  { file: 'sample.docx', label: 'Word', cat: 'doc' },
  { file: 'sample.pptx', label: 'Slides', cat: 'doc' },
  { file: 'sample.csv', label: 'CSV', cat: 'sheet' },
  { file: 'sample.png', label: 'Image', cat: 'image' },
  { file: 'sample.svg', label: 'Vector', cat: 'image' },
  { file: 'sample.md', label: 'Markdown', cat: 'code' },
  { file: 'sample.json', label: 'JSON', cat: 'code' },
  { file: 'sample.js', label: 'JavaScript', cat: 'code' },
  { file: 'sample.zip', label: 'Archive', cat: 'archive' },
];

/** The subset the inline viewer switches between. */
export const INLINE_SET: SampleFile[] = [
  { file: 'sample.pdf', label: 'PDF', cat: 'doc' },
  { file: 'sample.md', label: 'Markdown', cat: 'code' },
  { file: 'sample.csv', label: 'CSV', cat: 'sheet' },
  { file: 'sample.docx', label: 'Word', cat: 'doc' },
  { file: 'sample.png', label: 'Image', cat: 'image' },
  { file: 'sample.js', label: 'JavaScript', cat: 'code' },
];

export const extOf = (file: string): string => (file.split('.').pop() ?? '?').toLowerCase();

/** Signatures the hero inspector recognises. Order matters: first match wins. */
export interface Signature {
  name: string;
  cat: Category;
  at: number;
  bytes: number[];
}

export const SIGNATURES: Signature[] = [
  { name: 'PDF', cat: 'doc', at: 0, bytes: [0x25, 0x50, 0x44, 0x46] },
  { name: 'PNG', cat: 'image', at: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { name: 'JPEG', cat: 'image', at: 0, bytes: [0xff, 0xd8, 0xff] },
  { name: 'GIF', cat: 'image', at: 0, bytes: [0x47, 0x49, 0x46, 0x38] },
  { name: 'WebP', cat: 'image', at: 8, bytes: [0x57, 0x45, 0x42, 0x50] },
  { name: 'ZIP container', cat: 'archive', at: 0, bytes: [0x50, 0x4b, 0x03, 0x04] },
  {
    name: 'Legacy Office',
    cat: 'doc',
    at: 0,
    bytes: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
  },
  { name: 'MP4 or MOV', cat: 'media', at: 4, bytes: [0x66, 0x74, 0x79, 0x70] },
  { name: 'WebM', cat: 'media', at: 0, bytes: [0x1a, 0x45, 0xdf, 0xa3] },
  { name: 'MP3', cat: 'media', at: 0, bytes: [0x49, 0x44, 0x33] },
  { name: 'Ogg', cat: 'media', at: 0, bytes: [0x4f, 0x67, 0x67, 0x53] },
  { name: 'FLAC', cat: 'media', at: 0, bytes: [0x66, 0x4c, 0x61, 0x43] },
  { name: 'WAV', cat: 'media', at: 8, bytes: [0x57, 0x41, 0x56, 0x45] },
  { name: 'WOFF', cat: 'font', at: 0, bytes: [0x77, 0x4f, 0x46, 0x46] },
  { name: 'WOFF2', cat: 'font', at: 0, bytes: [0x77, 0x4f, 0x46, 0x32] },
  { name: 'OpenType', cat: 'font', at: 0, bytes: [0x4f, 0x54, 0x54, 0x4f] },
];

export function matchSignature(head: Uint8Array): Signature | null {
  return SIGNATURES.find((s) => s.bytes.every((b, i) => head[s.at + i] === b)) ?? null;
}

/** Printable ASCII for a hex dump, '.' otherwise. */
export const asciiOf = (b: number): string =>
  b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.';
