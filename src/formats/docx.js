'use strict';

const { mountFramed } = require('./framed');
const { MAX_DOCX_BYTES } = require('../limits');

// Pages by docx-preview, in a sandboxed frame: see src/frames/docx.js.
module.exports = {
  id: 'docx',
  extensions: ['docx'],
  icon: 'file-type',
  binary: true,
  mount: (host) => mountFramed(host, 'docx', MAX_DOCX_BYTES),
};
