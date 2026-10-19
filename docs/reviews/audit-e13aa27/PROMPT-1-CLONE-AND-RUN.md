# Prompt 1 — clone and run IZDAR locally (for the demo video)

Paste everything below the line to the local agent.

---

You are setting up the IZDAR Industrial desktop app on this computer so the owner can record a demo video today.
Do NOT change any source code. Only clone, install, run, and generate demo data. Report every command you ran and its result.

## 1. Requirements
- Git, Node.js **22.20.0** exactly (the repo has `.nvmrc`). Check with `node -v`.
  - Windows: install nvm-windows if needed, then `nvm install 22.20.0` and `nvm use 22.20.0`.
  - macOS/Linux: `nvm install 22.20.0 && nvm use 22.20.0`.
  - Node older than 22.13 will NOT work (built-in SQLite is missing). npm will refuse to install with a wrong Node (`engine-strict`) — that is expected, fix Node, do not remove the check.
- About 1.5 GB free disk space. Internet access for `npm ci` (downloads Electron).

## 2. Clone the right branch
The repository is private; use the GitHub account that has access to `T-T-Founders`.
```bash
git clone --branch v1.1.0-izdar-new-feel https://github.com/T-T-Founders/izdar-industrial.git
cd izdar-industrial
git log --oneline -1
```
The last commit must be `e13aa27` or newer on branch `v1.1.0-izdar-new-feel`. Do not use `main` (it is the old 1.0.2).

## 3. Install the desktop app
```bash
cd apps/desktop
npm ci
```
If `npm ci` fails while downloading Electron (proxy/antivirus), run it again once. If it still fails, report the exact error and stop.

Quick sanity check (should print no errors):
```bash
npm run check
```

## 4. Launch modes (run each from `apps/desktop`)
Close the app window before starting the next mode.

A) **Designed Home screen with demo scenes (best for the video).** Uses a throw-away profile, nothing is saved:
```bash
npm run demo -- --scene=issues
npm run demo -- --scene=ok
npm run demo -- --scene=gaps
npm run demo -- --scene=over
npm run demo -- --scene=issues --issues=10 --days=5
npm run demo -- --tz=none
```
On Windows PowerShell, if `--` arguments are swallowed, use: `node scripts/dev-demo.cjs --scene=issues`.

B) **Trial mode with synthetic plant data** (separate demo database, real calculations):
```bash
npx electron . --demo
```

C) **Normal start** (empty, like a real user):
```bash
npm start
```

## 5. Demo data for the «Охрана труда» (labor safety) module
Generate synthetic registers (302 fictional employees, controlled violations):
```bash
node scripts/hse-demo-data.cjs ../../demo-data/hse --date 2026-10-19
```
Then in the app (mode B or C): sidebar top switch **«Охрана труда»** → **Реестры** → upload each of the 6 files from `demo-data/hse` (employees, medical checkups, briefings, knowledge checks, PPE issues, PPE norms) and confirm column mapping → **Проверка** → run the check. Expected result: **74 «Нужно исправить» + 27 «Проверьте»**.
Optional ESF demo data (no UI yet, generator only): `node scripts/esf-demo-data.cjs ../../demo-data/esf`.

## 6. If the window does not open
- Windows: allow the app in Windows Defender / SmartScreen if asked; run the terminal as the normal user (not as Administrator).
- Linux without a desktop: use `xvfb-run -a npm start` only for testing; for video you need a real desktop.
- Report the full terminal output.

## 7. Report back
1. `node -v`, the commit hash, and the result of `npm ci` and `npm run check`.
2. Which launch modes opened a window (A/B/C) and any errors in the terminal.
3. Whether the HSE check showed 74 + 27.
4. The full path of the project folder (the next agent will work there).
