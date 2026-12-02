'use strict';

const { mountCode } = require('./code');

// Code and config files: a highlighted, line-numbered viewer and an editor,
// inside Obsidian instead of the system default app. The empty extension
// covers files like Makefile and Dockerfile.
module.exports = {
  id: 'plain-text',
  extensions: [
    'sql', 'jsonc', 'xml', 'txt', 'log', 'ini',
    'py', 'pyi', 'sh', 'bash', 'zsh', 'mk', 'cfg', 'conf', 'tf', 'lock', '',
  ],
  icon: 'file-text',
  mount: mountCode,
  // Highlighting builds one element per line; past this the Editor is faster.
  previewLimit: 4 * 1024 * 1024,
};
