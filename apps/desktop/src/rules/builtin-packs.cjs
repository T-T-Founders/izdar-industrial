"use strict";
/**
 * Packs shipped with the application. They are installed on first use (rulesEnsureBuiltinPack); the id is a closed list, so nothing is
 * read from a renderer-supplied name or path. Installing is idempotent: the same content is the same hash.
 */
const PACKS = Object.freeze({
  "hse-kz-v1": () => require("./packs/hse-kz-v1.json"),
  "hse-kz-v2": () => require("./packs/hse-kz-v2.json"),
  "hse-kz-v3": () => require("./packs/hse-kz-v3.json"),
  "hse-kz-v4": () => require("./packs/hse-kz-v4.json"),
  "acc-esf-kz-v1": () => require("./packs/acc-esf-kz-v1.json"),
  "acc-esf-kz-v2": () => require("./packs/acc-esf-kz-v2.json"),
});
const BUILTIN_IDS = Object.freeze(Object.keys(PACKS));

/** A fresh deep copy of the shipped pack `id`; throws rules.packNotFound for any other name. */
function loadBuiltinPack(id) {
  if (typeof id !== "string" || !Object.hasOwn(PACKS, id)) throw new Error("rules.packNotFound");
  return JSON.parse(JSON.stringify(PACKS[id]()));
}

module.exports = { BUILTIN_IDS, loadBuiltinPack };
