# DESIGN.md

Shared by `apps/desktop/ui` and `apps/web`. Any new value is added here first.

## Position

A measurement register that reads like a well-kept lab journal printed on blue-ruled office paper. Numbers and digests are the content. The chrome around them is quiet: one blue, tinted greys, a single mono face for anything that must be compared character by character.

## Why this is not an Anthropic cliché

- **Not Cream & Terracotta:** the identity is the existing IZDAR blue, and the paper is a cool office white tinted with that blue. There is no serif and no warm accent.
- **Not Cyber-Dark:** dark mode is a deep blue-grey of the same hue as the accent. Status colours are muted and never acid.
- **Not Broadsheet:** radius is 4–8 px rather than 0, there are no hairline column rules or tracked mono eyebrows, and the mono face is reserved for data such as digests, codes and IDs.

## Color tokens (OKLCH, hue 255–262)

| Token | Light | Dark | Job |
|---|---|---|---|
| `--bg` | `oklch(97.4% .007 255)` | `oklch(17.5% .018 258)` | page |
| `--surface` | `oklch(100% 0 0)` | `oklch(21.5% .022 258)` | panels, tables, sidebar |
| `--fg` | `oklch(25% .045 262)` | `oklch(94% .012 255)` | primary text |
| `--mute` | `oklch(49% .03 258)` | `oklch(73% .025 255)` | secondary text, column heads |
| `--line` | `oklch(90.5% .016 255)` | `oklch(31% .025 258)` | borders, dividers |
| `--accent` | `oklch(48% .19 263)` | `oklch(73% .13 258)` | the one action, the selected item |
| `--accent-fg` | `oklch(99% 0 0)` | `oklch(18% .04 262)` | text on accent |
| `--accent-soft` | `oklch(95.5% .025 258)` | `oklch(29% .05 260)` | active nav, hover |
| `--ok` | `oklch(50% .12 155)` | `oklch(76% .13 155)` | accepted, verified |
| `--warn` | `oklch(55% .12 70)` | `oklch(81% .12 80)` | warnings |
| `--danger` | `oklch(52% .19 27)` | `oklch(71% .16 25)` | errors, mismatch |

The status colours earn their place because a findings list is the product. Each one is used only on status marks, never as decoration.

## Type roles

| Role | Family | Weights | Size | Used for |
|---|---|---|---|---|
| Body | `system-ui, "Segoe UI", Roboto, sans-serif` | 400/600/700 | 14px / 1.5 | UI, forms, tables |
| Title | same | 700, tracking −0.02em | `clamp(20px, 1.2rem + .6vw, 26px)` | page title only |
| Data | `ui-monospace, "Cascadia Mono", Consolas, monospace` | 400/600 | 12.5px, `tabular-nums` | digests, IDs, codes |

No webfonts: Desktop is offline and its CSP is `font-src 'self'`. The system stack also renders Kazakh Cyrillic (ә, ғ, қ, ң, ө, ұ, ү, һ, і) natively on Windows and macOS.

## Radius scale

| Token | Value | Used on |
|---|---|---|
| `--r-0` | 0 | tables, the digest seal groups |
| `--r-sm` | 4px | buttons, inputs, badges |
| `--r-md` | 8px | panels |

## Density

Regular. The unit is 4px, and spacing steps are 4/8/12/16/24/32.

## Motion philosophy

Motion appears only when state changes, and it shows what changed.

Allowed:
- view change: content fades in with a 4px rise (160 ms, ease-out)
- notice arrives from the top (180 ms) and leaves the same way
- the edited row flashes `--accent-soft` once after a remediation is saved
- **signature:** after "Check file", the digest groups confirm one by one (40 ms stagger)
- theme switch: colours transition over 200 ms
- button press: 1px translate (feedback)

Forbidden: hover scale, fade-up on scroll, looping shimmer on loaded data, pulsing dots. Everything collapses to instant under `prefers-reduced-motion: reduce`.

## Signature (exactly one)

**Name:** Digest seal.

**What it is:** after the user presses "Check file" on the file report, the 64-hex SHA-256 of the source file appears in the data face as eight groups of eight characters, the way a notary writes a register number. The groups light up `--ok` left to right, or turn `--danger` on a mismatch. The digest is never shown as standing text, because the worker does not need it until they ask for proof.

**Why a competitor cannot take it:** it is the product's own proof of evidence made visible. Without stored source bytes and a re-hash there is nothing to animate.

**What stays quiet:** stat numbers have no colour, panels have no icons, and the sidebar has no illustrations.

## Layout concept

A sidebar with four sections, then a header row with the page title, the scope selectors and one primary action, then the content. There is no breadcrumb because the sidebar already says where you are.

```
+--------+---------------------------------------------+
| IZDAR  | Title                 [org ▾][site ▾] [Import]|
|        |---------------------------------------------|
| ▦ Overv| 4 numbers in one strip                      |
| ▤ Impor| +-----------------------------+ +---------+ |
| ≡ Audit| | recent imports (table)      | | accepted| |
| ▥ Sites| |                             | | % bars  | |
|        | +-----------------------------+ +---------+ |
| RU KK EN|                                            |
| ◐ theme|                                             |
+--------+---------------------------------------------+
```

## Content model

```
BLOCK: Overview numbers
JOB:   know how much is stored and how much needs attention
SHAPE: one strip of four label/value pairs
NOT:   four cards with captions repeating the label
```
```
BLOCK: Recent imports
JOB:   open the file you just loaded
SHAPE: table, newest first, filename + date + accepted + errors
NOT:   activity feed with avatars
```
```
BLOCK: Import report
JOB:   prove what was stored and what is wrong with it
SHAPE: title, digest seal, 2 facts (accepted of total, errors / warnings), findings list, records table
NOT:   4-card info grid with uppercase labels
```
```
BLOCK: Findings
JOB:   find the broken row
SHAPE: list: row number, message, field badge
NOT:   alert boxes
```

## Uniqueness tests

1. *Swap logo, name and two accents — still plausible for another company?* Not on the report screen: the digest seal, the row-level findings and the ПЭК export belong to this product only. The overview alone would be generic, which is why it was cut down to one strip and one table.
2. *Would this palette appear for a generic "modern SaaS" prompt?* Blue is the existing brand, not a default pick. To keep it from reading as generic SaaS blue, the neutrals are tinted to the same hue and there is no gradient or purple.

## Domain artifact on the page

The SHA-256 digest seal.

## States that exist

- [x] empty: one sentence plus one action
- [x] error: instructs the user what to do
- [x] loading: skeleton on web, the instant local read on desktop
- [x] overflow: long filenames wrap, digests break into groups, tables scroll inside their own container
- [x] zero data
- [x] mobile ~390 px (web)
- [x] `:focus-visible`
- [x] `prefers-reduced-motion`

## Chanel check

Removed before shipping: the "LOCAL INDUSTRIAL ANALYTICS" hero, the privacy box, the cloud pill, eyebrows above every panel, breadcrumbs, captions under stat numbers and the fake avatar.

## Copy rule: the 40-year-old shift worker

Every visible string must pass one question: would a plant worker who loads a file once a week need this to do the job? If not, it goes.

- Removed: version and "offline" line, the regulatory disclaimer footer, the database path, hash snippets in lists, import UUIDs, contract codes (`negative_value`) and column badges on findings, the hash and import-ID columns in the correction log, explanatory notes under thresholds, the audit chain and remediation, totals that add up rows across overlapping files, "норма" badges on every valid row.
- Renamed: "Импорт" → "Файл / Загрузить файл", "Проверить целостность" → "Проверить файл", "Журнал исправлений" → "Исправления".
- Kept: what tells the worker which rows are broken and lets them fix those rows.

## Stage 7 desktop workflow and accessibility

The overview adds one scoped work route (files → periods → Core → report draft →
internal review). Counts are plain metadata, never approval/readiness checkmarks.
The period is explicit; files/periods are site-wide, downstream counts are per
selected period. No new colour or typography token is introduced.

Use existing 8/12/16/24px spacing. Route columns have a 170px minimum; below 760px
CSS viewport width the sidebar uses 180px and the main gutter 16px. Metadata
lists stack at this width. A 1100px Windows window at 200% zoom must keep the
page within its viewport, with wide tables scrolling inside named regions.

A focus-visible skip button (8px top/left, 8px × 12px padding) focuses the title
without changing the trusted file URL. Same-screen redraws preserve keyboard
position; new pages focus the heading. Form errors name and describe fields,
status and error announcements differ, captions/column headers name tables,
and scroll regions join Tab order only when they overflow. The sidebar itself
scrolls on short windows so language/theme/backup controls stay reachable.
Reduced-motion preference applies to programmatic scrolling as well as CSS;
forced-colour selection has a visible outline independent of background colour.
Automated checks do not replace Windows screen-reader and native Kazakh review.
