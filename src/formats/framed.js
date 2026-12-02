'use strict';

const { sandboxFrame } = require('./frame');

/* global FRAME_SCRIPTS */
// Viewer pages per format (src/frames), bundled and inlined by the build.
// Missing when the sources run unbundled, as in tests.
const frameScript = (id) => (typeof FRAME_SCRIPTS === 'object' && FRAME_SCRIPTS[id]) || '';

// Scripts run inline; nothing may be fetched: no network, no vault paths.
// Images and fonts the renderer makes itself come as blob: or data: URLs.
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:";

function framePage(id) {
  // Nothing in the bundle may end the inline script early.
  const script = frameScript(id).replaceAll('</script', '<\\/script');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"></head><body><script>${script}</script></body></html>`;
}

// Renders text, or a binary file read whole, inside a sandboxed frame with
// scripts but no same origin. The page loads once; later content (an edit,
// a change on disk) is sent to it, so zoom and scroll survive.
function mountFramed(host, id, maxBytes) {
  const frame = sandboxFrame(host, 'allow-scripts');
  let loaded = false;
  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });
  const pending = new Map();
  let seq = 0;

  const onMessage = (e) => {
    if (!frame.isConnected) {
      window.removeEventListener('message', onMessage);
      return;
    }
    const data = e.data;
    if (e.source !== frame.contentWindow || !data) return;
    if (data.frameReady) markReady();
    if (typeof data.frameDone === 'number' && pending.has(data.frameDone)) {
      const { resolve, reject } = pending.get(data.frameDone);
      pending.delete(data.frameDone);
      if (typeof data.error === 'string') reject(new Error(data.error));
      else resolve();
    }
  };
  window.addEventListener('message', onMessage);

  return {
    frame,
    async update(content, file, isCurrent) {
      let payload = content;
      if (typeof content !== 'string') {
        const size = await content.size();
        if (size > maxBytes) {
          throw new Error(`File is ${Math.round(size / (1024 * 1024))} MB, over the ${maxBytes / (1024 * 1024)} MB limit`);
        }
        payload = await content.read(0, size);
      }
      if (!isCurrent()) return;
      if (!loaded) {
        loaded = true;
        frame.srcdoc = framePage(id);
      }
      await ready;
      if (!isCurrent()) return;
      seq += 1;
      const n = seq;
      await new Promise((resolve, reject) => {
        pending.set(n, { resolve, reject });
        frame.contentWindow.postMessage({ frameRender: n, content: payload }, '*');
      });
    },
  };
}

module.exports = { mountFramed, framePage, CSP };
