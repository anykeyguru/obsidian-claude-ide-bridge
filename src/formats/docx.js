'use strict';

const { sandboxFrame } = require('./frame');
const { MAX_DOCX_BYTES } = require('../limits');

/* global DOCX_FRAME_SCRIPT */
// The bundled viewer (docx-frame.js with docx-preview and jszip), inlined by
// the build. Missing when the sources run unbundled, as in tests.
const frameScript = () => (typeof DOCX_FRAME_SCRIPT === 'string' ? DOCX_FRAME_SCRIPT : '');

const FRAME_CSS = `
html, body { margin: 0; height: 100%; }
body { display: flex; flex-direction: column; background: #6b6b6b; font: 13px system-ui, sans-serif; }
.bar { display: flex; align-items: center; gap: 4px; padding: 6px 8px; background: #2b2b2b; color: #ddd; }
.bar button { font: inherit; padding: 2px 8px; }
.level { min-width: 48px; text-align: center; }
.viewport { flex: 1; min-height: 0; overflow: auto; }
.content { width: max-content; min-width: 100%; }
.docx-wrapper { background: transparent !important; }
`;

function framePage() {
  // Nothing in the document may end the inline script early.
  const script = frameScript().replaceAll('</script', '<\\/script');
  return `<!doctype html><html><head><meta charset="utf-8"><style>${FRAME_CSS}</style></head><body><script>${script}</script></body></html>`;
}

// The viewer runs in a frame with scripts but no same origin: whatever the
// document smuggles into the markup stays away from Obsidian and the vault.
function mount(host) {
  const frame = sandboxFrame(host, 'allow-scripts');
  let waiting = null;

  const onMessage = (e) => {
    if (!frame.isConnected) {
      window.removeEventListener('message', onMessage);
      return;
    }
    if (e.source !== frame.contentWindow || !e.data || !waiting) return;
    if (e.data.docxReady) waiting.ready();
    else if (e.data.docxRendered) waiting.done();
    else if (typeof e.data.docxError === 'string') waiting.fail(new Error(e.data.docxError));
  };
  window.addEventListener('message', onMessage);

  return {
    frame,
    async update(reader, file, isCurrent) {
      const size = await reader.size();
      if (size > MAX_DOCX_BYTES) {
        throw new Error(`Word file is ${Math.round(size / (1024 * 1024))} MB, over the ${MAX_DOCX_BYTES / (1024 * 1024)} MB limit`);
      }
      const bytes = await reader.read(0, size);
      if (!isCurrent()) return;
      if (waiting) waiting.fail(new Error('superseded'));
      await new Promise((resolve, reject) => {
        waiting = {
          ready: () => frame.contentWindow.postMessage({ docx: bytes }, '*'),
          done: () => { waiting = null; resolve(); },
          fail: (err) => { waiting = null; reject(err); },
        };
        frame.srcdoc = framePage();
      }).catch((err) => {
        if (err.message !== 'superseded') throw err;
      });
    },
  };
}

module.exports = {
  id: 'docx',
  extensions: ['docx'],
  icon: 'file-type',
  binary: true,
  mount,
  framePage,
};
