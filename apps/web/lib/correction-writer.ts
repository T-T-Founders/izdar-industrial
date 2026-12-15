import { ApiError, STALE_CORRECTION } from "./errors";
import type { ImportReport, RemediationRequest } from "./types";

const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const invalid = () => new ApiError(502, "Invalid correction response");

/** One writer per reviewed snapshot/batch. Never retry a write automatically. */
export function correctionWriter(
  original: ImportReport,
  actor: string,
  post: (change: RemediationRequest) => Promise<ImportReport>,
  readBack: () => Promise<ImportReport>,
) {
  const guarded = original.supports_remediation_precondition === true;
  let expected = original.remediation_head;
  const sameFile = (r: ImportReport) => r?.id === original.id && r.facility_id === original.facility_id
    && r.tenant_id === original.tenant_id && r.dataset?.sha256 === original.dataset.sha256;

  function receipt(r: ImportReport, change: RemediationRequest) {
    if (!sameFile(r) || r.integrity?.status !== "verified" || !Array.isArray(r.remediations)) return;
    const event = r.remediations.find(entry => entry?.previous_hash === expected);
    if (event && event.import_id === original.id && event.source_sha256 === original.dataset.sha256
      && event.actor === actor && event.row_number === change.row_number && event.field === "value"
      && event.kind === change.action && event.reason === change.reason.trim() && digest(event.hash)
      && event.new_value === (change.action === "confirm" ? event.old_value : change.new_value?.trim())) {
      return event.hash;
    }
  }

  return async (change: RemediationRequest): Promise<ImportReport> => {
    if (guarded && !digest(expected)) throw invalid();
    try {
      const response = await post(guarded ? { ...change, expected_remediation_head: expected } : change);
      if (!sameFile(response)) throw invalid();
      if (!guarded) return response; // Earlier servers reject unknown request fields.
      const next = receipt(response, change);
      if (!next) throw invalid();
      // A competing write may already follow ours in the response. Never
      // advance a batch past a decision the operator has not reviewed.
      expected = next;
      return response;
    } catch (error) {
      if (!guarded || !(error instanceof ApiError) || error.retryAfterSeconds
        || !(error.status === 0 || error.status === 408 || error.status >= 500)) throw error;
      // The commit can succeed before its response is lost. Only a verified,
      // matching event at the expected position can acknowledge this request.
      const current = await readBack();
      const next = receipt(current, change);
      if (!next) {
        if (sameFile(current) && current.integrity?.status === "verified" && current.remediation_head !== expected) {
          throw new ApiError(409, STALE_CORRECTION);
        }
        throw error;
      }
      expected = next;
      return current;
    }
  };
}
