"use strict";
const v1 = require("./approval-v1.cjs");
function resolve(version) {
  if (version !== v1.VERSION) throw Error("approval.unsupportedVersion");
  return v1;
}
function signingStatus() {
  return {
    available: false,
    provider: "NCALayer",
    reason: "official_api_and_test_identity_required",
    signed: false,
    submitted: false,
  };
}
module.exports = { resolve, signingStatus, VERSION: v1.VERSION };
