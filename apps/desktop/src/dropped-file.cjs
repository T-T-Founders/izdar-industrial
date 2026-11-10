"use strict";
/**
 * A file dropped on the window reaches the main process as a path (the preload asks Electron for the path of
 * the dropped File with webUtils.getPathForFile; the renderer itself never builds it). The path is still
 * renderer input, so it is checked here before the same import as the file dialog reads it:
 * an absolute local path (no network share, device or extended-length prefix, which could make the computer
 * contact another machine), a .csv or .xlsx name, an existing regular file after links are resolved, within the
 * import size limit, and outside the application data folder. readLocalTable checks size and stability again.
 * The identity (device + file id) of the checked file travels with the path: the reader opens the path again
 * and refuses a handle on any other file, so swapping the file between this check and the read (a rename or
 * link change by another local process) cannot slip a different file past the checks.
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

/** Checks the dropped path; returns { path, identity } of the file to read, or throws a message for the operator. */
async function droppedTable(candidate, isProtected = () => false, { files = fs, platform = process.platform } = {}) {
  if (typeof candidate !== "string" || !candidate || candidate.length > PATH_LIMIT || /[\u0000-\u001f]/.test(candidate)) throw new Error(NOT_FOUND);
  const paths = platform === "win32" ? path.win32 : path.posix;
  // \\server\share, \\?\ and \\.\ (also written with /): never followed from a drop.
  if (/^[\\/]{2}/.test(candidate) || (platform === "win32" && !/^[A-Za-z]:[\\/]/.test(candidate)) || !paths.isAbsolute(candidate)) throw new Error(NOT_LOCAL);
  if (!EXTENSIONS.includes(paths.extname(candidate).toLowerCase())) throw new Error(WRONG_TYPE);
  let real, stat;
  try { real = await files.realpath(candidate); stat = await files.stat(real); }
  catch { throw new Error(NOT_FOUND); }
  if (/^[\\/]{2}/.test(real)) throw new Error(NOT_LOCAL);
  // A link named .csv that leads to another kind of file is refused as well.
  if (!EXTENSIONS.includes(paths.extname(real).toLowerCase())) throw new Error(WRONG_TYPE);
  if (!stat.isFile()) throw new Error(WRONG_TYPE);
  if (stat.size > LIMIT_BYTES) throw new Error(TOO_BIG);
  if (isProtected(real)) throw new Error(WRONG_TYPE);
  return { path: real, identity: { dev: stat.dev, ino: stat.ino } };
}

/** The resolved path only (callers that do not read the file themselves). */
async function droppedTablePath(candidate, isProtected, options) {
  return (await droppedTable(candidate, isProtected, options)).path;
}

module.exports = { droppedTable, droppedTablePath, EXTENSIONS, PATH_LIMIT };
