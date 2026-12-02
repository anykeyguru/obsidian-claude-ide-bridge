'use strict';

const { renderAsync } = require('docx-preview');

// docx-preview writes parts of the document's XML with innerHTML: this runs
// only inside the sandboxed frame.
async function render(bytes, el, doc) {
  await renderAsync(bytes, el, doc.head, {
    className: 'docx',
    inWrapper: true,
    ignoreLastRenderedPageBreak: true,
    renderAltChunks: false,
  });
  el.querySelectorAll('section.docx').forEach((page, i) => page.setAttribute('data-page-number', String(i + 1)));
}

const CSS = '.docx-wrapper { background: transparent !important; }';

module.exports = { render, CSS };
