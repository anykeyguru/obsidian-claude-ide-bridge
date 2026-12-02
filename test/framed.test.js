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
const { mountFramed, framePage, CSP } = require('../src/formats/framed');
const { viewer, boot, pagesOf, clampZoom } = require('../src/frames/shell');
const docxFrame = require('../src/frames/docx');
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

const freshDoc = () => document.implementation.createHTMLDocument('frame');
const readerOf = (bytes, size = bytes.length) => ({ size: async () => size, read: async () => bytes });
const noRender = async () => {};

function mounted(id = 'docx', max = MAX_DOCX_BYTES) {
  const host = document.body.appendChild(document.createElement('div'));
  const renderer = mountFramed(host, id, max);
  const win = renderer.frame.contentWindow;
  const sent = [];
  win.postMessage = (m) => sent.push(m);
  const from = (data, source = win) => window.dispatchEvent(new window.MessageEvent('message', { data, source }));
  return { host, renderer, sent, from };
}

test('docx and puml use framed viewers; docx is binary, puml is text', () => {
  assert.equal(formatFor('DOCX').binary, true);
  assert.equal(formatFor('puml').binary, undefined);
  assert.equal(formatFor('plantuml').id, 'puml');
});

test('the viewer frame runs scripts without the same origin', () => {
  const { host, renderer } = mounted();
  assert.equal(renderer.frame.getAttribute('sandbox'), 'allow-scripts');
  host.remove();
});

test('the frame page forbids every request and cannot be closed by its own script', () => {
  global.FRAME_SCRIPTS = { docx: 'var s = "</script><b>";' };
  try {
    const page = framePage('docx');
    assert.ok(page.includes(`content="${CSP}"`));
    assert.match(CSP, /default-src 'none'/);
    assert.doesNotMatch(CSP, /https?:|connect-src|\*/);
    assert.equal(page.match(/<\/script/g).length, 1);
    assert.ok(page.includes('<\\/script><b>'));
  } finally {
    delete global.FRAME_SCRIPTS;
  }
});

test('a file over the limit is refused before it is read', async () => {
  const { host, renderer } = mounted();
  const reader = { size: async () => MAX_DOCX_BYTES + 1, read: async () => assert.fail('must not read') };
  await assert.rejects(renderer.update(reader, null, () => true), /over the 64 MB limit/);
  host.remove();
});

test('content goes to the frame once it is ready; the page loads only once', async () => {
  const { host, renderer, sent, from } = mounted();
  const bytes = new Uint8Array([1, 2, 3]);
  let done = false;
  const first = renderer.update(readerOf(bytes), null, () => true).then(() => { done = true; });
  await settle();
  const page = renderer.frame.getAttribute('srcdoc');
  from({ frameDone: 1 }, {}); // a stranger
  from({ frameReady: true });
  await settle();
  assert.deepEqual(sent, [{ frameRender: 1, content: bytes }]);
  assert.equal(done, false);
  from({ frameDone: 1 });
  await first;

  const second = renderer.update(readerOf(bytes), null, () => true);
  await settle();
  assert.equal(sent.at(-1).frameRender, 2);
  from({ frameDone: 2, error: 'broken file' });
  await assert.rejects(second, /broken file/);
  assert.equal(renderer.frame.getAttribute('srcdoc'), page);
  host.remove();
});

test('text content is sent as it is', async () => {
  const { host, renderer, sent, from } = mounted('puml', Infinity);
  const run = renderer.update('@startuml\nA -> B\n@enduml', null, () => true);
  await settle();
  from({ frameReady: true });
  await settle();
  assert.equal(sent[0].content, '@startuml\nA -> B\n@enduml');
  from({ frameDone: 1 });
  await run;
  host.remove();
});

test('an overtaken update sends nothing', async () => {
  const { host, renderer, sent, from } = mounted('puml', Infinity);
  let current = true;
  const run = renderer.update('x', null, () => current);
  await settle();
  current = false;
  from({ frameReady: true });
  await run;
  assert.deepEqual(sent, []);
  host.remove();
});

test('docx pages are rendered and numbered', async () => {
  const doc = freshDoc();
  const v = viewer(doc, () => {}, docxFrame.render);
  await v.render(await makeDocx('Hello', 'World'));
  const pages = doc.querySelectorAll('section.docx');
  assert.equal(pages.length, 1);
  assert.equal(pages[0].getAttribute('data-page-number'), '1');
  assert.match(pages[0].textContent, /Hello.*World/);
});

test('zoom is laid out with CSS zoom and stays within bounds', () => {
  const doc = freshDoc();
  const v = viewer(doc, () => {}, noRender);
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
  const v = viewer(doc, () => {}, noRender);
  const viewport = doc.querySelector('.viewport');
  const wheel = (init) => viewport.dispatchEvent(new window.WheelEvent('wheel', { cancelable: true, ...init }));
  wheel({ deltaY: -1 });
  assert.equal(v.zoom, 1);
  wheel({ deltaY: -1, ctrlKey: true });
  assert.equal(v.zoom, 1.1);
});

test('a selection is reported with the pages it spans', () => {
  const doc = freshDoc();
  doc.body.innerHTML = '<section data-page-number="2"><p id="a">one</p></section><section data-page-number="4"><p id="b">two</p></section>';
  const sel = { anchorNode: doc.getElementById('b').firstChild, focusNode: doc.getElementById('a') };
  assert.deepEqual(pagesOf(sel), [2, 4]);
  assert.deepEqual(pagesOf({ anchorNode: doc.body, focusNode: null }), [1, 1]);
});

test('the frame announces itself, styles itself, renders what its parent sends and ignores others', async () => {
  const doc = freshDoc();
  const posted = [];
  const listeners = [];
  const parent = { postMessage: (m) => posted.push(m) };
  const win = { document: doc, parent, addEventListener: (_, fn) => listeners.push(fn) };
  const seen = [];
  boot(win, async (content) => { if (content === 'bad') throw new Error('nope'); seen.push(content); }, '.x{}');
  assert.match(doc.head.querySelector('style').textContent, /\.viewport.*\.x\{\}/s);
  assert.deepEqual(posted, [{ frameReady: true }]);
  listeners[0]({ source: {}, data: { frameRender: 1, content: 'a' } });
  listeners[0]({ source: parent, data: { frameRender: 2, content: { not: 'content' } } });
  listeners[0]({ source: parent, data: { frameRender: 3, content: 'b' } });
  listeners[0]({ source: parent, data: { frameRender: 4, content: new Uint8Array([1]) } });
  listeners[0]({ source: parent, data: { frameRender: 5, content: 'bad' } });
  for (let i = 0; i < 20 && posted.length < 4; i += 1) await settle();
  assert.deepEqual(seen.map(String), ['b', '1']);
  assert.deepEqual(posted.slice(1), [{ frameDone: 3 }, { frameDone: 4 }, { frameDone: 5, error: 'nope' }]);
});
