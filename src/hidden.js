'use strict';

// Files whose name or folder starts with a dot (.gitignore, .env.example,
// .gitlab-ci.yml) are not indexed by Obsidian, so no view can open them as a
// vault file. They are listed from disk and shown read-only.

const fs = require('fs');
const path = require('path');
const { ItemView, FuzzySuggestModal } = require('obsidian');
const { HIDDEN_VIEW } = require('./view-types');
const { mountCode } = require('./formats/code');
const { MAX_TEXT_BYTES, OVERSIZE_HEAD_BYTES, MAX_HIDDEN_FILES } = require('./limits');

// Tool and sync folders: large, generated, or someone else's business.
const SKIP = new Set([
  '.obsidian', '.git', '.stversions', '.stfolder', '.trash', 'node_modules',
  '.venv', 'venv', '__pycache__', '.ruff_cache', '.mypy_cache', '.pytest_cache', '.DS_Store',
]);

// Where credentials usually live. Never listed, so they cannot be opened here
// and their text never reaches Claude through the selection.
const SECRET_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', '.gcloud']);
const SECRET_FILES = new Set(['.netrc', '.npmrc', '.pypirc', '.pgpass', '.git-credentials', '.htpasswd']);
const SAFE_ENV_SUFFIXES = ['example', 'sample', 'template', 'dist'];
const SAFE_ENV = new RegExp(`^\\.env\\.(${SAFE_ENV_SUFFIXES.join('|')})$`, 'i');
const isSecret = (name, isDir) => {
  if (isDir) return SECRET_DIRS.has(name);
  const lower = name.toLowerCase();
  if (SECRET_FILES.has(lower)) return true;
  return (lower === '.env' || lower.startsWith('.env.')) && !SAFE_ENV.test(lower);
};

// Vault-relative paths of hidden files, sorted, at most MAX_HIDDEN_FILES.
async function listHidden(basePath) {
  const found = [];
  const walk = async (rel, hidden) => {
    let entries = [];
    try { entries = await fs.promises.readdir(path.join(basePath, rel), { withFileTypes: true }); } catch (e) { return; }
    for (const entry of entries) {
      if (found.length >= MAX_HIDDEN_FILES) return;
      if (SKIP.has(entry.name) || isSecret(entry.name, entry.isDirectory())) continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      const inHidden = hidden || entry.name.startsWith('.');
      if (entry.isDirectory()) await walk(child, inHidden);
      else if (entry.isFile() && inHidden) found.push(child);
    }
  };
  await walk('', false);
  return found.sort();
}

function pseudoFile(vaultPath) {
  const name = vaultPath.split('/').pop();
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1) : '';
  return { path: vaultPath, name, extension, basename: extension ? name.slice(0, dot) : name };
}

class HiddenFileView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.file = null;
    this.run = 0;
    this.contentEl.addClass('cib-view');
    this.notice = this.contentEl.createDiv('cib-notice');
    const preview = this.contentEl.createDiv('cib-preview');
    this.renderer = mountCode(preview);
    this.errorEl = preview.createDiv('cib-error');
  }

  getViewType() { return HIDDEN_VIEW; }

  getDisplayText() { return this.file ? this.file.name : 'Hidden file'; }

  getIcon() { return 'eye-off'; }

  getState() { return { path: this.file ? this.file.path : null }; }

  async setState(state, result) {
    if (state && typeof state.path === 'string') {
      this.file = pseudoFile(state.path);
      await this.show();
    }
    await super.setState(state, result);
  }

  async show() {
    this.run += 1;
    const run = this.run;
    const isCurrent = () => run === this.run;
    let notice = '';
    let error = '';
    try {
      const full = this.plugin.abs(this.file.path);
      const { size } = await fs.promises.stat(full);
      const handle = await fs.promises.open(full, 'r');
      let bytes;
      try {
        const length = size > MAX_TEXT_BYTES ? OVERSIZE_HEAD_BYTES : size;
        bytes = new Uint8Array(length);
        await handle.read(bytes, 0, length, 0);
      } finally {
        await handle.close();
      }
      if (size > MAX_TEXT_BYTES) notice = `This file is ${Math.round(size / (1024 * 1024))} MB. Showing the first ${OVERSIZE_HEAD_BYTES / 1024} KB.`;
      const text = new TextDecoder().decode(bytes);
      if (text.includes('\u0000')) throw new Error('Binary file, not shown.');
      await this.renderer.update(text, this.file, isCurrent);
    } catch (e) {
      error = e.message;
    }
    if (!isCurrent()) return;
    this.notice.textContent = notice;
    this.errorEl.textContent = error;
  }

  async onClose() {
    this.run += 1;
    if (this.file) this.plugin.setSelection(this.file.path, '');
  }
}

class HiddenFileModal extends FuzzySuggestModal {
  constructor(app, items, onChoose) {
    super(app);
    this.items = items;
    this.onChoose = onChoose;
    this.setPlaceholder('Hidden file (.gitignore, .env.example, .gitlab-ci.yml...)');
  }

  getItems() { return this.items; }

  getItemText(item) { return item; }

  onChooseItem(item) { this.onChoose(item); }
}

module.exports = {
  listHidden, pseudoFile, isSecret, SECRET_DIRS, SECRET_FILES, SAFE_ENV_SUFFIXES, HiddenFileView, HiddenFileModal,
};
