'use strict';

const { settle } = require('./support/setup');

// docx-preview parses the document's XML with the browser's parser.
global.DOMParser = window.DOMParser;
global.XMLSerializer = window.XMLSerializer;
global.Node = window.Node;

const assert = require('node:assert/strict');
const { test } = require('node:test');
const JSZip = require('jszip');

const { formatFor } = require('../src/formats');
const docx = require('../src/formats/docx');
const { viewer, boot, pagesOf, clampZoom } = require('../src/formats/docx-frame');
const { MAX_DOCX_BYTES } = require('../src/limits');

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

// The smallest file Word itself would open: one paragraph per argument.
async function makeDocx(...paragraphs) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  const body = paragraphs.map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join('');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'uint8array' });
}

function freshDoc() {
  const doc = document.implementation.createHTMLDocument('frame');
  return doc;
}

const readerOf = (bytes, size = bytes.length) => ({ size: async () => size, read: async () => bytes });

test('docx opens in the binary view', () => {
  const f = formatFor('DOCX');
  assert.equal(f.id, 'docx');
  assert.equal(f.binary, true);
});

test('the viewer frame runs scripts without the same origin', () => {
  const host = document.body.appendChild(document.createElement('div'));
  const { frame } = docx.mount(host);
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts');
  host.remove();
});

test('the inline viewer script cannot be closed by its own content', () => {
  global.DOCX_FRAME_SCRIPT = 'var s = "</script><b>";';
  try {
    const page = docx.framePage();
    assert.equal(page.match(/<\/script/g).length, 1);
    assert.ok(page.includes('<\\/script><b>'));
  } finally {
    delete global.DOCX_FRAME_SCRIPT;
  }
});

test('a file over the limit is refused before it is read', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const renderer = docx.mount(host);
  const reader = { size: async () => MAX_DOCX_BYTES + 1, read: async () => assert.fail('must not read') };
  await assert.rejects(renderer.update(reader, null, () => true), /over the 64 MB limit/);
  host.remove();
});

test('the bytes go to the frame once it is ready, and its outcome ends the update', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const renderer = docx.mount(host);
  const win = renderer.frame.contentWindow;
  const sent = [];
  win.postMessage = (m) => sent.push(m);
  const from = (data, source = win) => window.dispatchEvent(new window.MessageEvent('message', { data, source }));
  const bytes = new Uint8Array([1, 2, 3]);

  let done = false;
  const ok = renderer.update(readerOf(bytes), null, () => true).then(() => { done = true; });
  await settle();
  from({ docxRendered: true }, {}); // a stranger
  from({ docxReady: true });
  assert.deepEqual(sent, [{ docx: bytes }]);
  await settle();
  assert.equal(done, false);
  from({ docxRendered: true });
  await ok;

  const failed = renderer.update(readerOf(bytes), null, () => true);
  await settle();
  from({ docxError: 'broken file' });
  await assert.rejects(failed, /broken file/);
  host.remove();
});

test('the viewer renders pages, numbers them and keeps the text selectable', async () => {
  const doc = freshDoc();
  const v = viewer(doc, () => {});
  await v.render(await makeDocx('Hello', 'World'));
  const pages = doc.querySelectorAll('section.docx');
  assert.equal(pages.length, 1);
  assert.equal(pages[0].getAttribute('data-page-number'), '1');
  assert.match(pages[0].textContent, /Hello.*World/);
});

test('zoom is laid out with CSS zoom and stays within bounds', () => {
  const doc = freshDoc();
  const v = viewer(doc, () => {});
  const content = doc.querySelector('.content');
  const level = doc.querySelector('.level');
  const [out, inc, reset] = doc.querySelectorAll('button');
  inc.click();
  assert.equal(v.zoom, 1.1);
  assert.equal(content.style.zoom, '1.1');
  assert.equal(content.style.transform, '');
  assert.equal(level.textContent, '110%');
  reset.click();
  for (let i = 0; i < 20; i += 1) out.click();
  assert.equal(v.zoom, 0.25);
  assert.equal(clampZoom(99), 4);
});

test('ctrl + wheel zooms, a plain wheel scrolls', () => {
  const doc = freshDoc();
  const v = viewer(doc, () => {});
  const viewport = doc.querySelector('.viewport');
  const wheel = (init) => viewport.dispatchEvent(new window.WheelEvent('wheel', { cancelable: true, ...init }));
  wheel({ deltaY: -1 });
  assert.equal(v.zoom, 1);
  wheel({ deltaY: -1, ctrlKey: true });
  assert.equal(v.zoom, 1.1);
});

test('a selection is reported with the pages it spans', async () => {
  const doc = freshDoc();
  doc.body.innerHTML = '<section data-page-number="2"><p id="a">one</p></section><section data-page-number="4"><p id="b">two</p></section>';
  const sel = { anchorNode: doc.getElementById('b').firstChild, focusNode: doc.getElementById('a') };
  assert.deepEqual(pagesOf(sel), [2, 4]);
  assert.deepEqual(pagesOf({ anchorNode: doc.body, focusNode: null }), [1, 1]);
});

test('the frame announces itself, renders what its parent sends and ignores others', async () => {
  const doc = freshDoc();
  const posted = [];
  const listeners = [];
  const parent = { postMessage: (m) => posted.push(m) };
  const win = { document: doc, parent, addEventListener: (_, fn) => listeners.push(fn) };
  boot(win);
  assert.deepEqual(posted, [{ docxReady: true }]);
  const bytes = await makeDocx('Hi');
  listeners[0]({ source: {}, data: { docx: bytes } });
  listeners[0]({ source: parent, data: { docx: 'not bytes' } });
  listeners[0]({ source: parent, data: { docx: bytes } });
  for (let i = 0; i < 50 && posted.length < 2; i += 1) await settle();
  assert.deepEqual(posted.slice(1), [{ docxRendered: true }]);
  listeners[0]({ source: parent, data: { docx: new Uint8Array([1]) } });
  for (let i = 0; i < 50 && posted.length < 3; i += 1) await settle();
  assert.equal(typeof posted[2].docxError, 'string');
});
