"use strict";
const v1 = require("./forecast-v1.cjs");
function resolve(version) {
  if (version !== v1.VERSION) throw Error("forecast.unsupportedVersion");
  return v1;
}
module.exports = { VERSION: v1.VERSION, resolve };
