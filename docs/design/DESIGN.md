# DESIGN.md

Shared by `apps/desktop/ui` and `apps/web`. Any new value is added here first.

## Position

A measurement register that reads like a well-kept lab journal printed on blue-ruled office paper. Numbers and digests are the content. The chrome around them is quiet: one blue, tinted greys, a single mono face for anything that must be compared character by character.

## Why this is not an Anthropic cliché

- **Not Cream & Terracotta:** the identity is the existing IZDAR blue, and the paper is a cool office white tinted with that blue. There is no serif and no warm accent.
- **Not Cyber-Dark:** dark mode is a deep blue-grey of the same hue as the accent. Status colours are muted and never acid.
- **Not Broadsheet:** radius is 4–8 px rather than 0, there are no hairline column rules or tracked mono eyebrows, and the mono face is reserved for data such as digests, codes and IDs.

## Color tokens (OKLCH, hue 255–263)

| Token | Light | Dark | Job |
|---|---|---|---|
| `--bg` | `oklch(96.8% .008 255)` | `oklch(16.8% .018 258)` | base page canvas |
| `--bg-tint` | `oklch(95.4% .013 255)` | `oklch(15.2% .02 258)` | top ambient canvas tint |
| `--surface` | `oklch(100% 0 0)` | `oklch(21.2% .022 258)` | opaque panels, tables, inputs |
| `--surface-subtle` | `oklch(98.4% .005 255)` | `oklch(19.2% .02 258)` | table headers, stat cards, technical details |
| `--surface-glass` | `oklch(99% .004 255 / .84)` | `oklch(20.5% .022 258 / .82)` | translucent sidebar & sticky notice |
| `--fg` | `oklch(24% .042 262)` | `oklch(94% .012 255)` | primary text |
| `--mute` | `oklch(48% .028 258)` | `oklch(73% .025 255)` | secondary text, column heads |
| `--line` | `oklch(89.5% .015 255)` | `oklch(30% .024 258)` | borders, dividers |
| `--line-strong` | `oklch(82% .022 255)` | `oklch(38% .03 258)` | control hover borders, active accents |
| `--hover-soft` | `oklch(95.2% .014 256)` | `oklch(25% .028 258)` | restrained row, nav, and button hover |
| `--accent` | `oklch(48% .19 263)` | `oklch(73% .13 258)` | the one action, the selected item |
| `--accent-fg` | `oklch(99% 0 0)` | `oklch(18% .04 262)` | text on accent |
| `--accent-soft` | `oklch(94.8% .028 258)` | `oklch(28.5% .048 260)` | active nav, focus halo, selected history item |
| `--ok` | `oklch(50% .12 155)` | `oklch(76% .13 155)` | accepted, verified |
| `--ok-soft` | `oklch(95.5% .028 155)` | `oklch(25% .04 155)` | verified seal & valid quality fill |
| `--warn` | `oklch(55% .12 70)` | `oklch(81% .12 80)` | warnings |
| `--warn-soft` | `oklch(96% .03 75)` | `oklch(26% .04 80)` | warning badge & intake note fill |
| `--danger` | `oklch(52% .19 27)` | `oklch(71% .16 25)` | errors, mismatch |
| `--danger-soft` | `oklch(95.8% .028 27)` | `oklch(25.5% .045 25)` | error badge & alert banner fill |
| `--shadow-sm` | `0 1px 2px oklch(22% .03 258 / .04), 0 2px 6px oklch(22% .03 258 / .03)` | `0 1px 2px oklch(0% 0 0 / .22), 0 2px 6px oklch(0% 0 0 / .16)` | resting panels |
| `--shadow` | `0 2px 6px oklch(22% .03 258 / .06), 0 8px 20px oklch(22% .03 258 / .05)` | `0 4px 12px oklch(0% 0 0 / .32), 0 10px 24px oklch(0% 0 0 / .24)` | sticky notice, mobile drawer |

The status colours earn their place because a findings list is the product. Each one is used only on status marks, never as decoration.

## Surface & glassmorphism policy (Industrial Fluent UI)

- **Mica-inspired canvas:** `body` uses a top-to-bottom subtle ambient tint (`--bg-tint` → `--bg` over 260px) so `--surface` panels sit clearly above the workspace without heavy drop shadows.
- **Selective frosted glass:** `backdrop-filter: blur(14px) saturate(1.15)` with `--surface-glass` is applied only to the persistent `.sidebar` and floating `.notice` / `.topbar` via `@supports`.
- **Opaque data surfaces:** tables, forms, calculation outputs, reports, and remediation panels always use opaque `--surface` / `--surface-subtle` for readability and GPU efficiency on ordinary Windows business hardware.
- **Fallbacks:** unsupported engines, `@media (prefers-reduced-transparency: reduce)`, and `@media (forced-colors: active)` fall back automatically to solid `--surface` with `backdrop-filter: none`.

## Type roles

| Role | Family | Weights | Size | Used for |
|---|---|---|---|---|
| Body | `system-ui, "Segoe UI Variable Text", "Segoe UI", Roboto, sans-serif` | 400/500/600/700 | 14px / 1.5 | UI, forms, tables |
| Title | same | 700, tracking −0.02em | `clamp(20px, 1.2rem + .6vw, 26px)` | page title only |
| Data | `ui-monospace, "Cascadia Mono", Consolas, monospace` | 400/600 | 12.5px, `tabular-nums` | digests, IDs, codes |

No webfonts: Desktop is offline and its CSP is `font-src 'self'`. The system stack also renders Kazakh Cyrillic (ә, ғ, қ, ң, ө, ұ, ү, һ, і) natively on Windows and macOS.

## Radius scale

| Token | Value | Used on |
|---|---|---|
| `--r-0` | 0 | tables, the digest seal groups |
| `--r-sm` | 6px | buttons, inputs, badges |
| `--r-md` | 10px | panels |

## Density

Regular. The unit is 4px, and spacing steps are 4/8/12/16/20/24/32/40. Panels have 20/22px padding and 18px between them; the main column stops at 1200px so forms do not stretch across wide monitors.

## Motion philosophy

Motion appears only when state changes, and it shows what changed.

Allowed:
- view change: the first panels fade in with a 5px rise (200 ms, ease-out), 25 ms apart, capped at 75 ms
- same-screen result reveal (`.result-reveal`): when a calculation, coverage check, report draft, finance scenario, approval packet, forecast run, gateway preview, intake mapping preview, or row-remediation form is newly loaded on the current screen, that single section fades in with a 4px rise once (180 ms) and does not replay on unrelated redraws or exports
- active history selection (`.active-item`): the currently inspected calculation run, report revision, finance scenario, approval packet, or forecast run is highlighted in its history list
- busy feedback: `#content[aria-busy=true]` gently accents `.page-head`; `#intake-form[data-preview-busy=true]` dims the preview table during column-mapping recalculation
- the selected sidebar item grows a 3px accent bar (`scaleY`, 180 ms)
- a disclosure (`<details>`) rotates its chevron and fades its content in (160 ms); a section kept open across a redraw does not replay it
- notice arrives from the top (180 ms) and leaves the same way (160 ms); consecutive notices of the same severity update text without re-triggering layout reflow
- the overview bars grow from the baseline once when the screen opens (400 ms, 18 ms stagger)
- the edited row flashes `--accent-soft` once after a remediation is saved, and `.facts-updated` subtly highlights the updated summary counters
- **signature:** after "Check file", the check-code groups confirm one by one (40 ms stagger)
- theme switch: colours transition over 200 ms
- controls: border, focus ring and background transition over 120 ms; button press is a 1px translate

Budget: CSS only, `transform`/`opacity`/colour only, never layout properties, no `infinite` animation on Desktop, no permanent `will-change`, nothing runs while the screen is idle.

Forbidden: hover scale, fade-up on scroll, looping shimmer on loaded data, pulsing dots. Everything collapses to instant under `prefers-reduced-motion: reduce`.

## Signature (exactly one)

**Name:** Digest seal.

**What it is:** after the user presses "Check file" on the file report, a sentence says whether the file is unchanged, and the file's check code (SHA-256, 64 hex characters) appears in the data face as eight groups of eight characters, the way a notary writes a register number. The groups light up `--ok` left to right, or turn `--danger` on a mismatch. The code is never shown as standing text, because the worker does not need it until they ask for proof.

**Why a competitor cannot take it:** it is the product's own proof of evidence made visible. Without stored source bytes and a re-hash there is nothing to animate.

**What stays quiet:** stat numbers have no colour, panels have no icons, and the sidebar has no illustrations.

## Layout concept

A sidebar grouped in the order of the work — Overview, then **Data** (files, sources & periods, equipment data, corrections), **Calculations** (emissions calculation, forecast, cost scenarios), **Reporting** (reports, approvals) and **Settings** (companies & sites) — with one line icon per item. Then a header row with the page title and one primary action ("Upload file", only on the file screens), the company and site selectors under it, then the content. There is no breadcrumb because the sidebar already says where you are.

```
+------------+------------------------------------------+
| IZDAR      | Title                          [Upload]  |
| ▦ Overview | [company ▾] [site ▾]                     |
| Data       |------------------------------------------|
|  Files     | one-line note (what this is not)         |
|  Sources   | +--------------------------------------+ |
|  Equipment | | result: numbers, table               | |
|  Corrections| | > Technical details  [Download …]    | |
| Calculations| +--------------------------------------+ |
| Reporting  | +--------------------------------------+ |
| Settings   | | form                                  | |
| RU KK EN ◐ | +--------------------------------------+ |
+------------+------------------------------------------+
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

### Plain words (1.0 simplification)

The audience is environmental engineers, not developers. Visible labels use their words:

| Instead of | Say |
|---|---|
| SHA-256, hash, digest | check code — only inside "Technical details", as «Контрольный код (SHA-256)» |
| Export JSON / XLSX · Export snapshot | Download data / Download Excel |
| Sheet XLSX / Sheet CSV | PEK sheet · Excel / PEK sheet for import (CSV) |
| Save JSON package / Open JSON package | Download review package / Open equipment file |
| snapshot, run, stream, binding, revision, successor | calculation, source and pollutant, what a row measures, version |
| Industrial accounting / Gateway / Report drafts | Emissions calculation / Equipment data / Reports |
| ISO 8601, UTC offset, IANA zone | an example placeholder (`2026-10-01T00:00+05:00`) and "time zone" |
| `interval-mass-v1` and other algorithm ids | Mass per interval, Concentration × flow, … |

**Technical details pattern.** Check codes, algorithm versions, authors and chain information live in one collapsed «Технические сведения» block per result. Optional evidence fields (gas flow, document check codes for typed company details) sit in a collapsed group inside their form; required fields are never collapsed. Dropdowns and history lines name items by date, never by a hash prefix.

**One-line notes.** Each screen states once, in one short muted line, what its result is not (not official, not signed, not a tax). These lines are required by the product policy and are shortened, never removed. Standing hints that repeat a label are removed; a "first N shown" note appears only when the limit is actually reached.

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
