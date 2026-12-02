'use strict';

const JSZip = require('jszip');
const { readEntries } = require('./zip');
const { TABLE_PAGE_ROWS, MAX_XLSX_BYTES, MAX_XLSX_UNPACKED_BYTES, MAX_SHEET_COLUMNS } = require('../limits');

// A read-only look at an Excel workbook: every sheet as a table of the values
// Excel last saved (formulas show their cached result). Parsed here from the
// package's XML with the browser's parser, which never runs anything, and
// shown as text only.

const parseXml = (text) => new DOMParser().parseFromString(text, 'application/xml');
const kids = (el, name) => [...el.children].filter((c) => c.localName === name);
const kid = (el, name) => kids(el, name)[0] || null;
const all = (el, name) => [...el.getElementsByTagNameNS('*', name)];

// "AB12" -> 27 (0-based column).
function columnIndex(ref) {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

function columnName(index) {
  let s = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// Text of a shared or inline string: plain or rich runs, without phonetic hints.
const stringText = (si) => all(si, 't').filter((t) => !t.closest('rPh')).map((t) => t.textContent).join('');

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

// A number format shows a date when it has date or time codes outside quoted
// text and [colour] sections.
function isDateFormat(code) {
  const bare = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
  return /[dmyhs]/i.test(bare) && !/^general$/i.test(bare.trim());
}

function excelDate(serial, date1904) {
  const days = serial + (date1904 ? 1462 : 0);
  const ms = Math.round((days - 25569) * 86400 * 1000); // 25569: 1899-12-30 to 1970-01-01
  const iso = new Date(ms).toISOString();
  if (Number.isInteger(serial)) return iso.slice(0, 10);
  return iso.slice(11, 19) === '00:00:00' ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}

// Excel shows 15 significant digits; the file stores up to 17.
const excelNumber = (v) => String(Number(Number(v).toPrecision(15)));

function readStyles(xml) {
  if (!xml) return [];
  const doc = parseXml(xml);
  const custom = new Map(all(doc, 'numFmt').map((f) => [Number(f.getAttribute('numFmtId')), f.getAttribute('formatCode') || '']));
  const cellXfs = all(doc, 'cellXfs')[0];
  if (!cellXfs) return [];
  return kids(cellXfs, 'xf').map((xf) => {
    const id = Number(xf.getAttribute('numFmtId') || 0);
    return BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)));
  });
}

// Rows of display strings, as sparse as the sheet: missing cells are ''.
function readSheet(xml, shared, dateStyles, date1904) {
  const doc = parseXml(xml);
  const rows = [];
  let width = 0;
  for (const row of all(doc, 'row')) {
    const r = Number(row.getAttribute('r')) || rows.length + 1;
    const cells = [];
    let next = 0;
    for (const c of kids(row, 'c')) {
      const ref = c.getAttribute('r');
      const col = ref ? columnIndex(ref) : next;
      next = col + 1;
      const type = c.getAttribute('t') || 'n';
      const v = kid(c, 'v');
      const raw = v ? v.textContent : '';
      let text = raw;
      if (type === 's') text = shared[Number(raw)] ?? '';
      else if (type === 'inlineStr') text = kid(c, 'is') ? stringText(kid(c, 'is')) : '';
      else if (type === 'b') text = raw === '1' ? 'TRUE' : 'FALSE';
      else if (type === 'n' && raw !== '') {
        text = dateStyles[Number(c.getAttribute('s') || 0)] ? excelDate(Number(raw), date1904) : excelNumber(raw);
      }
      cells[col] = text;
    }
    width = Math.max(width, cells.length);
    rows.push({ r, cells });
  }
  return { rows, width };
}

// The bytes of the parts a workbook unpacks stay within a limit, judged from
// the archive's directory before anything is decompressed.
async function checkUnpacked(reader) {
  const total = (await readEntries(reader)).reduce((sum, e) => sum + e.size, 0);
  if (total > MAX_XLSX_UNPACKED_BYTES) {
    throw new Error(`Workbook unpacks to ${Math.round(total / (1024 * 1024))} MB, over the ${MAX_XLSX_UNPACKED_BYTES / (1024 * 1024)} MB limit`);
  }
}

async function readWorkbook(reader) {
  const size = await reader.size();
  if (size > MAX_XLSX_BYTES) throw new Error(`Workbook is ${Math.round(size / (1024 * 1024))} MB, over the ${MAX_XLSX_BYTES / (1024 * 1024)} MB limit`);
  await checkUnpacked(reader);
  const zip = await JSZip.loadAsync(await reader.read(0, size));
  const text = async (name) => {
    const f = zip.file(name);
    return f ? f.async('string') : null;
  };
  const workbookXml = await text('xl/workbook.xml');
  if (!workbookXml) throw new Error('Not an Excel workbook: no xl/workbook.xml');
  const workbook = parseXml(workbookXml);
  const pr = all(workbook, 'workbookPr')[0];
  const date1904 = !!pr && ['1', 'true'].includes(pr.getAttribute('date1904'));
  const rels = parseXml((await text('xl/_rels/workbook.xml.rels')) || '<Relationships/>');
  const targets = new Map(all(rels, 'Relationship').map((r) => [r.getAttribute('Id'), r.getAttribute('Target') || '']));
  const sharedXml = await text('xl/sharedStrings.xml');
  const shared = sharedXml ? kids(parseXml(sharedXml).documentElement, 'si').map(stringText) : [];
  const dateStyles = readStyles(await text('xl/styles.xml'));

  const sheets = [];
  for (const sheet of all(workbook, 'sheet')) {
    const id = sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || sheet.getAttribute('r:id');
    const target = targets.get(id) || '';
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    const xml = await text(path);
    sheets.push({
      name: sheet.getAttribute('name') || path,
      hidden: (sheet.getAttribute('state') || 'visible') !== 'visible',
      ...(xml ? readSheet(xml, shared, dateStyles, date1904) : { rows: [], width: 0 }),
    });
  }
  return sheets;
}

function mount(host) {
  const root = host.createDiv('cib-workbook');
  const tabs = root.createDiv('cib-sheet-tabs');
  const table = root.createDiv('cib-table');
  let sheets = [];

  const showSheet = (index) => {
    tabs.querySelectorAll('button').forEach((b, i) => b.toggleClass('is-active', i === index));
    const { rows } = sheets[index];
    const width = Math.min(sheets[index].width, MAX_SHEET_COLUMNS);
    table.replaceChildren();
    const status = table.createDiv('cib-table-status');
    const el = table.createEl('table');
    const head = el.createEl('thead').createEl('tr');
    head.createEl('th', { text: '' });
    for (let c = 0; c < width; c += 1) head.createEl('th', { text: columnName(c) });
    const body = el.createEl('tbody');
    const more = table.createEl('button', { cls: 'cib-more', text: `Show ${TABLE_PAGE_ROWS} more` });
    let shown = 0;
    const showPage = () => {
      const end = Math.min(shown + TABLE_PAGE_ROWS, rows.length);
      for (; shown < end; shown += 1) {
        const { r, cells } = rows[shown];
        // Row numbers double as lines: a selection reports the rows it spans.
        const tr = body.createEl('tr', { attr: { 'data-page-number': String(r) } });
        tr.createEl('th', { text: String(r) });
        for (let c = 0; c < width; c += 1) tr.createEl('td', { text: cells[c] ?? '' });
      }
      const cut = sheets[index].width > width ? ` (first ${width} of ${sheets[index].width} shown)` : '';
      status.textContent = `${rows.length} rows, ${width} columns${cut}`;
      more.toggleClass('is-hidden', shown >= rows.length);
    };
    more.addEventListener('click', showPage);
    showPage();
  };

  return {
    async update(reader, file, isCurrent) {
      const read = await readWorkbook(reader);
      if (!isCurrent()) return;
      sheets = read;
      tabs.replaceChildren();
      table.replaceChildren();
      if (!sheets.length) throw new Error('The workbook has no sheets');
      sheets.forEach((sheet, i) => {
        const b = tabs.createEl('button', { text: sheet.hidden ? `${sheet.name} (hidden)` : sheet.name });
        b.addEventListener('click', () => showSheet(i));
      });
      const firstVisible = sheets.findIndex((s) => !s.hidden);
      showSheet(firstVisible < 0 ? 0 : firstVisible);
    },
  };
}

module.exports = {
  id: 'xlsx',
  extensions: ['xlsx', 'xlsm'],
  icon: 'sheet',
  binary: true,
  mount,
  readWorkbook,
  columnIndex,
  columnName,
  isDateFormat,
  excelDate,
};
