'use strict';

// The page inside a sandboxed viewer frame: a zoom toolbar, a scrolling
// viewport and the format's renderer. It runs with an opaque origin and a
// Content-Security-Policy that blocks every request, never in Obsidian's
// window: renderers build markup from file content, and a crafted file must
// only ever reach this page. Bundled per format into one inline script.

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.1;
const SELECTION_DELAY_MS = 100;
const FIT_MARGIN_PX = 40;

const BASE_CSS = `
html, body { margin: 0; height: 100%; }
body { display: flex; flex-direction: column; background: #6b6b6b; font: 13px system-ui, sans-serif; }
.bar { display: flex; align-items: center; gap: 4px; padding: 6px 8px; background: #2b2b2b; color: #ddd; }
.bar button { font: inherit; padding: 2px 8px; }
.level { min-width: 48px; text-align: center; }
.viewport { flex: 1; min-height: 0; overflow: auto; }
.content { width: max-content; min-width: 100%; }
`;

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

// `render(content, el, doc)` fills `el`; pages it marks with data-page-number
// are what "Fit width" measures and what selections are reported against.
function viewer(doc, post, render) {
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
    async render(data) {
      const { scrollTop, scrollLeft } = viewport;
      content.replaceChildren();
      await render(data, content, doc);
      viewport.scrollTop = scrollTop;
      viewport.scrollLeft = scrollLeft;
    },
  };
}

// Entry point inside the frame: announce readiness, render each content the
// plugin sends (text or bytes), answer with the request's number.
function boot(win, render, css = '') {
  const style = win.document.head.appendChild(win.document.createElement('style'));
  style.textContent = BASE_CSS + css;
  const post = (m) => win.parent.postMessage(m, '*');
  const view = viewer(win.document, post, render);
  win.addEventListener('message', (e) => {
    const data = e.data;
    if (e.source !== win.parent || !data || typeof data.frameRender !== 'number') return;
    const content = data.content;
    if (typeof content !== 'string' && !ArrayBuffer.isView(content)) return;
    view.render(content).then(
      () => post({ frameDone: data.frameRender }),
      (err) => post({ frameDone: data.frameRender, error: String((err && err.message) || err) }),
    );
  });
  post({ frameReady: true });
}

module.exports = { viewer, boot, pagesOf, clampZoom };
