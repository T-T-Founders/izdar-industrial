# Область G — CI/CD, supply chain, релизы

HEAD 786a083 (= tag `v1.0.1-preview.1` на origin). Репозиторий на GitHub **private** (gh api: `"visibility":"private"`), владелец `kandykbayevtagir-wq`.

## Что проверено

Прочитано полностью: `.github/workflows/ci.yml`, `codeql.yml`, `desktop-package-smoke.yml`, `desktop-preview-release.yml`, `desktop-release.yml`, `gateway-tests.yml`; `.github/dependabot.yml`, `CODEOWNERS`, `pull_request_template.md`; `apps/desktop/package.json`; `apps/desktop/scripts/release-assets.cjs`, `release-manifest.cjs`, `release-preflight.cjs`, `configure.cjs`, `check-syntax.cjs`; `apps/desktop/src/updater.cjs`, фрагменты `src/main.cjs` (runtimeConfig, gating обновлений) и `src/security.cjs` (`validateConfig`); `apps/web/package.json`; `services/api/requirements.txt`, `requirements-dev.txt`, структура `requirements.lock` / `requirements-dev.lock`; `services/gateway/build.py`; `data/contracts/archive-sha256.json`, `data/contracts/README.md`, `services/gateway/archive-sha256.json`; `pyproject.toml`, `LICENSE`, `docs/LICENSING.md`, `docs/DESKTOP_RELEASES.md`, `docs/releases/1.0.0.md`, `docs/releases/1.0.1.md`, `ops/systemd/*`, `.gitignore` (корень и `apps/desktop`), `.env.example` (оба), `scripts/check-validator-parity.py`, фрагмент `apps/desktop/scripts/smoke-installed-win.cjs` (проверка baseline-инсталлятора).

Структура `package-lock.json` (desktop, web) разобрана скриптом: lockfileVersion 3, 283 / 88 пакетов, все `resolved` на `registry.npmjs.org`, у всех есть `integrity`, нет `link`.

Выполнено (подробности в «Журнале команд»): `pip-audit` по обоим lock-файлам, `npm audit --json` для desktop и web, скан лицензий по lock-файлам npm и `importlib.metadata` для Python, grep секретов / e-mail / IP / хостов / названий компаний, история git (теги, merge-коммиты, прямые пуши в main, изменения архивированных файлов после заморозки, repoint хэшей в манифесте), запросы к GitHub REST API (visibility, rulesets, release assets, workflow runs, check-runs, PR reviews, логи CodeQL), скачивание опубликованных `SHA256SUMS.txt`, `release-manifest.json`, `desktop-sbom.cdx.json` и сверка с локальной генерацией, локальная пересборка `IZDAR-Gateway-1.0.1.pyz` и сравнение SHA-256 с опубликованным.

## Находки

### G-01 — Ветка main не защищена: нет rulesets/branch protection, PR сливаются автором без ревью, «required checks» не обязательны
- Область: G | Серьёзность: Medium | Уверенность: Confirmed
- Место: `AGENTS.md:28` («The parity corpus and archive SHA manifest are required checks»), `AGENTS.md:38` («require review plus green CI»), `.github/CODEOWNERS:1`
- Проблема и сценарий: GitHub на бесплатном плане не предоставляет rulesets/branch protection для private-репозитория, поэтому ни один из «required checks» (parity + archive SHA в `ci.yml:57-60`, CodeQL, npm audit) не является обязательным на уровне платформы, а `CODEOWNERS` не создаёт обязательного ревью. Фактическая практика это подтверждает: все проверенные PR (#64, #63, #49, #48, #47, #46) слиты собственным автором с пустым списком reviews; PR #63 и #64 слиты при красном CodeQL (см. G-02). Сценарий: один скомпрометированный или неаккуратный аккаунт с правом write пушит напрямую в `main` (или self-merge) коммит, который одновременно правит архивированный эвалюатор (например `apps/desktop/src/validation-v4.cjs`) и строку в `data/contracts/archive-sha256.json`; `check-validator-parity.py:147-151` проходит, поскольку манифест обновлён; никто второй не обязан это увидеть; тот же аккаунт может запустить `desktop-preview-release.yml` и опубликовать инсталлятор (см. G-06). Инвариант «archive SHA manifest — required check» существует только как шаг CI, а не как правило слияния.
- Доказательство:
```
$ gh api repos/kandykbayevtagir-wq/izdar-industrial/rulesets
{"message":"Upgrade to GitHub Pro or make this repository public to enable this feature.", "status":"403"}
$ gh api repos/.../pulls/64 --jq '{user:.user.login,merged_by:.merged_by.login}'  → {"user":"adaybekovt-boop","merged_by":"adaybekovt-boop"}
$ gh api repos/.../pulls/64/reviews → []   (то же для #63, #48, #47, #46; #49 — только комментарии github-advanced-security[bot])
$ gh api repos/.../commits/786a083.../check-runs → "CodeQL / python  completed  failure", "CodeQL / javascript-typescript  completed  failure"
```
- Рекомендация: либо перевести репозиторий в public / на план с rulesets, либо честно убрать из `AGENTS.md` формулировку «required checks» и заменить на «проверяется в CI, не блокирует слияние». При наличии rulesets: требовать PR, ≥1 approve от CODEOWNERS (не автор), required status checks `api-tests`, `web-build`, `desktop-security`, `Gateway / *`, запрет force-push и удаления, ограничение создания тегов `v*` на maintainers. До этого — минимум ручное правило «автор не сливает свой PR». (OWASP ASVS V14.2, SLSA source requirements: two-person review.)

### G-02 — CodeQL не работает с момента перевода репозитория в private; документация продолжает заявлять «CodeQL pass»
- Область: G | Серьёзность: Medium | Уверенность: Confirmed
- Место: `.github/workflows/codeql.yml:27` (`github/codeql-action/analyze`), `docs/IZDAR_1_0_PROGRESS.md:509`, `docs/DEVELOPMENT.md:72`, `docs/progress/STAGE8_STABILIZATION.md:49`
- Проблема и сценарий: Code scanning для private-репозитория недоступен без GitHub Advanced Security; с 2026-10-16T15:47Z (PR 4ee9b04 «correct download accessibility for private source repository») каждый запуск CodeQL падает на шаге analyze, включая push релизного коммита 786a083 и 0856ebf. До 14:45Z того же дня запуски были успешными. Из-за G-01 красный статус ничего не блокирует, а документы (`IZDAR_1_0_PROGRESS.md:509` «…npm audits and CodeQL pass», `DEVELOPMENT.md:72`, `STAGE8_STABILIZATION.md:49`) описывают работающий статический анализ. Результат: заявленный контроль отсутствует, а читатель due-diligence вводится в заблуждение.
- Доказательство:
```
$ gh api repos/.../actions/jobs/117142566889/logs | grep -i 'code scanning'
##[warning]... Details: Code scanning is not enabled for this repository. Please enable code scanning in the repository settings.
$ gh api .../workflows/codeql.yml/runs → 2026-10-16T18:54:13Z push failure 786a083; 15:51:32Z push failure 0856ebf; 15:47:08Z PR failure 4ee9b04; 14:45:10Z PR success cd56ce2
```
- Рекомендация: включить code scanning (GHAS для private, либо public-репозиторий) или временно отключить workflow и исправить документацию (`IZDAR_1_0_PROGRESS.md:509`, `DEVELOPMENT.md:72`, `STAGE8_STABILIZATION.md:49`) с явной пометкой «CodeQL недоступен с момента перевода в private». Нельзя оставлять постоянно красный job: он приучает игнорировать статусы.

### G-03 — `cryptography==44.0.3` с шестью известными advisories; апгрейд заблокирован ограничением `<45`; Python-зависимости не аудитируются в CI
- Область: G | Серьёзность: Medium | Уверенность: Confirmed
- Место: `services/api/requirements.txt:8` (`cryptography>=43.0,<45`), `services/api/requirements.lock:189`, `services/api/requirements-dev.lock:182`; `.github/workflows/ci.yml:35-47` (нет шага pip-audit)
- Проблема и сценарий: `pip-audit` по обоим lock-файлам находит в `cryptography 44.0.3`: PYSEC-2026-2141 (CVE-2026-26007, EC public key без проверки подгруппы, fix 46.0.5), PYSEC-2026-35 (CVE-2026-34073, name constraints, fix 46.0.6), PYSEC-2026-3552 (CVE-2026-69247, PKCS7 decrypt oracle, fix 50.0.0), PYSEC-2026-3553 (CVE-2026-69249, экспоненциальный blow-up при построении цепочки, fix 49.0.0), PYSEC-2026-3554 (CVE-2026-69248, wildcard escape name constraints, fix 49.0.0), GHSA-537c-gmf6-5ccf (статически слинкованный OpenSSL в wheels до 48.0.1). Фактическое использование в API — только `AESGCM` (`services/api/app/mfa.py:18`), поэтому X.509/PKCS7/EC-ветки не достижимы через API; но OpenSSL-advisory касается всей wheel. Верхняя граница `<45` делает Dependabot (pip, weekly) бесполезным для этого пакета, а CI выполняет `npm audit --audit-level=low` для обоих JS-деревьев (`ci.yml:74`, `ci.yml:103`) и ни одной проверки advisories для Python — несимметричный контроль.
- Доказательство:
```
$ venv/bin/pip-audit -r services/api/requirements.lock --no-deps --require-hashes -f json
Found 10 known vulnerabilities in 1 package   (exit=1)
cryptography 44.0.3: PYSEC-2026-2141→46.0.5, PYSEC-2026-35→46.0.6, PYSEC-2026-3552→50.0.0, PYSEC-2026-3553→49.0.0, PYSEC-2026-3554→49.0.0, GHSA-537c-gmf6-5ccf→48.0.1
$ grep -n pip-audit .github/workflows/*.yml → (пусто)
```
- Рекомендация: поднять ограничение (например `cryptography>=50,<51`), перегенерировать оба lock через `uv pip compile --generate-hashes`, добавить в `ci.yml` (job `api-tests`) и `gateway-tests.yml` (`gateway-lint`) шаг `pip-audit -r services/api/requirements-dev.lock --require-hashes` с тем же статусом, что и `npm audit`. (OWASP ASVS V14.2.1, CWE-1395.)

### G-04 — Signed-release workflow требует `visibility == public`, репозиторий private; документация противоречит сама себе; сигнинг-секреты выданы всему job'у
- Область: G | Серьёзность: Low | Уверенность: Confirmed
- Место: `.github/workflows/desktop-release.yml:60-61` (job `validate`), `:26-35` (job-level env с секретами), `docs/DESKTOP_RELEASES.md:5` vs `:10`
- Проблема и сценарий: `validate` делает `test "$visibility" = 'public'`; при текущем private это гарантированный отказ — единственный запуск (f6e0a84, 2026-10-16T13:35Z) завершился failure. `DESKTOP_RELEASES.md:5` утверждает «this repository is private», а `:10` — «distribution now uses the existing public source repository»; оператор релиза не может понять из документа, какое состояние ожидается. Кроме того, все семь сигнинг-секретов (`WIN_CSC_LINK`, `MAC_CSC_LINK`, пароли, Apple ID) объявлены как env **job'а** `validate` (строки 29-35), т.е. доступны и шагам `actions/checkout@v4`, `actions/setup-node@v4` (пинованы по подвижному тегу, см. G-07), хотя нужны только `release-preflight.cjs`.
- Доказательство:
```yaml
# desktop-release.yml:60-61
visibility="$(gh api "repos/$GITHUB_REPOSITORY" --jq '.visibility')"
test "$visibility" = 'public'
```
```
$ gh api repos/.../actions/workflows/desktop-release.yml/runs → {"conclusion":"failure","head_sha":"f6e0a84...","created_at":"2026-10-16T13:35:37Z"}
```
- Рекомендация: зафиксировать решение о канале распространения и привести `DESKTOP_RELEASES.md:5/10` и проверку в workflow к одному состоянию; перенести `secrets.*` из job-level env в env конкретного шага preflight (принцип минимального раскрытия секретов, GitHub Actions hardening guide).

### G-05 — «Provenance» в README — это неподписанный JSON, сгенерированный тем же publish-job'ом; верифицируемой цепочки нет
- Область: G | Серьёзность: Low | Уверенность: Confirmed
- Место: `README.md:59`, `apps/desktop/scripts/release-manifest.cjs:39-48`, `.github/workflows/desktop-preview-release.yml:133-136`
- Проблема и сценарий: README обещает «source/build provenance, SHA-256 checksums, an SBOM». Реальность: `release-manifest.json` и `SHA256SUMS.txt` вычисляются в job `publish` после `download-artifact` тем же `GITHUB_TOKEN`, которым создаётся релиз; ни `actions/attest-build-provenance`, ни sigstore, ни внешней подписи нет; `id-token: write` нигде не запрошен. Скомпрометированный build-job или аккаунт, дёрнувший workflow, выпускает инсталлятор и «provenance» к нему одновременно, и пользователь не может отличить это от честной сборки — чексуммы доказывают только целостность скачивания по TLS GitHub. Сам манифест это честно оговаривает (`disclaimer`, `platform_signatures_verified:false`), но слово «provenance» в README сильнее, чем то, что выдаётся. Отдельно: unsigned-инсталляторы → SmartScreen/Gatekeeper предупреждают; авто-обновления отключены, так что тихого апдейта нет (реальный риск ограничен «пользователь кликнул Run anyway»).
- Доказательство: скачанные с релиза `SHA256SUMS.txt` и `release-manifest.json` — внутренне согласованы (все 5 артефактов + манифест совпадают), `source_commit` = 786a083 = tag; но подписей нет:
```
"platform_signatures_verified": false, "channel": "preview",
"disclaimer": "Unsigned preview installers; automatic updates disabled. SHA-256 is not a digital signature."
```
- Рекомендация: добавить в build-job `actions/attest-build-provenance` для каждого инсталлятора (permissions `id-token: write`, `attestations: write`; доступность для private-репозитория на текущем плане нужно проверить — не подтверждено) или подписывать `SHA256SUMS.txt` ключом мейнтейнера вне CI (minisign/gpg) и публиковать публичный ключ в `docs/DESKTOP_RELEASES.md`; в README заменить «provenance» на «unsigned build manifest (source commit, run URL, SHA-256)». (SLSA Build L1→L2.)

### G-06 — Preview-релиз публикует любой write-коллаборатор без environment-гейта; релиз автоматически выходит из draft
- Область: G | Серьёзность: Low | Уверенность: Confirmed
- Место: `.github/workflows/desktop-preview-release.yml:24` (`validate` без `environment:`), `:114-118` (`publish`, `contents: write`), `:160` (`gh release edit --draft=false`)
- Проблема и сценарий: в отличие от `desktop-release.yml` (все job'ы в `environment: desktop-release`), preview-workflow не имеет никакого approval-гейта: `workflow_dispatch` на `main` + новый тег — и через ~15 минут непод писанный инсталлятор опубликован как prerelease под именем проекта. `v1.0.1-preview.1` запущен аккаунтом `adaybekovt-boop` (не владелец CODEOWNERS). В сочетании с G-01 один аккаунт контролирует и код, и артефакт. Смягчение: репозиторий private, скачивание требует авторизации.
- Доказательство:
```
$ gh api .../workflows/desktop-preview-release.yml/runs → {"actor":"adaybekovt-boop","event":"workflow_dispatch","head_sha":"786a083...","conclusion":"success"}
```
```yaml
# desktop-preview-release.yml:160
gh release edit "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --draft=false --prerelease --latest=false
```
- Рекомендация: повесить job `publish` на environment с required reviewer (второй человек), либо оставлять релиз в draft и снимать draft вручную после проверки `SHA256SUMS.txt` вне раннера.

### G-07 — Сторонние actions пинованы подвижными major-тегами, а не SHA
- Область: G | Серьёзность: Low | Уверенность: Confirmed
- Место: `.github/workflows/ci.yml:31` и ещё 33 вхождения (`actions/checkout@v4`, `actions/setup-node@v4`, `actions/setup-python@v5`, `actions/upload-artifact@v4`, `actions/download-artifact@v4`) во всех шести workflow; исключение — `codeql.yml:23,27` (SHA `f051dc8…`)
- Проблема и сценарий: тег `v4` переназначаем владельцем action; компрометация аккаунта/репозитория action (прецеденты 2025 г. с `tj-actions`, `reviewdog`) немедленно попадает в release-job'ы с `contents: write` и в `validate` с сигнинг-секретами (G-04). `dependabot.yml:237-241` уже следит за `github-actions`, поэтому SHA-пиннинг не создаёт ручной нагрузки.
- Доказательство:
```
$ grep -rn 'uses:' .github/workflows | grep -vc '@[0-9a-f]\{40\}' → 34
```
- Рекомендация: заменить на `uses: actions/checkout@<full-sha> # v4.x.y` для всех action; Dependabot будет обновлять SHA с комментарием версии. (OpenSSF Scorecard Pinned-Dependencies, CWE-829.)

### G-08 — `electron-updater` загружается в main-процессе безусловно, хотя в preview обновления выключены; переключатель лежит вне asar
- Область: G | Серьёзность: Low | Уверенность: Confirmed
- Место: `apps/desktop/src/main.cjs:7` (`require("./updater.cjs")` → `updater.cjs:7` `require("electron-updater")`), gating только в `main.cjs:294`; `apps/desktop/package.json:98-102` (`runtime-config.json` в `extraResources`), `main.cjs:72-74`
- Проблема и сценарий: в preview-сборке `updatesEnabled=false`, но модуль `electron-updater` (prod-dependency, 6.8.10) всё равно инициализируется при старте — лишняя поверхность для продукта, который «работает офлайн». `runtime-config.json` лежит в `resources/` вне asar и читается `JSON.parse` + `validateConfig`; любой процесс с правами пользователя (установка `perMachine:false` → `%LOCALAPPDATA%`) может выставить `updatesEnabled:true`, после чего приложение начнёт опрашивать GitHub Releases. Практический ущерб ограничен: `allowPrerelease=false`, стабильных релизов нет, а тот же процесс мог бы просто подменить всё приложение. Это гигиена, не уязвимость.
- Доказательство:
```js
// main.cjs:7
const { scheduleUpdates } = require("./updater.cjs");
// main.cjs:294
if (app.isPackaged && config.updatesEnabled) scheduleUpdates(win, version => localStore.prepareUpdateBackup(version));
```
- Рекомендация: ленивый `require("./updater.cjs")` внутри ветки `if`; для preview-канала рассматривать исключение `electron-updater` из пакета (`files`/`asarUnpack` не нужны — достаточно не грузить). Документировать в `docs/DESKTOP_RELEASES.md:30`, что `runtime-config.json` не защищён от локального редактирования.

### G-09 — Копилефт-компоненты в деревьях web и API не инвентаризованы в документации о лицензировании
- Область: G | Серьёзность: Low | Уверенность: Confirmed
- Место: `apps/web/package-lock.json` (`@img/sharp-libvips-*` 1.3.4, `@img/sharp-win32-*`/`sharp-wasm32` 0.35.5 — `LGPL-3.0-or-later`, optional, 14 пакетов), `services/api/requirements.lock:415,421` (`psycopg`, `psycopg-binary` — `LGPL-3.0-only`); `docs/LICENSING.md:36-41`
- Проблема и сценарий: `LICENSE` — проприетарный notice; LGPL при динамическом связывании/импорте совместим с проприетарным использованием, но требует сохранения уведомлений и права пользователя на замену библиотеки. Дерево Desktop (то, что реально дистрибутируется заказчику) чистое: 283 пакета, только MIT/ISC/BSD/Apache/BlueOak/0BSD/WTFPL/Python-2.0. Web/API — серверные, не дистрибутируются; риск юридический, не технический. GPL/AGPL/SSPL нигде не найдено.
- Доказательство: скан `license` полей lock-файлов и `importlib.metadata` (см. журнал): `psycopg==3.3.6 | LGPL-3.0-only`, `@img/sharp-libvips-linux-x64 1.3.4 LGPL-3.0-or-later optional`.
- Рекомендация: добавить в `docs/LICENSING.md` перечень копилефт-компонентов с указанием, в какой редакции они используются и что в Desktop-инсталляторе их нет; при будущей поставке Web/API on-prem приложить notices.

### G-10 — Мелкая гигиена (сгруппировано)
- Область: G | Серьёзность: Nit | Уверенность: Confirmed
- Место и суть:
  - `apps/desktop/package.json:30` — `sql.js: "^1.13.0"` единственный диапазонный спецификатор (lock даёт 1.14.2); используется только в `test/storage.test.cjs:101` для открытия legacy-фикстуры; стоит либо пинить точно, как остальное, либо вынести в комментарий, зачем он остаётся.
  - `.github/workflows/ci.yml:68` — `web-build` на Node 20, тогда как `api-tests` (`:50`) гоняет тот же `apps/web` на Node 22; `apps/desktop/package.json:117` требует `>=22.16.0`. Один major для всех job'ов.
  - `.gitignore` (корень) не содержит `*.sqlite*`, `release/`, `backups/`; `apps/desktop/.gitignore:2,4` закрывает `release/` и `build/runtime-config.json`. Electron `userData` вне репозитория, так что реальной утечки нет; но при ручных `smoke-*` запусках из корня файлы могут попасть в `git add -A`.
  - `apps/desktop/package.json:28` — `electron 44.7.1`: `npm audit` advisories не показывает; актуальный стабильный major Electron на октябрь 2026 я не могу подтвердить — не утверждаю, что версия устарела.
  - Git-метаданные содержат личные e-mail авторов (gmail/bk.ru/privaterelay) — обычная практика, не утечка; в файлах репозитория секретов и реальных адресов нет.

## Проверка заявленных инвариантов

| Инвариант | Статус | Доказательство |
|---|---|---|
| «The parity corpus and archive SHA manifest are required checks» (AGENTS.md:28) | **частично** | Шаг есть (`ci.yml:57-60` → `check-validator-parity.py:147-152`, `build.py:28-31` для gateway) и выполняется на push/PR; но обязательным на уровне GitHub не является (G-01). |
| «feature PRs … require review plus green CI» (AGENTS.md:38) | **нарушен** | Reviews пусты у #64/#63/#48/#47/#46; #63 и #64 слиты при failing CodeQL (G-01, G-02). |
| «never edit archived evaluators» / «Preserve … existing ledger hashes» | **держится** | Скрипт по истории: ни один из 47 файлов манифеста не менялся после коммита заморозки; `git log -p` манифеста показывает только диффы завершающей запятой, ни одного repoint хэша; `services/gateway/archive-sha256.json` не менялся с 355a745. |
| «CI uses hashed Python dependency locks» (ARCHITECTURE.md:71) | **держится** | 642 / 680 строк `--hash=sha256` в `requirements.lock` / `requirements-dev.lock`; `ci.yml:36`, `gateway-tests.yml:64` ставят `--require-hashes`; версии внутри диапазонов `requirements*.txt` (cryptography 44.0.3 ∈ `>=43,<45`, fastapi 0.143.0, pytest 9.1.1, ruff 0.17.0, pyright 1.1.414). |
| «npm audits» (ARCHITECTURE.md:71) | **держится** | `npm audit --audit-level=low` в `ci.yml:74,103`, preview `:72`; локально 0 уязвимостей в обоих деревьях. |
| «CodeQL» (DEVELOPMENT.md:72, PROGRESS.md:509) | **нарушен** | Все запуски с 15:47Z 2026-10-16 падают: «Code scanning is not enabled for this repository» (G-02). |
| «Published artifacts include source/build provenance, SHA-256 checksums, an SBOM» (README.md:59) | **частично** | SBOM — настоящий `npm sbom` CycloneDX 1.5, 267 компонентов, опубликованный файл поэлементно совпадает с локальной генерацией из lock; `SHA256SUMS.txt`/`release-manifest.json` согласованы и указывают на 786a083; «provenance» — неподписанное самоутверждение того же job'а (G-05). |
| «Automatic updates are disabled inside these installers» (DESKTOP_RELEASES.md:14) | **держится** | `configure.cjs:7` (`updatesEnabled` только при `IZDAR_DESKTOP_RELEASE=1`), `desktop-preview-release.yml:78-79` проверяет `updatesEnabled===false`, `main.cjs:294` гейтит `scheduleUpdates`; `release-manifest.json` опубликованного релиза: `auto_updates_enabled:false`. Оговорка G-08. |
| «Only expected assets are allowed; customer SQLite/CSV … rejected» (DESKTOP_RELEASES.md:16) | **держится** | `release-manifest.cjs:15-33` — allowlist имён, `lstat().isFile()`, непустой размер; фактический релиз содержит ровно 7 ожидаемых файлов. |
| «this repository is private» (DESKTOP_RELEASES.md:5) vs «public source repository» (:10) | **противоречие** | `gh api` → private; `desktop-release.yml:61` требует public (G-04). |
| Воспроизводимость gateway `.pyz` («reproducible», build.py:1) | **держится** | Локальная сборка на Python 3.13 дала SHA-256 `0b768016…` = опубликованному `IZDAR-Gateway-1.0.1.pyz`. |
| Permissions workflow'ов | **держится** | Все шесть файлов: top-level `permissions: contents: read`; `contents: write` только в `publish`/`publish-draft`; `security-events: write` только в CodeQL; нет `pull_request_target`, `continue-on-error`, `if: always()`, self-hosted, `actions/cache`. |

## Что сделано хорошо

- Минимальные permissions во всех workflow; `contents: write` строго на job'ах публикации (`desktop-preview-release.yml:117-118`, `desktop-release.yml:166-167`).
- Входы `workflow_dispatch` передаются через `env` и валидируются регулярным выражением до любого использования в shell (`desktop-preview-release.yml:40`, `desktop-release.yml:48-50`, повторно в `release-manifest.cjs:12`); в `run:` интерполируются только `github.repository` и boolean `inputs.preflight_only` — инъекции нет. Замечание из FINAL_1_0_ACCEPTANCE.md:50 о backticks в heredoc действительно устранено.
- Python lock'и с хэшами и `--require-hashes` в CI; npm lock'и v3 со 100 % `integrity`, единственный registry.
- SBOM — настоящий инструмент (`npm sbom`, CycloneDX 1.5), включает Electron/electron-builder несмотря на devDependencies, валидируется `validateSbom` (`release-assets.cjs:4-14`) и при генерации, и при сборке манифеста; опубликованный SBOM = lock.
- Gateway `.pyz` воспроизводим побайтно (фиксированные `date_time`, `ZIP_STORED`, сортировка, `external_attr`; `build.py:38-43`), перед упаковкой проверяет собственный архивный манифест (`build.py:28-31`).
- Baseline-инсталлятор 0.7.0, который CI реально запускает на раннере, прибит SHA-256 до выполнения (`smoke-installed-win.cjs:7-8`).
- `gateway-tests.yml:30` выставляет `core.autocrlf false` до checkout — байтовая точность архивов на Windows.
- Release-asset allowlist, запрет перезаписи существующих релизов/тегов (`desktop-preview-release.yml:43-50`, `desktop-release.yml:62-65`), `concurrency` по тегу.
- `codeql-action` пинован по SHA; Dependabot покрывает npm×2, pip, github-actions.
- Секреты: grep по ключевым словам/паттернам (`AKIA`, `ghp_`, `BEGIN PRIVATE`, hex-64 вне манифестов, e-mail, публичные IP) ничего не нашёл; тестовые адреса — `.invalid`/`.example`, IP — RFC 5737; `.env.example` пустые; `*.pem`, `*.key`, `.env*` в `.gitignore`.
- Preflight сигнинга печатает только имена отсутствующих секретов (`release-preflight.cjs:2-3,12`).

## Не проверено и почему

- Настройки branch protection (`/branches/main/protection`), environments (`/environments`), список коллабораторов и permissions — GitHub API через прокси возвращает 403; вывод о rulesets сделан по явному ответу API «Upgrade to GitHub Pro or make this repository public», о ревью — по `pulls/*/reviews`.
- Кто фактически может создавать теги — не видно без настроек репозитория; с учётом отсутствия rulesets — любой write.
- Реальная сборка Electron-инсталляторов (нет бинарника Electron в окружении) и поведение SmartScreen/Gatekeeper на unsigned-файлах; SHA-256 инсталляторов не пересчитывались (файлы 120–230 МБ), сверены только манифест/SUMS между собой и с размерами из API.
- Актуальный стабильный major Electron и доступность artifact attestations для private-репозитория на текущем плане — не могу подтвердить, не утверждаю.
- История force-push на origin: локальный клон свежий, reflog пустой; GitHub events API не запрашивался.
- Содержимое `services/gateway/tests/ci_run.py` и smoke-скриптов Windows (кроме проверки хэша baseline) — вне области G.

## Журнал команд

| Команда | Результат |
|---|---|
| `cat -n .github/workflows/*.yml .github/dependabot.yml CODEOWNERS pull_request_template.md` | прочитаны; top-level `contents: read` везде |
| `grep -rn 'uses:' .github/workflows` | 34 `@vN` + 2 SHA (codeql) |
| `grep -rn -E 'pull_request_target\|continue-on-error\|always()\|self-hosted\|actions/cache\|persist-credentials' .github/workflows` | (none) |
| python/yaml: `${{` внутри `run:` | только `github.repository` ×4, `inputs.preflight_only` ×1 |
| `cat -n apps/desktop/package.json`, `scripts/release-*.cjs`, `configure.cjs`, `check-syntax.cjs` | прочитаны |
| `grep -nE '^[A-Za-z0-9_.-]+==' requirements*.lock`; `grep -c -- '--hash=sha256'` | 26 / 36 пакетов; 642 / 680 хэшей |
| `pip-audit -r services/api/requirements-dev.lock --no-deps --require-hashes -f json` | exit 1: 10 записей / 6 уникальных ID в cryptography 44.0.3 |
| `pip-audit -r services/api/requirements.lock --no-deps --require-hashes -f json` | то же |
| `cd apps/desktop && npm audit --json` | 0 уязвимостей; 283 пакета (18 prod) |
| `cd apps/web && npm audit --json` | 0 уязвимостей; 88 пакетов |
| python-скан `license` в обоих package-lock | desktop: без копилефта; web: 14 × LGPL-3.0 (`@img/sharp-*`, optional) |
| `venv/bin/python` + `importlib.metadata` по именам из lock | psycopg/psycopg-binary LGPL-3.0-only; остальное permissive; certifi MPL-2.0 |
| `node -p require(...).version` | electron 44.7.1, electron-builder 26.17.0, electron-updater 6.8.10, sql.js 1.14.2, next 15.5.27, react 19.3.0 |
| `git tag -l` / `git ls-remote --tags origin` | локально тегов нет; на origin v0.5.0…v1.0.1-preview.1; `v1.0.1-preview.1` → 786a083 |
| `git log --merges --format='…%cn <%ce>…' -12` | PR-мержи через GitHub (`committer=GitHub <noreply@github.com>`) |
| `git log --first-parent --no-merges main` | 10 прямых коммитов в main, все 2026-10-14 (bootstrap) |
| python: для каждого файла манифеста — коммит заморозки и последующие изменения | 47 файлов, «later commits: NONE» у всех |
| `git log -p -- data/contracts/archive-sha256.json \| grep '^-\s*"'` | только диффы завершающей запятой, хэши не менялись |
| `gh api repos/…` | `"visibility":"private"` |
| `gh api repos/…/rulesets` | 403 «Upgrade to GitHub Pro or make this repository public» |
| `gh api repos/…/branches/main/protection`, `/environments`, `/collaborators` | 403 (прокси/integration) |
| `gh api repos/…/releases/tags/v1.0.1-preview.1` | prerelease, не draft, автор github-actions[bot], 7 assets, target 786a083 |
| `gh api …/actions/workflows/desktop-preview-release.yml/runs` | последний запуск actor `adaybekovt-boop`, success |
| `gh api …/actions/workflows/desktop-release.yml/runs` | 1 запуск, failure (f6e0a84) |
| `gh api …/commits/786a083/check-runs` | CI/gateway/release success; CodeQL ×2 failure |
| `gh api …/actions/workflows/codeql.yml/runs?per_page=20` | success до 14:45Z, failure с 15:47Z 2026-10-16 |
| `gh api …/actions/jobs/117142566889/logs \| grep -i 'code scanning'` | «Code scanning is not enabled for this repository» |
| `gh api …/pulls/{64,63,49,48,47,46}` + `/reviews` | автор = merged_by; reviews `[]` (49 — только бот) |
| `gh api -H 'Accept: application/octet-stream' …/releases/assets/{id}` × SHA256SUMS.txt, release-manifest.json, desktop-sbom.cdx.json | скачаны; SUMS ↔ manifest ↔ sha256(manifest) согласованы |
| `python3 services/gateway/build.py --output …/IZDAR-Gateway-1.0.1.pyz; sha256sum` | `0b768016e52e…` = опубликованному |
| `npm sbom --package-lock-only --sbom-format cyclonedx --sbom-type application` + сравнение | 267 = 267 компонентов, разница пустая; tool npm cli 10.9.9 |
| grep секретов (`password\|secret\|token\|api_key\|BEGIN PRIVATE\|AKIA\|ghp_\|github_pat_\|xox`) | только код/тесты, реальных значений нет |
| grep hex-64 вне манифестов | gateway-фикстуры, regulatory-sources, STAGE8, baseline-хэш в smoke-installed-win.cjs:7 |
| `git grep` e-mail / IP / URL-хостов / названий компаний и городов KZ | `.invalid`/`.example`, RFC 5737 + 1.1.1.1/8.8.8.8/169.254.169.254 в тестах; хосты izdar.org, stat.gov.kz, adilet.zan.kz, modbus.org; компаний/городов нет |
| `git ls-files \| grep -E 'pyc\|.env\|.sqlite\|release/\|runtime-config'` | только `.env.example` ×2 |
