'use strict';

const { settle } = require('./support/setup');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { formatFor } = require('../src/formats');
const { mountCode, splitLines } = require('../src/formats/code');
const { langOf } = require('../src/code-lang');
const { listHidden, pseudoFile, isSecret, HiddenFileView } = require('../src/hidden');
const { isDomView } = require('../src/selection');

const always = () => true;
const lines = (root) => [...root.querySelectorAll('.cib-line')];

async function render(text, name) {
  const host = document.createElement('div');
  const file = pseudoFile(name);
  await mountCode(host).update(text, file, always);
  return host;
}

test('code and lock files open in the text view with the code viewer', () => {
  for (const ext of ['py', 'lock', 'sh', '']) {
    const f = formatFor(ext);
    assert.equal(f.id, 'plain-text', ext);
    assert.equal(typeof f.mount, 'function');
  }
});

test('the language comes from the full name first, then the extension', () => {
  assert.equal(langOf('uv.lock', 'lock'), 'toml');
  assert.equal(langOf('requirements.lock', 'lock'), 'none');
  assert.equal(langOf('Dockerfile', ''), 'docker');
  assert.equal(langOf('Makefile', ''), 'makefile');
  assert.equal(langOf('.gitignore', ''), 'ignore');
  assert.equal(langOf('.env.example', 'example'), 'bash');
  assert.equal(langOf('main.PY', 'PY'), 'python');
  assert.equal(langOf('notes', ''), 'none');
});

test('every line is numbered, the last newline adds no empty line', async () => {
  const host = await render('a = 1\n\nb = 2\n', 'x.txt');
  assert.deepEqual(lines(host).map((l) => [l.getAttribute('data-page-number'), l.textContent]), [['1', 'a = 1'], ['2', ''], ['3', 'b = 2']]);
});

test('a highlighted token spanning lines keeps its colour on every line', async () => {
  const host = await render('x = "one\ntwo"\ny', 'a.py');
  const [first, second, third] = lines(host);
  assert.equal(first.querySelector('.token.string').textContent, '"one');
  assert.equal(second.querySelector('.token.string').textContent, 'two"');
  assert.equal(third.querySelector('.token'), null);
  assert.equal(host.querySelector('code').className, 'language-python');
});

test('source text stays text: markup in a file is not parsed', async () => {
  const host = await render('<img src=x onerror=alert(1)>', 'a.py');
  assert.equal(host.querySelector('img'), null);
  assert.equal(lines(host)[0].textContent, '<img src=x onerror=alert(1)>');
  const plain = await render('<b>x</b>', 'a.txt');
  assert.equal(plain.querySelector('b'), null);
});

test('splitLines cuts nested spans at each newline', () => {
  const root = document.createElement('div');
  root.innerHTML = '<span class="a"><span class="b">1\n2</span>3</span>\n4';
  const out = splitLines(root).map((f) => { const d = document.createElement('div'); d.append(f); return d.innerHTML; });
  assert.deepEqual(out, ['<span class="a"><span class="b">1</span></span>', '<span class="a"><span class="b">2</span></span><span class="a">3</span>', '4']);
});

test('an overtaken update is dropped', async () => {
  const host = document.createElement('div');
  const r = mountCode(host);
  await r.update('new', pseudoFile('a.txt'), always);
  await r.update('old', pseudoFile('a.txt'), () => false);
  assert.equal(lines(host)[0].textContent, 'new');
});

function tmpVault(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cib-hidden-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

test('hidden files are listed from disk, tool folders are skipped', async () => {
  const dir = tmpVault({
    'p/.gitignore': 'x', 'p/.env.example': 'A=1', 'p/conf/.hidden/inner.txt': 'y', 'p/main.py': 'z',
    '.obsidian/app.json': '{}', '.git/HEAD': 'r', 'p/.venv/bin/a': 'b', 'p/node_modules/.bin/c': 'd', '.stversions/a/.x': '1',
  });
  assert.deepEqual(await listHidden(dir), ['p/.env.example', 'p/.gitignore', 'p/conf/.hidden/inner.txt']);
  fs.rmSync(dir, { recursive: true });
});

test('a hidden file opens read-only with highlighting and reports selections as a DOM view', async () => {
  const dir = tmpVault({ 'p/.gitignore': '*.pyc\n.venv/\n', 'p/.bin': 'a\u0000b' });
  const selections = [];
  const plugin = { abs: (p) => path.join(dir, p), setSelection: (...a) => selections.push(a) };
  const view = new HiddenFileView({ app: {} }, plugin);
  await view.setState({ path: 'p/.gitignore' }, {});
  assert.equal(view.getDisplayText(), '.gitignore');
  assert.deepEqual(view.getState(), { path: 'p/.gitignore' });
  assert.deepEqual(lines(view.contentEl).map((l) => l.textContent), ['*.pyc', '.venv/']);
  assert.ok(isDomView(view));
  await view.setState({ path: 'p/.bin' }, {});
  assert.match(view.errorEl.textContent, /Binary file/);
  await view.onClose();
  assert.deepEqual(selections.at(-1), ['p/.bin', '']);
  fs.rmSync(dir, { recursive: true });
});

test('a missing hidden file shows the error instead of throwing', async () => {
  const view = new HiddenFileView({ app: {} }, { abs: (p) => `/nonexistent/${p}`, setSelection() {} });
  await view.setState({ path: '.nope' }, {});
  await settle();
  assert.match(view.errorEl.textContent, /ENOENT/);
});

test('credential files and folders are never listed', async () => {
  const dir = tmpVault({
    'p/.env': 'TOKEN=1', 'p/.env.local': 'A=1', 'p/.env.prod': 'A=1', 'p/.env.example': 'A=', 'p/.env.sample': 'A=',
    'p/.netrc': 'x', 'p/.npmrc': 'x', 'p/.git-credentials': 'x', 'p/.ssh/id_rsa': 'k', 'p/.aws/credentials': 'k', 'p/.kube/config': 'k',
  });
  assert.deepEqual(await listHidden(dir), ['p/.env.example', 'p/.env.sample']);
  assert.equal(isSecret('.ENV', false), true);
  assert.equal(isSecret('.gitignore', false), false);
  fs.rmSync(dir, { recursive: true });
});

// A grid row sized by its content would grow to the whole file, and the
// viewer would have nothing to scroll (checked in Chromium when fixed).
test('viewer panes are height-bound so long files scroll', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  assert.match(css, /\.cib-panes \{[^}]*grid-template-rows: minmax\(0, 1fr\)/);
  assert.match(css, /\.cib-preview \{[^}]*min-height: 0[^}]*overflow: hidden/);
  assert.match(css, /\.view-content\.cib-view > \.cib-preview \{ flex: 1; \}/);
});
