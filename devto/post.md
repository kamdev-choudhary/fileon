---
title: I built a web component that previews almost any file in the browser
published: false
description: PDFs, Word, Excel, PowerPoint, images, video, code and ZIPs in one custom element. About 18 kB to start, nothing uploaded, no framework required.
tags: webdev, javascript, webcomponents, opensource
cover_image: https://raw.githubusercontent.com/kamdev-choudhary/fileon/dc7bc85687d3b3af8c50759818119a596741b8bc/devto/images/00-cover.png
---

Every app that accepts uploads eventually gets the same ticket: _"Can users see the file before they download it?"_

The usual answers all have a catch. Embedding Google's or Microsoft's viewer means sending your users' files to a third party. pdf.js handles PDFs and nothing else. Gluing together a PDF library, a Word converter, a spreadsheet parser and a syntax highlighter works, until your bundle is 2 MB and every format has its own loading state, error handling and toolbar.

So I built **[fileon](https://www.npmjs.com/package/fileon)**: one web component that previews PDFs, Office documents, spreadsheets, images, video, audio, code, Markdown, archives and fonts, entirely in the browser.

```js
import { openPreview } from 'fileon';

openPreview('https://example.com/report.pdf');
```

That's the whole integration for the common case. Here's what it looks like with a few different files.

![An image open in the full-screen viewer, with frosted glass controls over a blurred glow of the image's own colours](https://raw.githubusercontent.com/kamdev-choudhary/fileon/dc7bc85687d3b3af8c50759818119a596741b8bc/devto/images/02-modal-image.png)

![A two-page PDF in the viewer, with page and zoom controls in a floating bar](https://raw.githubusercontent.com/kamdev-choudhary/fileon/dc7bc85687d3b3af8c50759818119a596741b8bc/devto/images/03-modal-pdf.png)

![A Word document converted to clean HTML, with a notice saying six formatting features were simplified](https://raw.githubusercontent.com/kamdev-choudhary/fileon/dc7bc85687d3b3af8c50759818119a596741b8bc/devto/images/04-modal-word.png)

![A JavaScript file with syntax highlighting and line numbers](https://raw.githubusercontent.com/kamdev-choudhary/fileon/dc7bc85687d3b3af8c50759818119a596741b8bc/devto/images/06-modal-code.png)

## Using it

Install it:

```bash
npm i fileon
```

**Full-screen modal**, from a URL, a `File`, a `Blob`, an `ArrayBuffer` or a data URI:

```js
import { openPreview } from 'fileon';

// From a file input
input.addEventListener('change', (e) => openPreview(e.target.files[0]));

// A gallery: arrow keys move between files
openPreview([fileA, fileB, fileC], { index: 1 });
```

**Inline in the page**, as a plain HTML element:

```html
<script type="module">
  import 'fileon';
</script>

<file-preview src="/docs/handbook.pdf" bordered></file-preview>
```

![The same component embedded inline in a page, with a list of sample files beside it](https://raw.githubusercontent.com/kamdev-choudhary/fileon/dc7bc85687d3b3af8c50759818119a596741b8bc/devto/images/11-inline.png)

**In React** (or Vue, Svelte, Angular) there's no wrapper package. It's a custom element, so you assign the file as a property:

```jsx
import 'fileon';
import { useEffect, useRef } from 'react';

export function Preview({ file }) {
  const ref = useRef(null);
  // A property, not an attribute: React would turn a File into "[object File]".
  useEffect(() => {
    ref.current.file = file;
  }, [file]);
  return <file-preview ref={ref} bordered style={{ '--fp-min-height': '520px' }} />;
}
```

Files behind authentication work too. Pass a descriptor with the headers the request needs:

```js
openPreview({
  url: 'https://api.example.com/files/8fa21c',
  name: 'Q3 report.xlsx',
  headers: { Authorization: `Bearer ${token}` },
});
```

## What it reads

![A table of supported formats, each with its extensions, the first bytes that identify it, the engine that renders it, and how faithful the preview is](https://raw.githubusercontent.com/kamdev-choudhary/fileon/dc7bc85687d3b3af8c50759818119a596741b8bc/devto/images/10-formats.png)

Images, PDF, video and audio render exactly. CSV, TSV and modern `.xlsx` spreadsheets open as a grid with no extra dependencies, as do code (highlighted), Markdown (sanitised), JSON (pretty-printed), ZIP (as a file listing) and fonts (as a live specimen).

Office documents deserve an honest note. They're converted **in the browser**, so nothing leaves the user's machine, but the result isn't pixel-perfect. Word becomes clean semantic HTML: headings, tables, bold and italic survive, page layout doesn't. PowerPoint gives you the text, images and speaker notes, not the slide design. The viewer says so on the document itself rather than pretending otherwise.

When exact rendering matters and the file is at a public URL, the toolbar can hand it to Microsoft's Office viewer. That sends the URL to Microsoft, so it's always a button the user clicks, never automatic.

## Four decisions that shaped it

### 1. Nothing loads until a file needs it

The entry bundle is about **18 kB gzipped**. pdf.js, the Word converter, the ZIP reader and every syntax-highlighting grammar live in separate chunks that download the first time someone opens that kind of file. A page that only ever previews images never downloads the PDF engine. Even highlighting is split per language: opening a `.js` file fetches the JavaScript grammar and nothing else.

Long PDFs are lazy too. Pages render as you scroll to them, and pages far off screen are released again, so a 400-page document costs about the same as a 2-page one.

### 2. Bytes before names

File extensions lie. Servers send the wrong `Content-Type`. Users rename things.

fileon checks a file's first bytes (its "magic numbers") before trusting the extension, and the extension before trusting the server. A PDF always starts with `%PDF`, a PNG with `89 50 4E 47`, every `.docx`, `.xlsx` and `.zip` with `PK`. So a PNG named `notes.txt` still opens as an image:

![A PNG file named actually-an-image.txt, correctly shown as an image](https://raw.githubusercontent.com/kamdev-choudhary/fileon/dc7bc85687d3b3af8c50759818119a596741b8bc/devto/images/09-mislabelled.png)

### 3. Failures are part of the design

A preview component spends a surprising amount of its life on files that are missing, blocked, corrupt, encrypted or too big. Each failure gets a typed code (`CORS`, `HTTP`, `PASSWORD`, `TOO_LARGE`, `DECODE` and so on), a message in plain language, and only the recovery actions that can actually help:

![A cross-origin error with three recovery buttons: try again, open in a new tab, and open in the Office viewer](https://raw.githubusercontent.com/kamdev-choudhary/fileon/dc7bc85687d3b3af8c50759818119a596741b8bc/devto/images/08-error-cors.png)

Your code can branch on the code instead of parsing message text:

```js
openPreview(url, {
  onError: ({ error }) => {
    if (error.code === 'CORS') reportMisconfiguredBucket(url);
  },
});
```

Anything with no viewer at all gets a clean download card, never a blank box.

### 4. It behaves inside other modals

Opening a preview from inside a Radix or shadcn `Dialog` is where many viewers break: the outer dialog steals focus back, swallows Escape, or closes when you click the preview.

fileon's modal is built on the native `<dialog>` element, so the browser puts it in the top layer above everything else and keeps focus inside it. It also stops the pointer, focus and scroll events those libraries listen for, so the dialog underneath stays open and gets focus back when the preview closes.

## Making it yours

Everything renders in a shadow root, so your page's CSS can't break it and its CSS can't leak out. Theme it with custom properties:

```css
file-preview {
  --fp-accent: #e11d48;
  --fp-radius: 6px;
}
```

And if you need a format it doesn't know, register your own viewer. It's lazy-loaded like the built-in ones:

```js
import { registerViewer } from 'fileon';

registerViewer({
  id: 'gpx',
  label: 'GPS track',
  match: (source) => (source.ext === 'gpx' ? 2 : 0),
  load: () => import('./gpx-viewer.js'),
});
```

```js
// gpx-viewer.js
export default async function ({ source, container }) {
  const xml = await source.text();
  const map = drawTrack(xml); // your rendering code
  container.append(map);
  return { element: map, destroy: () => map.remove() };
}
```

## Try it

The docs site has a live playground: drop any file from your computer onto the page and it opens right there, without being uploaded anywhere.

- **Live demo and docs:** [kamdev-choudhary.github.io/fileon](https://kamdev-choudhary.github.io/fileon/)
- **npm:** [npmjs.com/package/fileon](https://www.npmjs.com/package/fileon)
- **GitHub:** [github.com/kamdev-choudhary/fileon](https://github.com/kamdev-choudhary/fileon)

It's MIT licensed and written in TypeScript, with types generated from the source. If you try it on a file it handles badly, I'd love an issue with the file attached (or a description of it). Those reports are how the detection and the error messages got good.
