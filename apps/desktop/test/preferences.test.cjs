"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { sanitizePreferences, readPreferences, writePreferences } = require("../src/preferences.cjs");

test("preferences accept only known languages and themes", () => {
  assert.deepEqual({ ...sanitizePreferences({ language: "kk", theme: "dark" }) }, { language: "kk", theme: "dark" });
  assert.deepEqual({ ...sanitizePreferences({ language: "de", theme: "neon", extra: 1 }, "en-US") }, { language: "en", theme: "system" });
  assert.deepEqual({ ...sanitizePreferences(null, "fr-FR") }, { language: "ru", theme: "system" });
  assert.deepEqual({ ...sanitizePreferences(["kk"], "kk-KZ") }, { language: "kk", theme: "system" });
});

test("preferences round-trip through disk and survive a corrupted file", async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-prefs-"));
  try {
    assert.deepEqual({ ...await readPreferences(folder, "ru-RU") }, { language: "ru", theme: "system" });
    await writePreferences(folder, { language: "en", theme: "light", path: "/etc/passwd" }, "ru-RU");
    const stored = JSON.parse(await fs.readFile(path.join(folder, "preferences.json"), "utf8"));
    assert.deepEqual(stored, { language: "en", theme: "light" });
    assert.deepEqual({ ...await readPreferences(folder, "ru-RU") }, { language: "en", theme: "light" });
    await fs.writeFile(path.join(folder, "preferences.json"), "{not json");
    assert.deepEqual({ ...await readPreferences(folder, "kk-KZ") }, { language: "kk", theme: "system" });
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});
