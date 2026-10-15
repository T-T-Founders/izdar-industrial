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
    reason: "test_identity_and_signature_validation_required",
    connectivity_probe_available: true,
    signed: false,
    submitted: false,
  };
}
module.exports = { resolve, signingStatus, VERSION: v1.VERSION };
