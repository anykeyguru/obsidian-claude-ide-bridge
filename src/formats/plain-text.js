'use strict';

// No viewer yet: an editor tab inside Obsidian beats the system default app,
// which is where Obsidian sends any extension nobody registered. The empty
// extension covers files like Makefile and Dockerfile.
module.exports = {
  id: 'plain-text',
  extensions: [
    'sql', 'jsonc', 'xml', 'txt', 'log', 'ini',
    'py', 'pyi', 'sh', 'bash', 'zsh', 'mk', 'cfg', 'conf', 'tf', '',
  ],
  icon: 'file-text',
};
