# Kazakhstan reporting source register

Checked 2026-10-15. Machine-readable snapshot:
`apps/desktop/src/regulatory-sources-v1.json`. **No specialist review has occurred;
no definition is regulator-aligned or electronically submittable.** This register
precedes the reporting implementation. Do not copy unofficial templates or
silently adopt an earlier year's legal rules.

| Workflow | Primary evidence observed | Verification and blockers |
|---|---|---|
| ПЭК / ӨЭБ | [Adilet metadata](https://old.adilet.zan.kz/rus/docs/V2100023553/info): order 250, adopted 2021-07-14, registered 2021-07-15 / 23553; amendment date 2026-03-30. [Consolidated act](https://adilet.zan.kz/rus/docs/V2100023553), [2026 amending act](https://old.adilet.zan.kz/rus/docs/V2600038268). Title covers categories I/II. | Full consolidated text/effective dates, frequency, field definitions, units, rounding, filing channel and machine schema remain unverified. New site returned a JavaScript shell; old text/download timed out. No environmental expert approval. |
| ФНО 870.00 | [KGD notice 2026-04-08](https://nursultan.kgd.gov.kz/ru/news/uvazhaemye-nalogoplatelshchiki-1-164466) confirms 2026 versions under Finance order 695 dated 2025-11-12 and availability in new KNP ISNA. [Act reference](https://adilet.zan.kz/rus/docs/V2500037390). | The notice is not a field schema or legal revision history. Current fields/instructions, frequency, taxpayer/category applicability, units, tax rounding/rates/effective dates remain unverified. No tax professional approval. New 2026 forms are unavailable in old KNP/SONO, so an old package must not be treated as current. |
| 2-ТП (воздух) / 2-ТП (ауа) | [BNS 2026 forms](https://stat.gov.kz/ru/respondents/statistical-forms/) links the form/instructions archive. Downloaded both PDFs, which identify order 25 dated 2022-09-16, appendices 5/6. Annual form; stationary sources. [BNS indicator page](https://stat.gov.kz/ru/ecologic-indicators/28462/air_pollutant_emissions/) independently confirms the form identity. | Actual PDF field definitions captured, but current consolidation/effective dates/applicability and specialist approval remain open. Archive's 2023 Last-Modified and PDF's 2022 order do not establish that later amendments are absent. No official electronic submission schema obtained. |

## Captured 2-ТП evidence (not an approved mapping)

The form records taxpayer identity, actual facility location/KATO, emission and
category questions, seven mass/treatment/permit columns, stationary-source counts
and an appendix of substance codes. Section 4 uses **tonnes**, with instructions
allowing up to five decimal places; a legal rounding mode was not established.
Instructions include the arithmetic relation emitted = untreated + entering
capture − captured. Unknown treatment quantities cannot be inferred from a
measured emitted total. The appendix distinguishes substance code from statistical
code (SO2: 0330/001; NO2: 0301/004). No automatic taxonomy alignment is approved.
The BNS indicator publication's aggregate units are not the form's field units.

Only controlled temporary filenames were used to inspect the public archive;
no scripts/macros from it were executed. PDF/source bytes are not bundled as a
purported approved template. Full capture hashes:

- Archive: `9539fd6c64c1484896d04e2307f61f2555f5e162e8030acdba813c263f635fd5`.
- Instructions PDF: `ef5db68a6213ae1bbdd84e0e5d353d8f2cd690ed9caad037c4a9cb88d9dcb728`.
- Form PDF: `c17984a6e518a4e6f38a83a53844daa66449952e5f67c94e46d80507d9519be2`.

## Engineering boundary and specialist checklist

Safe work can implement versioned **internal review packages** for these three
workflows: selected facility/period, provenance-pinned accounting lines, explicit
missing/manual fields, immutable revisions, validation, XLSX and canonical JSON.
Such packages must use IZDAR internal field IDs, not invent government cell IDs
or a visually mimicked certified blank. A form adapter/official mapping remains
disabled until the gaps above are resolved. Candidate quarter/year constraints
must be labeled product draft constraints, not verified legal filing frequency.

A named independent specialist must approve consolidated source/effective dates,
applicability, every field/unit/code, rounding, methodology and wording, then match
a versioned official template/reference example. Tax rules need separate finance
review. KATO syntax validation alone cannot prove a code exists in the current
classifier. Government filing is not implemented; no endpoint authorization or
real signature identity has been supplied. SIGNED/SUBMITTED cannot be inferred
from hashes or exporting a file.
