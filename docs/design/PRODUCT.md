# PRODUCT.md

## Name

IZDAR Industrial (Desktop and Web preview).

## One sentence

A checker that stores a plant's emissions-measurement CSV/XLSX files and returns each file with its SHA-256 digest, accepted rows and row-level findings.

## Audience

A plant ecologist or process engineer in Kazakhstan. They assemble industrial environmental monitoring (ПЭК) data from sensor exports and lab sheets before submitting a report. They work on a shared office PC, often offline, and switch between Russian and Kazakh. Auditors read the same screens in English.

## Primary job of this screen

Check an import: see whether the file was accepted, which rows are broken, and prove that the stored file has not changed.

## Domain materials

- the SHA-256 digest of the source file, which acts as the seal on the evidence
- the hash chain of the remediation log
- row numbers, `observation_id`, `facility_id`, source codes such as `PLANT_A` or `sensor-01`
- kilograms per record, indicators (CO2, NOx, SO2, PM10)
- the ПЭК data-quality sheet (XLSX/CSV, no digital signature)
- facility and site registry

## Local / cultural context

Kazakhstan. Three working languages: Russian (default), Kazakh and English. Kazakh words run 10–30 % longer than Russian, so labels must wrap rather than truncate. Numbers use a space for thousands and a comma for decimals in RU/KK. Office monitors are often older TN panels, so contrast cannot rely on subtle greys.

## Anti-references

1. Linear-style SaaS dashboard, because purple glow and keyboard-first gloss are irrelevant to someone who opens the app twice a month to load a file.
2. Crypto/"blockchain" dashboards, because the hash chain must read as a notary's ledger, not as a token price ticker.
3. Cream editorial landing, because this is a work tool and nobody reads it for pleasure.

## Constraints from the human

- "Simplify the interface, then add the languages, and finally the themes."
- "Remove extra text, add smooth animations, improve the visual design."
- Keep the IZDAR blue identity (README: white/blue), refined rather than replaced.
- Light and dark theme.

## What we are not building

- No marketing hero inside the work tool.
- No KPI decoration that repeats the table below it.
- No "offline" badges repeated in three places. The fact is stated once.
- No regulatory claims: the UI never implies certified emissions accounting.
