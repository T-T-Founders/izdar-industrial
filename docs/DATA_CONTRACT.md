# Draft CSV contract — v0.2 development implementation

This is a testing data schema, **not** a Kazakhstan governmental emissions form and **not** an EU CBAM declaration.

POST /api/v1/validate accepts multipart CSV in the field named file, returns dataset (filename, sha256, schema, mode), summary, totals, timeline, records, issues, disclaimer.

## Columns

| Name | Type | Constraints |
| --- | --- | --- |
| observation_id | identifier | 1–64 characters, letters/digits/underscore/hyphen, unique per source_id |
| facility_id | identifier | Same ID syntax |
| source_id | identifier | Same ID syntax |
| observed_at_utc | timestamp | UTC ISO-8601, offset zero |
| indicator | enum | CO2, SO2, NOX (demo only) |
| value | decimal | finite nonnegative, demo sanity limit 1e12 in source units |
| unit | enum | kg, g, t |
| status | enum | raw, reviewed, rejected |

Exactly the eight column names are required. UTF-8 and UTF-8 BOM are accepted. No duplicate headers, unknown columns, paths in filenames or null bytes. Maximum 2 MiB and 5,000 CSV records per upload.

The API returns error and warning events with row, field, code, severity and message. Invalid records are omitted from per-indicator totals. Rejected status creates a warning but also excludes the record. Values in kg are for basic trend presentation only, not legal emissions calculations.

Potential outliers are flagged if a value is greater than four times the median of at least five accepted readings for the *same* indicator. A warning is not a legal alarm.

Known limits: no Excel, real source mappings, persisted evidence chain, tenant/site isolation, auth, anti-abuse rate limiting or reviewed emission factors. CSV row numbers count logical records, not physical lines if quoted multiline cells occur.
