'use strict';

const { langOf } = require('../code-lang');

// Shallow copies of the token spans around `node`, outermost first.
function wrap(parents, node) {
  let out = node;
  for (let i = parents.length - 1; i >= 0; i -= 1) {
    const copy = parents[i].cloneNode(false);
    copy.append(out);
    out = copy;
  }
  return out;
}

// Highlighted markup as one fragment per line. A token that spans lines (a
// docstring, a multi-line string) is cut at each newline, and its spans are
// repeated on every piece so the colour carries over.
function splitLines(root) {
  const lines = [document.createDocumentFragment()];
  const walk = (node, parents) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        child.data.split('\n').forEach((part, i) => {
          if (i > 0) lines.push(document.createDocumentFragment());
          if (part) lines[lines.length - 1].append(wrap(parents, document.createTextNode(part)));
        });
      } else if (child.nodeType === 1) {
        walk(child, [...parents, child]);
      }
    }
  };
  walk(root, []);
  return lines;
}

// Obsidian ships Prism. Its output is token spans around escaped source text.
async function highlight(text, lang) {
  const holder = document.createElement('div');
  try {
    const { loadPrism } = require('obsidian');
    const Prism = await loadPrism();
    const grammar = lang !== 'none' && Prism.languages[lang];
    if (grammar) {
      holder.innerHTML = Prism.highlight(text, grammar, lang);
      return holder;
    }
  } catch (e) { /* no highlighting: plain text */ }
  holder.textContent = text;
  return holder;
}

// Read-only code: highlighted, one element per line. Each line carries its
// number in data-page-number, where the plugin reads the selection's range
// from, so a selection here reaches Claude with real line numbers.
function mountCode(host) {
  const root = host.createDiv('cib-code');
  return {
    async update(text, file, isCurrent) {
      const body = text.endsWith('\n') ? text.slice(0, -1) : text;
      const lang = langOf(file.name, file.extension);
      const holder = await highlight(body, lang);
      if (!isCurrent()) return;
      const code = document.createElement('code');
      code.className = `language-${lang}`;
      const lines = splitLines(holder);
      lines.forEach((fragment, i) => {
        const line = document.createElement('div');
        line.className = 'cib-line';
        line.setAttribute('data-page-number', String(i + 1));
        line.append(fragment);
        code.append(line);
      });
      root.style.setProperty('--cib-gutter', `${String(lines.length).length + 1}ch`);
      const { scrollTop, scrollLeft } = root;
      root.replaceChildren(code);
      root.scrollTop = scrollTop;
      root.scrollLeft = scrollLeft;
    },
  };
}

module.exports = { mountCode, splitLines };
