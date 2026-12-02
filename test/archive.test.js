'use strict';

const { settle } = require('./support/setup');

global.DOMParser = window.DOMParser;

const assert = require('node:assert/strict');
const { test } = require('node:test');
const JSZip = require('jszip');

const { formatFor } = require('../src/formats');
const { readEntries, entriesTree, formatSize } = require('../src/formats/zip');
const xlsx = require('../src/formats/xlsx');

const readerOf = (bytes) => ({
  size: async () => bytes.length,
  read: async (offset, length) => bytes.subarray(offset, offset + length),
});

// Central directory entries: patch a field of every entry (zip-bomb style).
function patchDirectory(bytes, offsetInEntry, value) {
  const out = bytes.slice();
  const dv = new DataView(out.buffer);
  for (let i = 0; i + 4 <= out.length; i += 1) {
    if (dv.getUint32(i, true) === 0x02014b50) dv.setUint32(i + offsetInEntry, value, true);
  }
  return out;
}

test('zip, jar and whl list their contents; xlsx opens as a workbook', () => {
  for (const ext of ['zip', 'JAR', 'whl']) assert.equal(formatFor(ext).id, 'zip');
  assert.equal(formatFor('xlsx').id, 'xlsx');
  assert.equal(formatFor('xlsx').binary, true);
});

test('an archive lists names and sizes as a tree, without unpacking', async () => {
  const zip = new JSZip();
  zip.file('README.md', 'x'.repeat(2048));
  zip.file('src/app/main.py', 'print(1)');
  zip.folder('empty');
  zip.file('Отчёт.txt', 'да');
  zip.file('__proto__/evil.txt', 'no');
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const entries = await readEntries(readerOf(bytes));
  assert.deepEqual(entries.filter((e) => !e.dir).map((e) => [e.name, e.size]).sort(),
    [['README.md', 2048], ['__proto__/evil.txt', 2], ['src/app/main.py', 8], ['Отчёт.txt', 4]]);
  const tree = entriesTree(entries);
  assert.equal(tree['README.md'], '2.0 KB');
  assert.equal(tree.src.app['main.py'], '8 B');
  assert.deepEqual(Object.keys(tree.empty), []);
  assert.equal(tree['__proto__']['evil.txt'], '2 B');
  assert.equal(Object.getPrototypeOf(tree), null);
});

test('names without the UTF-8 flag that are not UTF-8 are read as CP866', async () => {
  const zip = new JSZip();
  zip.file('Отчёт.txt', 'x');
  // CP866 bytes for "Отчёт", as Windows archivers write them.
  const cp866 = new Uint8Array([0x8e, 0xe2, 0xe7, 0xf1, 0xe2, 0x2e, 0x74, 0x78, 0x74]);
  const bytes = await zip.generateAsync({ type: 'uint8array', encodeFileName: () => cp866 });
  const flagless = patchDirectory(bytes, 8, 0); // also clears version/flags pair low bits
  const [entry] = await readEntries(readerOf(flagless));
  assert.equal(entry.name, 'Отчёт.txt');
});

test('garbage is not an archive', async () => {
  await assert.rejects(readEntries(readerOf(new Uint8Array(100))), /Not a zip archive/);
});

test('sizes read like a file manager', () => {
  assert.deepEqual([0, 1023, 1536, 5 * 1024 * 1024, 30 * 1024 ** 3].map(formatSize), ['0 B', '1023 B', '1.5 KB', '5.0 MB', '30 GB']);
});

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

async function makeXlsx({ date1904 = false } = {}) {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', `${XML}<workbook ${NS}><workbookPr date1904="${date1904 ? 1 : 0}"/><sheets>`
    + '<sheet name="Данные" sheetId="1" r:id="rId1"/><sheet name="Secret" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>');
  zip.file('xl/sharedStrings.xml', `${XML}<sst ${NS}><si><t>Имя</t></si><si><r><t>Ри</t></r><r><t>ч</t></r><rPh><t>x</t></rPh></si><si><t>&lt;b&gt;tag&lt;/b&gt;</t></si></sst>`);
  zip.file('xl/styles.xml', `${XML}<styleSheet ${NS}><numFmts count="1"><numFmt numFmtId="164" formatCode="dd.mm.yyyy hh:mm"/><numFmt numFmtId="165" formatCode="&quot;d&quot;0.00"/></numFmts>`
    + '<cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>');
  zip.file('xl/worksheets/sheet1.xml', `${XML}<worksheet ${NS}><sheetData>`
    + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c></row>'
    + '<row r="3"><c r="A3"><v>0.30000000000000004</v></c><c r="B3" s="1"><v>45627</v></c><c r="C3" s="2"><v>45627.5</v></c>'
    + '<c r="D3" t="b"><v>1</v></c><c r="E3" t="inlineStr"><is><t>inline</t></is></c><c r="F3" t="str"><f>A3*2</f><v>0.6</v></c><c r="G3" s="3"><v>2</v></c></row>'
    + '</sheetData></worksheet>');
  zip.file('xl/worksheets/sheet2.xml', `${XML}<worksheet ${NS}><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>`);
  return zip.generateAsync({ type: 'uint8array' });
}

test('a workbook reads sheets, strings, numbers, dates, booleans and formulas', async () => {
  const [data, secret] = await xlsx.readWorkbook(readerOf(await makeXlsx()));
  assert.equal(data.name, 'Данные');
  assert.equal(data.hidden, false);
  assert.equal(secret.hidden, true);
  assert.equal(data.width, 7);
  const [r1, r3] = data.rows;
  assert.equal(r1.r, 1);
  assert.deepEqual([r1.cells[0], r1.cells[1], r1.cells[2], r1.cells[3]], ['Имя', 'Рич', undefined, '<b>tag</b>']);
  assert.equal(r3.r, 3);
  assert.deepEqual(r3.cells, ['0.3', '2024-12-01', '2024-12-01 12:00:00', 'TRUE', 'inline', '0.6', '2']);
  assert.deepEqual(secret.rows[0].cells, ['7']);
});

test('the 1904 date system shifts dates', async () => {
  const [data] = await xlsx.readWorkbook(readerOf(await makeXlsx({ date1904: true })));
  assert.equal(data.rows[1].cells[1], '2028-12-02');
});

test('date formats are told from number formats', () => {
  assert.equal(xlsx.isDateFormat('dd.mm.yyyy'), true);
  assert.equal(xlsx.isDateFormat('[h]:mm:ss'), true);
  assert.equal(xlsx.isDateFormat('"d"0.00'), false);
  assert.equal(xlsx.isDateFormat('[Red]0.00'), false);
  assert.equal(xlsx.isDateFormat('General'), false);
  assert.deepEqual(['A1', 'Z9', 'AA1', 'XFD3'].map(xlsx.columnIndex), [0, 25, 26, 16383]);
  assert.deepEqual([0, 25, 26, 16383].map(xlsx.columnName), ['A', 'Z', 'AA', 'XFD']);
});

test('the workbook view shows sheet tabs, cells as text and rows as lines', async () => {
  const host = document.createElement('div');
  await formatFor('xlsx').mount(host).update(readerOf(await makeXlsx()), null, () => true);
  const tabs = [...host.querySelectorAll('.cib-sheet-tabs button')].map((b) => b.textContent);
  assert.deepEqual(tabs, ['Данные', 'Secret (hidden)']);
  assert.equal(host.querySelector('b'), null);
  const rows = [...host.querySelectorAll('tbody tr')];
  assert.deepEqual(rows.map((r) => r.getAttribute('data-page-number')), ['1', '3']);
  assert.equal(rows[0].querySelectorAll('td')[3].textContent, '<b>tag</b>');
  assert.deepEqual([...host.querySelectorAll('thead th')].map((t) => t.textContent), ['', 'A', 'B', 'C', 'D', 'E', 'F', 'G']);
  host.querySelectorAll('.cib-sheet-tabs button')[1].click();
  await settle();
  assert.equal(host.querySelector('tbody td').textContent, '7');
});

test('a workbook that would unpack too far is refused before unpacking', async () => {
  const bomb = patchDirectory(await makeXlsx(), 24, 0x7fffffff);
  await assert.rejects(xlsx.readWorkbook(readerOf(bomb)), /unpacks to .* over the 256 MB limit/);
});

test('a zip without a workbook is not a workbook', async () => {
  const zip = new JSZip();
  zip.file('a.txt', 'x');
  await assert.rejects(xlsx.readWorkbook(readerOf(await zip.generateAsync({ type: 'uint8array' }))), /Not an Excel workbook/);
});
