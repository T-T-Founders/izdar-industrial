# Synthetic observation import draft — NOT a regulatory template

Version: draft-0.1. This format is intended to test ETL and quality checks. It is not a Kazakhstan regulatory form, CBAM declaration, or emissions accounting methodology.

## CSV columns

| Column | Type | Description |
| --- | --- | --- |
| observation_id | string | Unique within an import source |
| facility_id | string | Synthetic facility identifier |
| source_id | string | Originating device/file-system identifier |
| observed_at_utc | RFC 3339 string | Measurement time with Z offset |
| indicator | string | e.g. CO2, SO2 or NOX; semantic mapping required |
| value | decimal | Raw observed value; negative values must be handled as exceptions |
| unit | string | Explicit source unit (e.g. kg); never assume a unit |
| status | string | raw, reviewed, rejected (demo vocabulary) |

## Import requirements (planned, not yet implemented)
- Reject missing required columns, unsupported encodings, invalid dates or values.
- Return per-row errors rather than silently dropping observations.
- Preserve the original file bytes with digest and metadata; never replace raw data on edit.
- Detect duplicates by (source_id, observation_id), scoped by tenant.
- Version mappings and preserve original units and timestamps.
- No derived CO2e or CBAM calculations without an approved, versioned methodology.

The file in data/synthetic/ contains fabricated examples only.
