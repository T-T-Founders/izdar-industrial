"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { atomicWrite } = require("./storage.cjs");

/** UI preferences only (language, theme). No measurement data is stored here. */
const LANGUAGES = Object.freeze(["ru", "kk", "en"]);
const THEMES = Object.freeze(["system", "light", "dark"]);
const FILE_NAME = "preferences.json";

function defaultLanguage(systemLocale) {
  const prefix = String(systemLocale || "").slice(0, 2).toLowerCase();
  return LANGUAGES.includes(prefix) ? prefix : "ru";
}

function sanitizePreferences(input, systemLocale) {
  const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  return Object.freeze({
    language: LANGUAGES.includes(source.language) ? source.language : defaultLanguage(systemLocale),
    theme: THEMES.includes(source.theme) ? source.theme : "system",
  });
}

async function readPreferences(folder, systemLocale) {
  let raw = {};
  try { raw = JSON.parse(await fs.readFile(path.join(folder, FILE_NAME), "utf8")); } catch { /* first run or unreadable: defaults */ }
  return sanitizePreferences(raw, systemLocale);
}

async function writePreferences(folder, input, systemLocale) {
  const clean = sanitizePreferences(input, systemLocale);
  await atomicWrite(path.join(folder, FILE_NAME), Buffer.from(JSON.stringify(clean) + "\n"));
  return clean;
}

module.exports = { LANGUAGES, THEMES, defaultLanguage, sanitizePreferences, readPreferences, writePreferences };
