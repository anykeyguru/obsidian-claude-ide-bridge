'use strict';

// The Word viewer page. It runs inside the sandboxed frame, never in
// Obsidian's window: docx-preview builds markup from the document's XML (and
// writes some of it with innerHTML), so a crafted file must only ever reach an
// opaque-origin page. Bundled into a single inline script at build time.

const { renderAsync } = require('docx-preview');

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.1;
const SELECTION_DELAY_MS = 100;
const FIT_MARGIN_PX = 40;

const clampZoom = (z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));

// 1-based numbers of the pages a selection starts and ends on.
function pagesOf(sel) {
  const pageOf = (node) => {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const page = el && el.closest('[data-page-number]');
    return page ? Number(page.getAttribute('data-page-number')) : 1;
  };
  const a = pageOf(sel.anchorNode);
  const b = pageOf(sel.focusNode);
  return [Math.min(a, b), Math.max(a, b)];
}

function viewer(doc, post) {
  const bar = doc.body.appendChild(doc.createElement('div'));
  bar.className = 'bar';
  const button = (text, title, onClick) => {
    const b = bar.appendChild(doc.createElement('button'));
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', onClick);
    return b;
  };
  const viewport = doc.body.appendChild(doc.createElement('div'));
  viewport.className = 'viewport';
  const content = viewport.appendChild(doc.createElement('div'));
  content.className = 'content';

  let zoom = 1;
  let level = null;
  // CSS zoom, not a transform: zoom changes the layout box, so the viewport
  // gets scrollbars in both directions when the page outgrows it.
  const setZoom = (z) => {
    zoom = clampZoom(z);
    content.style.zoom = String(zoom);
    level.textContent = `${Math.round(zoom * 100)}%`;
  };
  const fitWidth = () => {
    const page = content.querySelector('[data-page-number]');
    if (!page) return;
    const width = page.getBoundingClientRect().width / zoom;
    if (width > 0) setZoom((viewport.clientWidth - FIT_MARGIN_PX) / width);
  };

  button('−', 'Zoom out', () => setZoom(zoom - ZOOM_STEP));
  level = bar.appendChild(doc.createElement('span'));
  level.className = 'level';
  button('+', 'Zoom in', () => setZoom(zoom + ZOOM_STEP));
  button('100%', 'Actual size', () => setZoom(1));
  button('Fit width', 'Fit page width', fitWidth);
  setZoom(1);

  viewport.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setZoom(zoom + (e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
  }, { passive: false });
  doc.addEventListener('keydown', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    const step = { '=': ZOOM_STEP, '+': ZOOM_STEP, '-': -ZOOM_STEP }[e.key];
    if (step) setZoom(zoom + step);
    else if (e.key === '0') setZoom(1);
    else return;
    e.preventDefault();
  });

  let timer = null;
  doc.addEventListener('selectionchange', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const sel = doc.getSelection();
      const text = String(sel);
      post({ frameSelection: text, framePages: text.trim() ? pagesOf(sel) : null });
    }, SELECTION_DELAY_MS);
  });

  return {
    get zoom() { return zoom; },
    setZoom,
    fitWidth,
    async render(bytes) {
      content.replaceChildren();
      await renderAsync(bytes, content, doc.head, {
        className: 'docx',
        inWrapper: true,
        ignoreLastRenderedPageBreak: true,
        renderAltChunks: false,
      });
      content.querySelectorAll('section.docx').forEach((page, i) => page.setAttribute('data-page-number', String(i + 1)));
    },
  };
}

// Entry point inside the frame: wait for the bytes from the plugin, render,
// report the outcome.
function boot(win) {
  const post = (m) => win.parent.postMessage(m, '*');
  const view = viewer(win.document, post);
  win.addEventListener('message', (e) => {
    if (e.source !== win.parent || !e.data || !ArrayBuffer.isView(e.data.docx)) return;
    view.render(e.data.docx).then(
      () => post({ docxRendered: true }),
      (err) => post({ docxError: String((err && err.message) || err) }),
    );
  });
  post({ docxReady: true });
}

module.exports = { viewer, boot, pagesOf, clampZoom };
