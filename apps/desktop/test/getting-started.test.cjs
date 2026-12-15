"use strict";
// Executable README example. Use the same synthetic input in the Desktop
// Windows/macOS workstation and the separate Web/API workspace.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");

test("first-import.csv: review, save, reopen and verify the original bytes and totals", async t => {
  const name = "first-import.csv";
  const bytes = await fs.readFile(path.resolve(__dirname, "../../../data/synthetic", name));
  const digest = createHash("sha256").update(bytes).digest("hex");
  assert.equal(digest, "bdf9a9e3c198f78d86d08627d4025825ef8467ffe7d99760ffea6e76037c18bf", "See the README digest");
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-getting-started-"));
  let store;
  t.after(async () => {
    await store?.close();
    await fs.rm(folder, { recursive: true, force: true });
  });
  store = await LocalStore.open(folder);
  const org = await store.addOrganization("Synthetic");
  const site = await store.addFacility(org.id, "KZ-DEMO-A", "First import");
  const { mapping, preview } = store.previewIntake(site.id, name, bytes);
  assert.equal(preview.error, undefined);
  assert.equal(store.imports(site.id).length, 0);
  const { id } = await store.importMapped(site.id, name, bytes, { ...mapping, utc_offset_minutes: 300 });
  await store.close();
  store = null;

  // Cold replay: a warm in-process cache cannot satisfy these assertions.
  store = await LocalStore.open(folder);
  const saved = store.getImport(id);
  assert.equal(saved.dataset.sha256, digest);
  assert.deepEqual(saved.records.map(row => row.value_kg), [1.25, 2.75, 0.25]);
  assert.deepEqual(saved.totals, [
    { indicator: "CO2", total_kg: 4, count: 2 },
    { indicator: "SO2", total_kg: 0.25, count: 1 },
  ]);
  const verdict = store.verifyImport(id);
  assert.equal(verdict.status, "verified");
  t.diagnostic("Source SHA-256: " + digest);
  t.diagnostic("3 rows | CO2: 4 kg | SO2: 0.25 kg | " + verdict.status);
});
