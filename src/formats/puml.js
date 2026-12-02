'use strict';

const { mountFramed } = require('./framed');

// PlantUML drawn locally by puml-canvas-js, in a sandboxed frame: see
// src/frames/puml.js. The source stays editable next to the diagram.
module.exports = {
  id: 'puml',
  extensions: ['puml', 'plantuml', 'pu', 'iuml', 'wsd'],
  icon: 'workflow',
  mount: (host) => mountFramed(host, 'puml', Infinity),
};
