"use strict";
const v1 = require("./forecast-v1.cjs");
const exportV1 = require("./forecast-export-v1.cjs");
function resolve(version) {
  if (version !== v1.VERSION) throw Error("forecast.unsupportedVersion");
  return v1;
}
function resolveExport(version) {
  if (version !== exportV1.VERSION) throw Error("forecast.unsupportedVersion");
  return exportV1;
}
module.exports = {
  VERSION: v1.VERSION,
  EXPORT_VERSION: exportV1.VERSION,
  resolve,
  resolveExport,
};
