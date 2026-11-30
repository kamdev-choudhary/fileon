import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const WORKER_SPECIFIER = 'pdfjs-dist/build/pdf.worker.min.mjs';
const WORKER_FILE = 'pdf.worker.min.mjs';

/**
 * Ship the pdf.js worker as a real file beside the chunks instead of letting
 * library mode inline it as a 1.7 MB base64 string. The specifier becomes a
 * sibling URL, which Vite, webpack 5 and npm CDNs all resolve as an asset; a
 * path that does not exist at build time is left untouched by Vite.
 */
function pdfWorkerAsset(): Plugin {
  return {
    name: 'fileon:pdf-worker-asset',
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('/src/viewers/pdf.ts') || !code.includes(WORKER_SPECIFIER)) return null;
      return {
        code: code.replace(`'${WORKER_SPECIFIER}'`, `/* @vite-ignore */ './${WORKER_FILE}'`),
        map: null,
      };
    },
    // The ignore hint only silences this build; consumers' bundlers must still see the URL.
    renderChunk(code) {
      if (!code.includes(WORKER_FILE)) return null;
      return { code: code.replace(/\/\*\s*@vite-ignore\s*\*\/\s*/g, ''), map: null };
    },
    generateBundle() {
      const source = readFileSync(createRequire(import.meta.url).resolve(WORKER_SPECIFIER));
      this.emitFile({ type: 'asset', fileName: `chunks/${WORKER_FILE}`, source });
    },
  };
}

/**
 * Library build.
 *
 * ESM only, with code-splitting left ON: every heavy parser (pdf.js, SheetJS,
 * mammoth, JSZip, highlight.js) is reached through a dynamic `import()`, so it
 * lands in its own chunk and is only fetched by the browser when a file of that
 * type is actually previewed. Bundling them into one file would defeat that.
 *
 * Type declarations are NOT emitted here — `pnpm build:types` runs tsc against
 * tsconfig.build.json for that, so the published .d.ts tree is generated from
 * the source rather than hand-maintained.
 */
export default defineConfig({
  // The site's public/ folder must not be copied into the published package.
  publicDir: false,
  plugins: [pdfWorkerAsset()],
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    // Vite 8 bundles with rolldown/oxc; 'esbuild' would need a separate install.
    minify: 'oxc',
    // Off deliberately: the maps are dominated by pdf.js and mammoth internals
    // and would quadruple the tarball for something consumers rarely step into.
    sourcemap: false,
    lib: {
      entry: resolve(import.meta.dirname, 'src/index.ts'),
      formats: ['es'],
    },
    rollupOptions: {
      output: {
        entryFileNames: 'index.js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
