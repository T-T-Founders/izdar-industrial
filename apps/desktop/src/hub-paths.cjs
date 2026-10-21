"use strict";
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { LIMITS } = require('./hub-store.cjs');
const stamp = s => [s.dev, s.ino, s.size, s.mtimeNs ?? s.mtimeMs, s.ctimeNs ?? s.ctimeMs].map(String).join(':');
const local = (candidate, platform = process.platform) => {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (typeof candidate !== 'string' || !candidate || candidate.length > 4096 || /[\x00-\x1f]/.test(candidate) || /^[\\/]{2}/.test(candidate) || !p.isAbsolute(candidate) || candidate.split(/[\\/]/).includes('..') || platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(candidate)) throw Error('hub.unsafePath');
  return p;
};
const samePath = (a, b, platform) => platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
async function ancestors(candidate, files, p) {
  let current = candidate;
  for (;;) {
    const stat = await files.lstat(current);
    if (stat.isSymbolicLink()) throw Error('hub.unsafePath');
    const parent = p.dirname(current);
    if (parent === current) return;
    current = parent;
  }
}
async function approveDirectory(candidate, { files = fs, platform = process.platform, isProtected = () => false } = {}) {
  const p = local(candidate, platform);
  await ancestors(candidate, files, p);
  const real = await files.realpath(candidate);
  local(real, platform);
  await ancestors(real, files, p);
  const stat = await files.lstat(real, { bigint: true });
  if (!stat.isDirectory() || String(stat.ino) === '0' || p.parse(real).root === real || isProtected(real)) throw Error('hub.unsafePath');
  return { path: real, device: String(stat.dev), inode: String(stat.ino) };
}
async function verifyDirectory(folder, options = {}) {
  const approved = await approveDirectory(folder.path, options);
  if (!samePath(approved.path, folder.path, options.platform || process.platform) || approved.device !== folder.device || approved.inode !== folder.inode) throw Error('hub.folderChanged');
  return approved;
}
function childPath(folder, name) {
  if (typeof name !== 'string' || !name || name.length > 240 || /[\\/:\x00-\x1f]/.test(name) || !(folder.protocol==='gateway-evidence-v1'?/\.json$/i:/\.(csv|xlsx)$/i).test(name)) throw Error('hub.unsafePath');
  return path.join(folder.path, name);
}
async function inspectFile(folder, name, options = {}) {
  const files = options.files || fs;
  await verifyDirectory(folder, options);
  const target = childPath(folder, name), stat = await files.lstat(target, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) throw Error('hub.unsafePath');
  if (stat.size <= 0) throw Error('hub.fileIncomplete');
  if (stat.size > LIMITS.fileBytes) throw Error('hub.fileTooLarge');
  return { stat, fingerprint: stamp(stat), target };
}
async function readSnapshot(folder, name, expected, options = {}) {
  const files = options.files || fs, before = await inspectFile(folder, name, options);
  if (before.fingerprint !== expected) throw Error('hub.fileIncomplete');
  const handle = await files.open(before.target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stamp(stat) !== expected) throw Error('hub.fileIncomplete');
    const bytes = Buffer.alloc(Number(stat.size) + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = await handle.read(bytes, count, bytes.length - count, count);
      if (!read.bytesRead) break;
      count += read.bytesRead;
    }
    if (count !== Number(stat.size) || stamp(await handle.stat({ bigint: true })) !== expected) throw Error('hub.fileIncomplete');
    const after = await inspectFile(folder, name, options);
    if (after.fingerprint !== expected) throw Error('hub.fileIncomplete');
    return bytes.subarray(0, count);
  } finally { await handle.close(); }
}
module.exports = { approveDirectory, verifyDirectory, inspectFile, readSnapshot, childPath, local, stamp };
