"use strict";
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { approveDirectory, verifyDirectory, inspectFile, readSnapshot, local, childPath } = require('../src/hub-paths.cjs');
async function setup(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hub-paths-'))), input = path.join(root, 'input'); await fs.mkdir(input);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, input, folder: await approveDirectory(input) };
}
test('rejects network, device, relative, traversal and renderer-made child paths before accessing the filesystem', () => {
  for (const candidate of ['\\\\server\\share', '//host/share', '\\\\?\\C:\\exports', '\\\\.\\C:', 'relative', 'C:relative', 'C:\\exports\\..\\secret', 'C:\\exports\u0000x']) assert.throws(() => local(candidate, 'win32'), /hub.unsafePath/);
  for (const name of ['../a.csv', '/tmp/a.csv', 'a:b.csv', 'sub\\file.csv', 'a.xlsx.exe']) assert.throws(() => childPath({ path: '/approved' }, name), /hub.unsafePath/);
  assert.doesNotThrow(() => local('C:\\approved\\exports', 'win32'));
});
test('approved identity refuses folder links, ancestor links, protected roots and replacement directories', async t => {
  const x = await setup(t), alias = path.join(x.root, 'alias'); await fs.symlink(x.input, alias, 'junction');
  await assert.rejects(approveDirectory(alias), /hub.unsafePath/);
  await assert.rejects(approveDirectory(path.join(alias, 'child')), /ENOENT|hub.unsafePath/);
  await assert.rejects(approveDirectory(x.input, { isProtected: () => true }), /hub.unsafePath/);
  await fs.rename(x.input, path.join(x.root, 'original')); await fs.mkdir(x.input);
  await assert.rejects(verifyDirectory(x.folder), /hub.folderChanged/);
});
test('symbolic links, hard links, oversized and empty files cannot become source snapshots', async t => {
  const x = await setup(t), target = path.join(x.root, 'outside.csv'); await fs.writeFile(target, 'synthetic');
  await fs.symlink(target, path.join(x.input, 'symbolic.csv'));
  await assert.rejects(inspectFile(x.folder, 'symbolic.csv'), /hub.unsafePath/);
  await fs.link(target, path.join(x.input, 'hard.csv'));
  await assert.rejects(inspectFile(x.folder, 'hard.csv'), /hub.unsafePath/);
  await fs.writeFile(path.join(x.input, 'empty.csv'), ''); await assert.rejects(inspectFile(x.folder, 'empty.csv'), /hub.fileIncomplete/);
  await fs.writeFile(path.join(x.input, 'big.csv'), Buffer.alloc(2097153)); await assert.rejects(inspectFile(x.folder, 'big.csv'), /hub.fileTooLarge/);
});
test('rewriting a stable file during a bounded handle read refuses the entire snapshot', async t => {
  const x = await setup(t), file = path.join(x.input, 'value.csv'); await fs.writeFile(file, 'synthetic source');
  const initial = await inspectFile(x.folder, 'value.csv'); let changed = false;
  const files = { ...fs, open: async (...args) => {
    const handle = await fs.open(...args);
    return { stat: (...args) => handle.stat(...args), close: () => handle.close(), read: async (...params) => { const read = await handle.read(...params); if (!changed) { changed = true; await fs.appendFile(file, ' appended'); } return read; } };
  } };
  await assert.rejects(readSnapshot(x.folder, 'value.csv', initial.fingerprint, { files }), /hub.fileIncomplete/);
  assert.equal((await fs.readFile(file, 'utf8')), 'synthetic source appended');
});
