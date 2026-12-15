"use strict";

const os = require("node:os");

// A worker can commit a correction and stop before returning its reply.
// Read the ledger once in that case; never retry the write. Only the next
// verified event by this operator, for this exact edit, is a receipt.
async function saveReviewedRow(worker, id, row, action, value, review) {
  // Preserve the reviewed five-argument IPC surface. The last argument is
  // the original reason or a reason bound to a specific file revision.
  if (typeof review === "string") return worker.run("remediateRow", [id, row, action, value, review]);
  if (!review || typeof review !== "object" || Array.isArray(review) || Object.keys(review).length !== 2 ||
      !Object.hasOwn(review, "reason") || typeof review.reason !== "string" ||
      !Object.hasOwn(review, "expectedHead") || typeof review.expectedHead !== "string" ||
      !/^[a-f0-9]{64}$/.test(review.expectedHead)) throw Error("ipc.invalidRequest");
  const { reason, expectedHead: head } = review;
  const args = [id, row, action, value, reason];
  const actor = os.userInfo().username;
  const verified = file => file?.id === id && file.integrity?.status === "verified" &&
    file.integrity.level === "full" && !file.integrity.failed?.length && Array.isArray(file.remediations);
  const receipt = file => {
    if (!verified(file)) return false;
    const event = file.remediations.at(-1);
    return Boolean(event) && event.import_id === id && event.source_sha256 === file.dataset?.sha256 &&
      event.previous_hash === head && event.hash === file.remediation_head &&
      event.sequence === file.remediations.length && event.actor === actor &&
      event.row_number === row && event.field === "value" && event.kind === action &&
      event.reason === reason.trim() && event.new_value === (action === "confirm" ? event.old_value : String(value).trim());
  };

  let failure;
  try {
    const result = await worker.run("remediateRow", [...args, head]);
    if (receipt(result)) return result;
  } catch (error) {
    if (error.message === "intake.reviewChanged") throw error;
    failure = error;
  }

  let current;
  try { current = await worker.run("getImport", [id]); }
  catch { throw Error("intake.saveUncertain"); }
  if (receipt(current)) return current;
  if (verified(current)) {
    if (current.remediation_head !== head) throw Error("intake.reviewChanged");
    // Validation refused an edit. Keep the specific row error when the
    // reviewed head is known to be unchanged.
    if (failure) throw failure;
  }
  throw Error("intake.saveUncertain");
}

module.exports = { saveReviewedRow };
