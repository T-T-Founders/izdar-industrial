"use strict";
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { bindHubIpc } = require('../src/hub-ipc.cjs');
const { guardIpc } = require('../src/security.cjs');
const { pathToFileURL } = require('node:url');
test('new IPC methods enforce exact trusted sender, argument shapes and native-only folder selection', async () => {
  const handlers = new Map(), site = '12345678-1234-1234-1234-123456789abc', job = '23456789-1234-1234-1234-123456789abc';
  const entry = path.resolve(__dirname, '../ui/index.html'), url = pathToFileURL(entry).href;
  const frame = { url }, sender = { mainFrame: frame, getURL: () => url }, win = { webContents: sender, isDestroyed: () => false };
  const guard = fn => guardIpc(fn, () => win, entry);
  let picks = 0, approved = null;
  const hub = { store: { hub: { facility: () => true } }, addFolder: (facility, selected) => { approved = { facility, selected }; return approved; }, status: () => ({ jobs: [] }) };
  bindHubIpc({ handle: (name, fn) => handlers.set(name, fn) }, guard, hub, { pick: async () => { picks++; return '/native/approved'; }, review: () => {} });
  const trusted = { sender, senderFrame: frame };
  for (const [name, handler] of handlers) {
    await assert.rejects(async () => handler({ sender: {}, senderFrame: frame }, site, job, 'active'), /Недоверенный|trusted|IPC/);
    await assert.rejects(async () => handler(trusted, ...Array(9).fill('/renderer/path')), /hub.invalidRequest/);
  }
  await assert.rejects(async () => handlers.get('izdar:hubPickFolder')(trusted, site, '/unapproved/path'), /hub.invalidRequest/);
  assert.equal(picks, 0); await handlers.get('izdar:hubPickFolder')(trusted, site);
  assert.deepEqual(approved, { facility: site, selected: '/native/approved' });
  await assert.rejects(async () => handlers.get('izdar:hubStatus')(trusted, site, -1), /hub.invalidRequest/);
  await assert.rejects(async () => handlers.get('izdar:hubStatus')(trusted, { __proto__: null }, 0), /hub.invalidRequest/);
});
test('all Hub UI and domain messages have matching RU/KK/EN catalogs', () => {
  const sandbox = { window: {}, document: { documentElement: {} }, Intl };
  const source = fs.readFileSync(path.resolve(__dirname, '../ui/i18n.js'), 'utf8'); vm.runInNewContext(source, sandbox);
  const keys = [...new Set([...source.matchAll(/"(hub\.[A-Za-z_.]+)"\s*:/g)].map(m => m[1]))]; assert.ok(keys.length >= 50);
  for (const language of ['ru', 'kk', 'en']) { sandbox.window.I18N.setLanguage(language); for (const key of keys) assert.notEqual(sandbox.window.I18N.t(key), key, language + ': ' + key); }
});
