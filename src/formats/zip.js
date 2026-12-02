'use strict';

const { treeOf } = require('./tree');
const { MAX_ZIP_ENTRIES } = require('../limits');

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ENTRY_SIG = 0x02014b50;
const EOCD_SIZE = 22;
const MAX_COMMENT = 0xffff;
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;
const UTF8_FLAG = 0x800;
const U32_MAX = 0xffffffff;
const U16_MAX = 0xffff;

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const u64 = (dv, at) => Number(dv.getBigUint64(at, true));

// Names carry a UTF-8 flag; without it, archives from Windows use the OEM
// code page, CP866 for Russian.
const utf8 = new TextDecoder('utf-8', { fatal: true });
const oem = new TextDecoder('ibm866');
function decodeName(bytes, flags) {
  if (flags & UTF8_FLAG) return new TextDecoder().decode(bytes);
  try { return utf8.decode(bytes); } catch (e) { return oem.decode(bytes); }
}

// Where the central directory is, from the end-of-central-directory record
// (zip64 when the classic fields overflow).
async function locateDirectory(reader) {
  const size = await reader.size();
  const tailLength = Math.min(size, EOCD_SIZE + MAX_COMMENT);
  const tail = await reader.read(size - tailLength, tailLength);
  const tv = view(tail);
  let at = -1;
  for (let i = tail.length - EOCD_SIZE; i >= 0; i -= 1) {
    if (tv.getUint32(i, true) === EOCD_SIG) { at = i; break; }
  }
  if (at < 0) throw new Error('Not a zip archive: no end of central directory');
  let entries = tv.getUint16(at + 10, true);
  let length = tv.getUint32(at + 12, true);
  let offset = tv.getUint32(at + 16, true);
  if (offset === U32_MAX || length === U32_MAX || entries === U16_MAX) {
    const locatorAt = at - 20;
    if (locatorAt < 0 || tv.getUint32(locatorAt, true) !== ZIP64_LOCATOR_SIG) throw new Error('Broken zip64 archive');
    const record = view(await reader.read(u64(tv, locatorAt + 8), 56));
    if (record.getUint32(0, true) !== ZIP64_EOCD_SIG) throw new Error('Broken zip64 archive');
    entries = u64(record, 32);
    length = u64(record, 40);
    offset = u64(record, 48);
  }
  if (offset + length > size) throw new Error('Not a zip archive: directory past the end');
  if (length > MAX_DIRECTORY_BYTES) throw new Error('Zip directory is too large to list');
  return { entries, length, offset };
}

// The archive's file list from its central directory: only the directory is
// read, nothing is decompressed.
async function readEntries(reader) {
  const { length, offset } = await locateDirectory(reader);
  const dir = await reader.read(offset, length);
  const dv = view(dir);
  const entries = [];
  let i = 0;
  while (i + 46 <= dir.length && dv.getUint32(i, true) === ENTRY_SIG) {
    if (entries.length >= MAX_ZIP_ENTRIES) throw new Error(`More than ${MAX_ZIP_ENTRIES} entries, not listed`);
    const flags = dv.getUint16(i + 8, true);
    let compressed = dv.getUint32(i + 20, true);
    let size = dv.getUint32(i + 24, true);
    const nameLength = dv.getUint16(i + 28, true);
    const extraLength = dv.getUint16(i + 30, true);
    const commentLength = dv.getUint16(i + 32, true);
    const name = decodeName(dir.subarray(i + 46, i + 46 + nameLength), flags);
    // zip64 extra field: the overflowing sizes, original size first.
    let x = i + 46 + nameLength;
    const extraEnd = x + extraLength;
    while (x + 4 <= extraEnd) {
      const id = dv.getUint16(x, true);
      const len = dv.getUint16(x + 2, true);
      if (id === 0x0001) {
        let p = x + 4;
        if (size === U32_MAX && p + 8 <= x + 4 + len) { size = u64(dv, p); p += 8; }
        if (compressed === U32_MAX && p + 8 <= x + 4 + len) compressed = u64(dv, p);
      }
      x += 4 + len;
    }
    entries.push({ name, size, compressed, dir: name.endsWith('/') });
    i = extraEnd + commentLength;
  }
  return entries;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let u = -1;
  do { v /= 1024; u += 1; } while (v >= 1024 && u < units.length - 1);
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}

// Folders become branches, files leaves with their unpacked size. Nodes have
// no prototype: an entry may well be called __proto__.
function entriesTree(entries) {
  const root = Object.create(null);
  for (const entry of entries) {
    const parts = entry.name.split('/').filter(Boolean);
    if (!parts.length) continue;
    let node = root;
    const last = entry.dir ? parts.length : parts.length - 1;
    for (let k = 0; k < last; k += 1) {
      if (typeof node[parts[k]] !== 'object') node[parts[k]] = Object.create(null);
      node = node[parts[k]];
    }
    if (!entry.dir) node[parts[parts.length - 1]] = formatSize(entry.size);
  }
  return root;
}

module.exports = {
  id: 'zip',
  extensions: ['zip', 'jar', 'whl'],
  icon: 'file-archive',
  binary: true,
  mount: treeOf(async (reader) => entriesTree(await readEntries(reader))),
  readEntries,
  entriesTree,
  formatSize,
};
