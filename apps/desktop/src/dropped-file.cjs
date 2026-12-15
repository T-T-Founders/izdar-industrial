"use strict";
/**
 * A file dropped on the window reaches the main process as a path (the preload asks Electron for the path of
 * the dropped File with webUtils.getPathForFile; the renderer itself never builds it). The path is still
 * renderer input, so it is checked here before the same import as the file dialog reads it:
 * an absolute local path (no network share, device or extended-length prefix, which could make the computer
 * contact another machine), a .csv or .xlsx name, an existing regular file after links are resolved, within the
 * import size limit, and outside the application data folder. readLocalTable checks size and stability again.
 */
const fs = require("node:fs/promises");
const path = require("node:path");
const { LIMIT_BYTES } = require("./validation.cjs");

const EXTENSIONS = Object.freeze([".csv", ".xlsx"]);
const PATH_LIMIT = 4096;
const WRONG_TYPE = "Перетащите файл CSV или XLSX";
const NOT_LOCAL = "Перетащите файл с диска этого компьютера или выберите его кнопкой «Загрузить файл»";
const NOT_FOUND = "Файл не найден: перетащите его ещё раз";
const TOO_BIG = "Размер файла превышает 2 МиБ";

/** Checks the dropped path; returns the resolved path of the file to read, or throws a message for the operator. */
async function droppedTablePath(candidate, isProtected = () => false, { files = fs, platform = process.platform } = {}) {
  if (typeof candidate !== "string" || !candidate || candidate.length > PATH_LIMIT || /[\u0000-\u001f]/.test(candidate)) throw new Error(NOT_FOUND);
  const paths = platform === "win32" ? path.win32 : path.posix;
  // \\server\share, \\?\ and \\.\ (also written with /): never followed from a drop.
  const isLocal = file => paths.isAbsolute(file) && !/^[\\/]{2}/.test(file) &&
    (platform !== "win32" || /^[A-Za-z]:[\\/]/.test(file));
  if (!isLocal(candidate)) throw new Error(NOT_LOCAL);
  if (!EXTENSIONS.includes(paths.extname(candidate).toLowerCase())) throw new Error(WRONG_TYPE);
  let real, stat;
  try { real = await files.realpath(candidate); }
  catch { throw new Error(NOT_FOUND); }
  if (!isLocal(real)) throw new Error(NOT_LOCAL);
  // A link named .csv that leads to another kind of file is refused as well.
  if (!EXTENSIONS.includes(paths.extname(real).toLowerCase())) throw new Error(WRONG_TYPE);
  if (isProtected(real)) throw new Error(WRONG_TYPE);
  try { stat = await files.stat(real); }
  catch { throw new Error(NOT_FOUND); }
  if (!stat.isFile()) throw new Error(WRONG_TYPE);
  if (stat.size > LIMIT_BYTES) throw new Error(TOO_BIG);
  return real;
}

module.exports = { droppedTablePath, EXTENSIONS, PATH_LIMIT };
