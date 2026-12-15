/** Synthetic successful HTTP responses, independent of the runtime validator. */
export const oldChecks = {
  original_sha256: true, facility_binding: true, remediation_chain: true, canonical_source: true,
  summary: true, totals: true, timeline: true, measurements: true, findings: true,
};
export const integrity = {
  status: "verified" as const, method: "sha256-and-revalidation-v1",
  checks: { ...oldChecks, audit_binding: true, history_binding: true },
};
export const reportReceipt = (id: string, facilityId = "site") => ({
  id, facility_id: facilityId, created_at: "2026-10-01T00:00:00Z", integrity,
  dataset: { filename: "synthetic.csv", sha256: "a".repeat(64) },
  summary: { rows: 0, accepted_rows: 0, invalid_rows: 0, errors: 0, warnings: 0, facilities: 0 },
  records: [], totals: [], issues: [], timeline: [], remediations: [],
});

export const evidenceReceipt = (id: string) => ({
  signed: false, manifest_sha256: "b".repeat(64),
  manifest: {
    format: "izdar-evidence-manifest-v2", import_id: id, verification: integrity,
    facility: { id: "f", code: "KZ", tenant_id: "t" },
    source: { sha256: "a".repeat(64) }, remediation: { head: "0".repeat(64), events: 0 },
  },
});

const file = (id: string, day: number, total: number) => ({
  import_id: id, created_at: `2026-10-0${day}T00:00:00+00:00`,
  source: { filename: id + ".csv", sha256: String(day).repeat(64) },
  // A rejected row need not be invalid.
  quality: { rows: 2, accepted_rows: 1, invalid_rows: 0, errors: 0, warnings: 0, accepted_percent: 50 },
  indicators: [{ indicator: "CO2", total_kg: total }],
});
export const comparison = () => ({
  facility_id: "facility-a", base: file("import-a", 1, 4), against: file("import-b", 2, 5),
  quality_delta: { rows: 0, accepted_rows: 0, invalid_rows: 0, errors: 0, warnings: 0 },
  indicator_deltas: [{ indicator: "CO2", base_total_kg: 4, against_total_kg: 5, delta_kg: 1, delta_percent: 25 }],
  comparison_basis: "imported_file_snapshot" as const, disclaimer: "Synthetic",
});
export const history = () => {
  const { base, against, facility_id } = comparison();
  return {
    facility_id, total_imports: 2, returned_imports: 2, limit: 12,
    order: "created_at_ascending" as const, integrity: { verified: 2, excluded: 0 },
    snapshots: [base, against], indicator_codes: ["CO2"], disclaimer: "Synthetic",
  };
};
