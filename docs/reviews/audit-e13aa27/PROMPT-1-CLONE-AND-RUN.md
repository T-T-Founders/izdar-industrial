# Prompt 1 — clone and run IZDAR locally

Paste everything below the line to the local agent.

---

You are setting up the IZDAR Industrial desktop app on this computer. Run only the real program — no demo or trial modes.
Do NOT change any source code. Only clone, install, run, and prepare synthetic input files. Report every command and its result.

## 1. Requirements
- Git and Node.js **22.20.0** exactly (the repo has `.nvmrc`). Check with `node -v`.
  - Windows: nvm-windows → `nvm install 22.20.0` and `nvm use 22.20.0`. macOS/Linux: `nvm install 22.20.0 && nvm use 22.20.0`.
  - Older Node will not work. If npm refuses to install because of the Node version (`engine-strict`), fix Node; do not remove the check.
- ~1.5 GB free disk, internet for `npm ci` (downloads Electron).

## 2. Clone
The repository is private; use the GitHub account with access to `T-T-Founders`.
```bash
git clone --branch v1.1.0-izdar-new-feel https://github.com/T-T-Founders/izdar-industrial.git
cd izdar-industrial
git log --oneline -1
```
Use branch `v1.1.0-izdar-new-feel` (not `main`, which is the old 1.0.2).

## 3. Install and check
```bash
cd apps/desktop
npm ci
npm run check
```
If `npm ci` fails downloading Electron, retry once; if it fails again, report the exact error and stop.

## 4. Start the program
```bash
npm start
```
This is the normal program with its own database. Do not use `--demo` or any other flag.

## 5. Input files to work with (synthetic, safe)
Generate files from the `apps/desktop` folder:
```bash
node scripts/hse-demo-data.cjs ../../input/hse --date 2026-10-19
node scripts/esf-demo-data.cjs ../../input/esf
```
(The scripts only write synthetic CSV/XLSX files with fictional names; they do not change the program.)
Ecology: in the program, create an enterprise and a site in «Настройки», then upload a CSV from `data/` in the repo
`data/synthetic/observations.csv` via «Загрузить файл» (the enterprise/site codes must match the file; if the import
reports a site mismatch, create the site with the code the error names).
Labor safety: switch the module at the top of the sidebar to **«Охрана труда»** → **Реестры** → upload the 6 files from
`input/hse` and confirm the column mapping → **Проверка** → run. Expected: **74 «Нужно исправить» + 27 «Проверьте»**.

## 6. If the window does not open
- Windows: allow the app in Defender/SmartScreen if asked; run as a normal user, not Administrator.
- Report the full terminal output.

## 7. Report back
1. `node -v`, commit hash, results of `npm ci` and `npm run check`.
2. Whether `npm start` opened the window; any terminal errors.
3. Ecology upload result and whether the HSE check showed 74 + 27.
4. Full path of the project folder (the next agent works there).
