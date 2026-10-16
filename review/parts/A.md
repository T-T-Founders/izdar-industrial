# Область A — Безопасность Electron-десктопа (apps/desktop)

HEAD 786a083. Все номера строк — текущие (проверены `sed -n`/`grep -n`).

## Что проверено

Прочитано полностью: `apps/desktop/src/main.cjs` (334), `security.cjs` (87), `preload.cjs` (76), `updater.cjs` (61), `preferences.cjs` (36), `ncalayer-probe.cjs` (228), `demo-splash.cjs` (54), `intake-boundary.cjs` (21), `accounting-worker.cjs` (47), `core-worker.cjs` (69), `sqlite.cjs` (38), `storage.cjs` (743, целиком), все `*-ipc.cjs` (accounting, approval, core, finance, forecast, gateway, report), `ui/index.html` (65), `ui/app.js` (1888, целиком), `ui/i18n.js` — функции `t/interpolate/serverText/issueText/applyStatic` (строки 520–575) и grep по DOM-синкам, `scripts/configure.cjs`, `release-preflight.cjs`, `release-manifest.cjs`, `release-assets.cjs`, `build/entitlements.mac.plist`, `package.json` (секция `build`), `intake-v3.cjs` (validateMapping 508–548, suggest/detectHeader), `accounting.cjs` (DTO-валидаторы 1–40), фрагменты `accounting-store.cjs`, `core-store.cjs`, `approval/finance/forecast/report-store.cjs` (источник `actor`).
Тесты: `test/security.test.cjs`, `final-hardening.test.cjs`, `updater.test.cjs`, `ncalayer.test.cjs`, `accounting-security.test.cjs`, `core-security.test.cjs` прочитаны полностью; у `hardening.test.cjs`, `approvals/finance/forecast/reports-security.test.cjs`, `gateway-ipc.test.cjs` прочитаны заголовки тестов.
Документация: `docs/SECURITY.md`, `docs/DESKTOP_RELEASES.md` (grep "update"), `apps/desktop/README.md`; `.github/workflows/*` — grep по `configure.cjs`, `IZDAR_DESKTOP_RELEASE`, `CSC_*`, `publish`.
Библиотеки: `node_modules/electron-updater/out/NsisUpdater.js` (`verifySignature`), `app-builder-lib/out/publish/PublishManager.js` (`publisherName`).

`build/runtime-config.json` в репозитории отсутствует (генерируется `scripts/configure.cjs` в CI); проверено по workflow.

## Таблица IPC-поверхности (preload → канал → обработчик → guard → валидация)

Все 68 методов `window.izdar.*` (`preload.cjs:93–161`) отображаются 1:1 на 68 `ipcMain.handle("izdar:…")`. Проверено программно: ни одной регистрации `ipcMain.handle` без обёртки `guarded(`/`one(` (`grep -n "ipcMain.handle(" src/*.cjs | grep -v "guarded(\|one("` → только многострочные регистрации, у каждой на следующей строке `guarded(`). `guarded` = `guardIpc` (`security.cjs:70–75`) → `isTrustedIpcSender` (`security.cjs:64–68`): `event.sender === mainWindow.webContents && event.senderFrame === mainFrame && URL === pathToFileURL(entrypoint)` + маскирование внутренних ошибок (`main.cjs:52–62`). Преloadа `ipcRenderer.send` нет; `invoke` замкнут на фиксированный префикс `izdar:`; объект заморожен.

Легенда: SG = sender guard; AV = валидация аргументов в main (тип/арность/неизвестные ключи).

| preload-метод | канал | обработчик | SG | AV | Примечания |
|---|---|---|---|---|---|
| status | izdar:status | main.cjs:137 | да | нет args | возвращает пути dataFile/backupFolder (тот же пользователь) |
| getPreferences | izdar:getPreferences | main.cjs:141 | да | — | только чтение |
| setPreferences | izdar:setPreferences | main.cjs:144 | да | да | `sanitizePreferences` (preferences.cjs:240) — enum language/theme, остальное отбрасывается |
| organizations | izdar:organizations | main.cjs:154 | да | — | |
| createOrganization | izdar:createOrganization | main.cjs:155 | да | да | `validateLabel` (storage.cjs:107) ≤160, без control/bidi |
| facilities | izdar:facilities | main.cjs:156 | да | частично | `organizationId \|\| null` → bound-параметр SQL; не-строка → TypeError node:sqlite → «Неверный запрос» |
| createFacility | izdar:createFacility | main.cjs:157 | да | да | `SITE_CODE` regex, `validateLabel`, org exists (storage.cjs:355–358) |
| indicators | izdar:indicators | main.cjs:158 | да | — | константа |
| facilityLimits | izdar:facilityLimits | main.cjs:159 | да | да | facility exists |
| setFacilityLimits | izdar:setFacilityLimits | main.cjs:160 | да | да | массив ≤100, только известные поля, `validateLimitProfile` (storage.cjs:379–384) |
| setReportingOffset | izdar:setReportingOffset | main.cjs:161 | да | да | целое, −720..840, кратно 15 (storage.cjs:392) |
| imports | izdar:imports | main.cjs:162 | да | частично | bound-параметр |
| importDetails | izdar:importDetails | main.cjs:163 | да | частично | bound-параметр; «Импорт не найден» |
| verifyImport | izdar:verifyImport | main.cjs:164 | да | частично | то же |
| remediateRow | izdar:remediateRow | main.cjs:165 | да | да | row int ≥2, action enum, reason str ≤1000 без control/bidi, value→String (storage.cjs:674–681); actor = `os.userInfo()` в main, не из renderer |
| auditTrail | izdar:auditTrail | main.cjs:166 | да | частично | bound-параметр |
| importIndex | izdar:importIndex | main.cjs:167 | да | да | facility exists |
| pickImport | izdar:pickImport | main.cjs:172 | да | да | facility exists; путь только из `dialog.showOpenDialog`; чтение ограничено 2 МиБ (intake-boundary.cjs:291,299); байты остаются в main, renderer получает token+preview |
| reviewSheet | izdar:reviewSheet | main.cjs:201 | да | да | token regex (main.cjs:196), `Number.isInteger(sheet)`; out-of-range → `detectHeader` → «не найдена таблица» |
| previewMapping | izdar:previewMapping | main.cjs:205 | да | да | token + `validateMapping` (intake-v3.cjs:512–548: plain-object, allow-list ключей, индексы в пределах ширины, enum-значения, ≤64 КБ) |
| commitImport | izdar:commitImport | main.cjs:209 | да | да | то же; `headers` перезаписываются из source (storage.cjs:532) |
| cancelImport | izdar:cancelImport | main.cjs:215 | да | нет | `pending.delete(token)` с любым типом — безвредно |
| pickGateway | izdar:pickGateway | gateway-ipc.cjs:8 | да | да | arity 1, string, facility exists; путь только из диалога |
| commitGateway | izdar:commitGateway | gateway-ipc.cjs:21 | да | да | arity 3, типы, token===, facilityId===, expiry; одноразовый |
| cancelGateway | izdar:cancelGateway | gateway-ipc.cjs:28 | да | да | arity 1, string |
| exportPek | izdar:exportPek | main.cjs:216 | да | да | format enum; `verifyImport` перед экспортом (storage.cjs:712); путь из `showSaveDialog` + `assertNotProtected` |
| backup | izdar:backup | main.cjs:231 | да | нет args | путь из диалога; `backupTo` → `isDatabasePath` (storage.cjs:735–739) |
| template | izdar:template | main.cjs:241 | да | да | facility exists; путь из диалога + `assertNotProtected`; `site.code` ограничен `SITE_CODE` |
| listEmissionSources, createEmissionSource, listReportingPeriods, createReportingPeriod, listPeriodMeasurements, createPeriodMeasurement, getPeriodCoverage | izdar:<имя> | accounting-ipc.cjs:9–15 | да | да | arity ===1; строгие DTO `accounting.cjs:10–16` (`object()` отвергает неизвестные ключи, не-plain прототип) — тест accounting-security.test.cjs:28–33 |
| listCoreRevisions, createCoreRevision, listCoreFacts, createCoreFact, calculateCore, getCoreRun, listCoreRuns, closeCorePeriod, getCorePeriodState, verifyCoreClosure, getCoreBinding | izdar:<имя> | core-ipc.cjs:4 | да | да | arity ===1; DTO `core-domain` (`d.object/d.id/d.scope`) — тест core-security.test.cjs:5–23 |
| listReportDefinitions | izdar:listReportDefinitions | report-ipc.cjs:8 | да | да | arity 0 |
| listReportRevisions, createReportRevision, getReportRevision | izdar:<имя> | report-ipc.cjs:20 | да | да | arity 1 + DTO в report-store |
| exportReportRevision | izdar:exportReportRevision | report-ipc.cjs:24 | да | да | arity 2, format ∈ {xlsx,json}; сохранение через диалог + `assertNotProtected` (main.cjs:125–136) |
| listFinanceRules, createFinanceRule, listFinanceScenarios, createFinanceScenario, getFinanceScenario | izdar:<имя> | finance-ipc.cjs:10 | да | да | arity 1 + DTO |
| exportFinanceScenario | izdar:exportFinanceScenario | finance-ipc.cjs:17 | да | да | arity 2, enum; диалог + `assertNotProtected` (main.cjs:112–122) |
| listApprovalPackets, createApprovalPacket, appendApprovalDecision, getApprovalPacket | izdar:<имя> | approval-ipc.cjs:10 | да | да | arity 1 + DTO (`core.object`) |
| signingStatus | izdar:signingStatus | approval-ipc.cjs:10 | да | да | arity 0 |
| exportApprovalPacket | izdar:exportApprovalPacket | approval-ipc.cjs:18 | да | да | arity 1; диалог + `assertNotProtected` (main.cjs:101–111) |
| listForecastRuns, createForecastRun, getForecastRun | izdar:<имя> | forecast-ipc.cjs:8 | да | да | arity 1 + `input()` DTO (forecast-store.cjs:22–30) |
| exportForecastRun | izdar:exportForecastRun | forecast-ipc.cjs:15 | да | да | arity 2, enum; диалог + `assertNotProtected` (main.cjs:85–95) |
| probeNCALayer | izdar:probeNCALayer | main.cjs:97 | да | да | arity 0; фиксированный endpoint |

Вывод по поверхности: ни один обработчик не принимает путь к файлу, URL, SQL-фрагмент или actor/username от renderer. Все записи на диск идут только через `dialog.showSaveDialog` + `assertNotProtected`/`isDatabasePath` + `atomicWrite` (tmp + rename, 0600). Чтение файлов — только через `dialog.showOpenDialog` + `readLocalTable` с лимитом 2 МиБ. Actor везде — `os.userInfo().username` в главном потоке (accounting-store.cjs:17, core-store.cjs:25, report-store.cjs:305, finance-store.cjs:26, approval-store.cjs:29, forecast-store.cjs:90) и передаётся в worker как готовая `attribution` — monkeypatch `--demo` (main.cjs:19–22) применяется корректно.

## Находки

### A-01 — Electron fuses не настроены: RunAsNode/NODE_OPTIONS/inspect включены, ASAR-integrity выключена
- Область: A | Серьёзность: Medium | Уверенность: Confirmed
- Место: `apps/desktop/package.json:42–109` (секция `build`, ключ `electronFuses` отсутствует); `apps/desktop/package.json:66–71` (`perMachine: false`, `allowToChangeInstallationDirectory: true`); `apps/desktop/package.json:97–101` (`extraResources` → `runtime-config.json` вне ASAR).
- Проблема и сценарий: electron-builder 26 умеет прошивать fuses, но конфигурации нет, поэтому у собранного бинаря остаются значения по умолчанию: `RunAsNode=on`, `EnableNodeOptionsEnvironmentVariable=on`, `EnableNodeCliInspectArguments=on`, `OnlyLoadAppFromAsar=off`, `EnableEmbeddedAsarIntegrityValidation=off`. Следствия: (1) `ELECTRON_RUN_AS_NODE=1 "IZDAR Industrial.exe" -e "<js>"` — подписанный бинарь IZDAR исполняет произвольный Node-код (обход allow-list/AV по подписи издателя; классический LOLBin-вектор для Electron-приложений); (2) `--inspect`/`NODE_OPTIONS=--require` позволяют подключиться к main-процессу, который имеет полный доступ к `izdar-data.sqlite` и к `atomicWrite`; (3) при per-user установке каталог `resources/` доступен на запись пользователю, и `app.asar` (весь код main/preload/UI) или `runtime-config.json` (флаг `updatesEnabled`) можно заменить без нарушения Authenticode-подписи `.exe`. Для продукта, чья ценность — tamper-evidence, это разрыв между «подписанный релиз» и «подписанный код».
- Доказательство:
```
$ grep -c "Fuses\|fuses" apps/desktop/package.json
0
$ ls apps/desktop/node_modules/@electron   # @electron/fuses уже есть как зависимость app-builder-lib
asar  fuses  get  notarize  osx-sign  rebuild  universal  windows-sign
```
- Рекомендация: добавить в `build`: `"electronFuses": { "runAsNode": false, "enableCookieEncryption": true, "enableNodeOptionsEnvironmentVariable": false, "enableNodeCliInspectArguments": false, "enableEmbeddedAsarIntegrityValidation": true, "onlyLoadAppFromAsar": true, "grantFileProtocolExtraPrivileges": false }` и проверять их в `release-preflight.cjs`/smoke-packaged (через `@electron/fuses` `getCurrentFuseWire`). Electron Security Tutorial «Electron Fuses»; CWE-353 (Missing Support for Integrity Check), CWE-494.

### A-02 — DevTools и стандартное меню Electron доступны в packaged-сборке
- Область: A | Серьёзность: Low | Уверенность: Confirmed
- Место: `apps/desktop/src/main.cjs:261–266` (`createWindow`, `webPreferences: rendererWebPreferences(...)`), `apps/desktop/src/security.cjs:51–61` (`rendererWebPreferences` — нет `devTools`), весь `src/` — нет `Menu.setApplicationMenu`.
- Проблема и сценарий: `autoHideMenuBar: true` только прячет меню; стандартное меню Electron (View → Toggle Developer Tools, Reload) остаётся, Ctrl+Shift+I / F12 открывают DevTools в упакованной сборке. Из консоли пользователь вызывает `window.izdar.*` напрямую, минуя UI-проверки (например, `review.blockers.length` перед `commitGateway` в `app.js:49`, выбор формата, `allowSynthetic`). Валидация в main держится (см. таблицу), поэтому это не эскалация, а снятие единственной «мягкой» преграды и каналов для социнженерии («вставьте это в консоль»). Также противоречит духу `docs/SECURITY.md` («Sandboxed Electron renderer … bounded operations»).
- Доказательство:
```
$ grep -rn "devTools\|openDevTools\|Menu\.\|setApplicationMenu" apps/desktop/src
(пусто)
```
- Рекомендация: `devTools: !app.isPackaged` в `rendererWebPreferences`, `Menu.setApplicationMenu(null)` (или минимальное меню без View/Reload), добавить assert в `security.test.cjs`. Electron Security Checklist п.«Do not expose Electron APIs/DevTools in production».

### A-03 — Апдейтер: автозагрузка без запроса и установка при выходе после ответа «Позже»
- Область: A | Серьёзность: Low | Уверенность: Confirmed
- Место: `apps/desktop/src/updater.cjs:184` (`autoUpdater.autoDownload = true`), `:197` (`autoInstallOnAppQuit = true` до показа диалога), `:208–217` (кнопка «Позже» = `response 1`, ничего не сбрасывает).
- Проблема и сценарий: в подписанной сборке (`updatesEnabled: true`) каждые 6 ч выполняется проверка; найденный релиз скачивается (NSIS ~100 МБ) без ведома оператора; после резервной копии флаг установки при выходе выставляется **до** вопроса пользователю, и ответ «Позже» всё равно приводит к установке при следующем закрытии приложения. Текст диалога («Можно перезапустить сейчас или позже») подразумевает выбор, которого нет. Для оборудования на производственной сети фоновое скачивание и «тихая» смена версии при выходе — нежелательное поведение; данные при этом защищены (бэкап до установки проверен в `updater.test.cjs:203–210`).
- Доказательство:
```js
// updater.cjs:195-197
      await beforeInstall(info.version);
      autoUpdater.autoInstallOnAppQuit = true;
// updater.cjs:216-217
      if (response.response === 0) autoUpdater.quitAndInstall(false, true);
    } catch { /* The updater remains staged for application exit. */ }
```
- Рекомендация: выставлять `autoInstallOnAppQuit = true` только при явном согласии (или переформулировать кнопку «Установить при выходе»); рассмотреть `autoDownload = false` с подтверждением перед загрузкой (`update-available` → диалог). Задокументировать в `DESKTOP_RELEASES.md`.

### A-04 — Цепочка доверия обновлений: один личный GitHub-аккаунт + неподписанный `latest.yml`
- Область: A | Серьёзность: Low | Уверенность: Confirmed (риск признан в документации)
- Место: `apps/desktop/package.json:52–59` (`publish.provider: github`, `owner: kandykbayevtagir-wq`), `docs/DESKTOP_RELEASES.md:30`.
- Проблема и сценарий: electron-updater доверяет `latest.yml` (sha512) с GitHub Releases по HTTPS. Windows-подпись установщика проверяется только если в `app-update.yml` есть `publisherName` (`node_modules/electron-updater/out/NsisUpdater.js:84–99`), который electron-builder выводит из сертификата при подписании (`PublishManager.js:202–206`) — т.е. для подписанных сборок проверка есть, для неподписанных её нет, но у них `updatesEnabled=false` (fail-closed). Остаточный риск: компрометация личного аккаунта владельца репозитория или ключа подписи = RCE на всех установках. Это стандартный риск electron-updater, он честно описан («Updater metadata is not separately signed; protect the GitHub account»), фиксирую для полноты due diligence.
- Доказательство: `release-manifest.cjs:75` — «SHA-256 is not a separate manifest signature»; `desktop-release.yml:28` — `GH_TOKEN: ${{ github.token }}`.
- Рекомендация: до пилота — организационный аккаунт с обязательным 2FA/защитой веток и environment-approvals для `desktop-release`; явно задать `win.publisherName` в `build`, чтобы проверка не зависела от CN сертификата, обнаруженного при сборке; рассмотреть подпись `release-manifest.json` (minisign/Sigstore). CWE-494.

### A-05 — Мелочи (Nit, сгруппировано)
- Область: A | Серьёзность: Nit | Уверенность: Confirmed
- `apps/desktop/src/storage.cjs:524` (`previewMapping`): `catch (error) { return { …, error: error.message } }` возвращает в renderer текст любой ошибки, включая внутренние `TypeError`, минуя фильтр `userFacing` из `main.cjs:51`. Утечка — только текст исключения, в UI экранируется (`app.js:496`). Лучше пропускать через тот же `userFacing`.
- `apps/desktop/ui/app.js:102` (`rowInput`: `value="' + first + '"`), `:688,693` (`data-fix="' + rec.row + '"`), `:1215,1351,1675,1685` (`v' + …version`): значения из БД вставляются в атрибуты без `html()`. Это целые числа, сформированные в main (`intake.sourceRows`, `records.row`, `version`), эксплуатации не найдено; для единообразия — оборачивать в `html()`.
- `apps/desktop/src/storage.cjs:735–740` (`backupTo`) не запрещает сохранить ручной бэкап в собственный `backups/` под именем `backup-YYYY-MM-DD.sqlite` — такой файл подпадёт под ротацию 7 дней (`_dailyBackup`, `storage.cjs:317–318`). Требует намеренного выбора пути пользователем; стоит отклонять каталог `this.backups` в `assertNotProtected`.
- `apps/desktop/src/main.cjs:58`: `console.error("IZDAR internal error:", error)` печатает полный объект ошибки (стек, сообщения node:sqlite). В Windows без `--enable-logging` вывода нет; на macOS/Linux при запуске из терминала — stderr. Не содержит содержимого файлов по найденным путям.

## Проверка заявленных инвариантов

| Инвариант (docs/SECURITY.md, README, hypotheses) | Статус | Доказательство |
|---|---|---|
| `contextIsolation=true, nodeIntegration=false, sandbox=true, webSecurity=true`, webviewTag off | держится | `security.cjs:51–61`, тест `security.test.cjs:50–63` |
| CSP строгая, без `unsafe-inline/unsafe-eval`, есть `default-src 'none'` | держится | `index.html:6`: `default-src 'none'; script-src 'self'; style-src 'self'; … connect-src 'none'; object-src 'none'; base-uri 'none'`; тест `security.test.cjs:81–89`. Инлайн-стили заменены CSSOM (`app.js:356–357`) |
| Навигация/окна/webview заблокированы | держится | `main.cjs:283–289`: `setWindowOpenHandler deny`, `will-attach-webview`, `will-frame-navigate`, `will-navigate`, `will-redirect` → `preventDefault` |
| Renderer не делает сетевых запросов | держится | непостоянный partition `izdar-offline-ui` + `onBeforeRequest` allow-list из 4 файлов UI + preload (`main.cjs:272–282`, `security.cjs:35–45`); WebRTC `disable_non_proxied_udp`; permission handlers → false |
| `shell.openExternal` / custom protocols / remote module | держится (отсутствуют) | `grep -rn "shell\.\|openExternal\|protocol\.\|@electron/remote" src` → нет; `@electron/remote` в node_modules отсутствует |
| DevTools выключены в packaged | **нарушен** (не заявлен явно в docs, но ожидается чек-листом) | A-02 |
| Preload — минимальная фиксированная поверхность | держится | 68 методов ↔ 68 обработчиков, нет `ipcRenderer.send`, нет сырого `invoke` (`preload.cjs:91–163`; тест `security.test.cjs:96–115`) |
| Все обработчики — sender/frame/URL guard | держится | таблица выше; `security.cjs:64–75`; тесты `*-security.test.cjs` прогоняют каждый метод с чужим окном/фреймом/URL |
| Нет пути/URL/SQL/actor из renderer | держится | таблица выше; тесты accounting-security.test.cjs:28–35 (`filename`, `sql`, `url`, `actor` → invalidRequest; preload не содержит `readFile|writeFile|shell|exec|sql|fetch|https?:`) |
| Экспорт/бэкап только в путь из системного диалога, рабочая БД и WAL/SHM защищены | держится | `main.cjs:64–68, 92, 108, 119, 133, 228, 239, 252`; `storage.cjs:731–741`; тест `final-hardening.test.cjs:150–155` |
| XSS в `ui/app.js` | не найдено | единственные синки — `innerHTML` в `app.js:285, 291, 346, 811`; все строки из CSV/XLSX/имён файлов/листов/заметок/gateway JSON/i18n проходят `html()` (`app.js:69–71`, экранирует `& < > " '`; все атрибуты в двойных кавычках). Мысленный тест `<img src=x onerror=…>` в ячейке → `&lt;img …&gt;`; даже при инъекции CSP `script-src 'self'` блокирует inline-обработчики. `i18n.applyStatic` пишет через `textContent/setAttribute` (`i18n.js:571–575`). При гипотетической XSS с sandbox+contextIsolation доступны только методы `window.izdar` — т.е. то же, что и пользователю (A-02) |
| Апдейтер: только GitHub Releases, prerelease запрещён, downgrade запрещён, превью без обновлений | держится | `updater.cjs:187` `allowPrerelease=false`; `allowDowngrade` по умолчанию false; `runtimeConfig()` читает `resources/runtime-config.json`, `validateConfig` допускает только `updatesEnabled/storageMode` (`security.cjs:77–86`); preview-workflow запускает `configure.cjs` без `IZDAR_DESKTOP_RELEASE` → `updatesEnabled:false` (`desktop-preview-release.yml:78`), release-workflow — с `=1` (`desktop-release.yml:87–88`); отсутствие файла → `showErrorBox` + `app.quit()` (fail-closed, `main.cjs:311–322`); `scheduleUpdates` только `app.isPackaged && config.updatesEnabled` (`main.cjs:294`) |
| Апдейтер: autoDownload/autoInstall выключены | **частично** | `autoDownload=true`; `autoInstallOnAppQuit` включается после бэкапа без согласия — A-03 |
| Подпись обновления проверяется | держится для подписанных сборок | `NsisUpdater.verifySignature` при наличии `publisherName`; выводится из сертификата (`PublishManager.js:202–206`); для неподписанных — обновления выключены |
| NCALayer: только read-only probe, TLS с проверкой, bounded reads | держится | `ncalayer-probe.cjs:7–13` фиксированный `wss://127.0.0.1:13579/`, единственный метод `getActiveTokens`; `rejectUnauthorized:true, minVersion TLSv1.2, ca = bundled+system` (`:119–135`); лимит 64 КиБ, ≤128 фреймов, без opcode 127, ping-only ответ (`:30–85`); 5 с таймаут; `responseObject` валидируется regex; никаких sign/sign*-методов нет в файле; тесты `ncalayer.test.cjs` |
| Секреты/токены в коде/конфиге | держится | grep по `token|secret|password|api[_-]key|bearer` в `src/`, `ui/` — только непринципиальные совпадения; `release-preflight.cjs:14` печатает только имена переменных; `configure.cjs:11` пишет конфиг с mode 0600 |
| Worker threads: фиксированный путь, лимиты | держится | `new Worker(__filename, …)` (`accounting-worker.cjs:315`, `core-worker.cjs:362`), `resourceLimits 128/16 МБ`, таймаут 15 с + `terminate()`, ≤2 одновременно, БД открывается `readOnly:true` + `PRAGMA query_only`; `workerData.input` — уже валидированный DTO (`accounting-store.cjs:166`, `core-store.cjs:230`) |
| Демо-режим не пишет OS-логин презентатора | держится | `main.cjs:19–22` подменяет `os.userInfo` в main; `attribution` вычисляется в main и передаётся в worker (`approval-store.cjs:230`, `finance-store.cjs:256`, `forecast-store.cjs:90–97`, `report-store.cjs:305`) |

## Что сделано хорошо

- Единый `guardIpc` проверяет одновременно объект `sender`, `senderFrame === mainFrame` и точное совпадение URL с физическим путём entrypoint (с `realpathSync.native`, `security.cjs:17`), а не суффикс — закрывает junction/8.3-алиасы (есть тест `security.test.cjs:8–26`).
- Файлы для импорта никогда не покидают main: renderer получает только token (UUID, TTL 5 мин) и 5 строк превью; импорт — отдельный явный вызов; одновременно активен один диалог (`picking`).
- Строгие DTO во всех доменах (`accounting.cjs:10–16`: plain-prototype, allow-list ключей, обязательные ключи; `intake-v3.cjs:512–548` для mapping) и проверка арности в каждом `*-ipc.cjs`.
- Внутренние ошибки маскируются (`main.cjs:49–62`): SQLite/TypeError не достигают UI.
- `atomicWrite` — `wx` + fsync + rename + 0600; `assertNotProtected` для всех сохранений; `backupTo` проверяет WAL/SHM/journal с учётом регистра Windows.
- Строгий CSP без `unsafe-inline`; UI не использует inline-стили и события, все шаблоны экранируются одним `html()`.
- NCALayer-probe — собственный минимальный WebSocket-клиент с жёсткими границами протокола и явным fail-closed статусом `signing_available: false`.
- Workers: read-only соединение + `query_only`, лимиты памяти/времени/параллелизма; ответ worker-а фильтруется regex кодов ошибок.
- Preview-релизы фактически не могут обновляться: `updatesEnabled` в `runtime-config.json`, отсутствие файла — остановка приложения.
- `npm audit` (prod и full): 0 уязвимостей на зафиксированном lockfile.

## Не проверено и почему

- Поведение в реальном Electron (DevTools, меню, работа worker_threads из ASAR, `tls.getCACertificates("system")` на Windows, отображение диалогов) — бинарь Electron в среде не скачан, `electron .` и `scripts/smoke-*.cjs` не запускались.
- Фактическое содержимое `app-update.yml`/`publisherName` в подписанной сборке — артефакт не собирался; вывод о проверке подписи сделан по исходникам electron-updater/app-builder-lib.
- Живой NCALayer (сертификат 127.0.0.1, корень НУЦ в системном хранилище) — недоступен.
- Доменные инварианты stores (ledger, replay, approvals) — вне области A, проверены только в части источника `actor` и строгости DTO.
- macOS-нотаризация/entitlements на реальном устройстве.

## Журнал команд

| Команда | Результат |
|---|---|
| `cd apps/desktop && node --test test/security.test.cjs test/hardening.test.cjs test/final-hardening.test.cjs` | 21 tests, 21 pass, 0 fail |
| `cd apps/desktop && npm audit --omit=dev` | found 0 vulnerabilities |
| `cd apps/desktop && npm audit` | found 0 vulnerabilities |
| `git log --oneline -- apps/desktop/src/security.cjs apps/desktop/src/preload.cjs \| head` | dc48925 expand native Windows paths outside ASAR; 4e3976c canonicalize installed UI paths; fc1ece0 gateway evidence; … 8605e32 |
| `git log --oneline -3 -- apps/desktop/src/updater.cjs apps/desktop/src/main.cjs` | 8de956d keep malformed diagnostic URLs fail closed; dc48925; 4e3976c |
| `grep -n "ipcMain.handle(" src/*.cjs \| grep -v "guarded(\|one("` | только многострочные регистрации; у каждой `guarded(` на следующей строке |
| `grep -rn "ipcMain.on\|shell\.\|openExternal\|protocol\.\|devTools\|Menu\.\|@electron/remote\|fuses" src package.json` | совпадений по security-релевантным API нет (`protocol.` — только локальная переменная approvals/forecast) |
| `grep -c "Fuses\|fuses" apps/desktop/package.json` | 0 |
| `grep -n "innerHTML\|insertAdjacentHTML\|outerHTML\|document.write\|\.href\|\.src\s*=\|javascript:" ui/i18n.js ui/app.js` | app.js:285, 291, 346, 811 (innerHTML); в i18n.js — нет |
| `grep '"version"' node_modules/electron/package.json node_modules/electron-updater/package.json` | electron 44.7.1; electron-updater 6.8.10 |
| `cat build/runtime-config.json` | No such file (генерируется configure.cjs в CI) |
| `ls node_modules/@electron` | asar fuses get notarize osx-sign rebuild universal windows-sign (нет `remote`) |
