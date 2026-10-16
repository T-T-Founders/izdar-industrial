# Область D — целостность данных и аудиторский след

## Что проверено

Прочитано полностью:
- API: `services/api/app/integrity.py`, `history.py`, `remediation.py`, `models.py`, `database.py`; `alembic.ini`, `alembic/env.py`; все `alembic/versions/*.py` (0001–0007); фрагменты `app/main.py` (store_audit, batch_detail, `POST /imports/{id}/remediations`, `GET /audit`); `tests/conftest.py`, `tests/test_audit_migration.py`, `tests/test_persistence.py`, `tests/test_ingestion_migration.py`.
- Desktop: `src/storage.cjs` (743 строки), `sqlite.cjs`, `remediation.cjs`, `approval.cjs`, `approval-v1.cjs`, `approval-store.cjs`, `approval-schema-v12.cjs`, `accounting-store.cjs`, `accounting-schema.cjs`, `core-store.cjs`, `core-schema.cjs`, `report-store.cjs`, `report-schema.cjs`, `finance-schema.cjs`, `finance-store.cjs` (разделы записи/чтения), `forecast-store.cjs`, `forecast-schema-v13.cjs`, `preferences.cjs`, `core-worker.cjs`, `accounting-worker.cjs`, `approval-ipc.cjs`, `report-ipc.cjs`, `ncalayer-probe.cjs`; фрагменты `main.cjs` (demo-актор, IPC remediate/backup/export, assertNotProtected, завершение приложения), `core-domain.cjs` (object/text), `accounting.cjs` (входы).
- Тесты desktop (частично, по релевантным проверкам): `test/storage.test.cjs` (тампер-тесты, строки 158–240), `storage-hardening.test.cjs`, `approvals-security.test.cjs`, `*-migration.test.cjs` (grep по UPDATE/DELETE/DROP TRIGGER), `schema15-integration.test.cjs`.
- Документация: `docs/INTERNAL_APPROVALS.md` полностью; `docs/ENVIRONMENTAL_ACCOUNTING.md`, `docs/DESKTOP_RELEASES.md`, `docs/SECURITY.md`, `docs/ARCHITECTURE.md`, `docs/AUDIT_HARDENING.md` — разделы миграций/бэкапа/append-only; `ui/i18n.js` и `ui/app.js` — только формулировки про подпись/согласование.

Запущено (детали в «Журнале команд»): desktop-подмножество тестов (55 pass), API-подмножество (22 passed, 2 skipped — PostgreSQL-only), `alembic history` (линейная, 7 ревизий, один head), `git log --follow` по всем файлам миграций, эксперимент дрейфа моделей/миграций (alembic check на SQLite с пропуском PL/pgSQL), два практических эксперимента тампера локальной SQLite-базы через `LocalStore` + прямой `node:sqlite`.

## Находки

### D-01 — Миграции Alembic 0003 и 0004 правились после создания вместо новой ревизии
- Область: D | Серьёзность: Medium | Уверенность: Confirmed
- Место: `services/api/alembic/versions/20261014_0003_facility_limits.py:17` (upgrade), `services/api/alembic/versions/20261014_0004_row_remediations.py:33` (upgrade)
- Проблема и сценарий: ревизия `20261014_0003` после первого коммита (31ada64) получила новую колонку `import_batches.validation_ruleset` (коммит 414671d); ревизия `20261014_0004` после коммита 07a3698 получила триггер `izdar_audit_events_immutable` (548a732) и переписанное тело функции (4f693a8, faa212a). База, к которой применили раннюю версию 0003/0004, хранит в `alembic_version` тот же идентификатор → `alembic upgrade head` ничего не добавит: колонка `validation_ruleset` будет отсутствовать (SQLAlchemy-запросы к `ImportBatch` упадут), а `audit_events` останется без append-only-триггера, хотя `docs/SECURITY.md:106` заявляет его наличие. Это прямое нарушение правила AGENTS.md «never edit … migration files». Production-БД на сегодня нет, поэтому не Blocker, но при первом пилоте невозможно доказать по `alembic_version`, какая именно схема применена.
- Доказательство:
```
$ git log --oneline --follow -- services/api/alembic/versions/20261014_0003_facility_limits.py
07a3698 fix(stacked)… / 414671d compat(api): mark new validation ruleset… / 31ada64 fix(web)…
$ git diff 31ada64 HEAD -- …0003_facility_limits.py
+    op.add_column("import_batches", sa.Column("validation_ruleset", sa.String(length=32), nullable=True))
$ git diff 07a3698 HEAD -- …0004_row_remediations.py
+    CREATE TRIGGER izdar_audit_events_immutable BEFORE UPDATE OR DELETE ON audit_events …
```
- Рекомендация: заморозить 0001–0007 (добавить их в archive-sha256-манифест/CI-проверку по аналогии с контрактами) и впредь любые изменения схемы оформлять новой ревизией; для существующих пилотных БД — одноразовая проверка `information_schema.columns`/`pg_trigger` (тест `test_ingestion_migration.py` уже это умеет, но он выполняется только в CI на свежей БД).

### D-02 — Хеш-цепочка исправлений не привязана к идентификатору импорта
- Область: D | Серьёзность: Low | Уверенность: Confirmed
- Место: `apps/desktop/src/remediation.cjs:26` (verifyChain), `services/api/app/remediation.py:76` (verify_chain)
- Проблема и сценарий: событие содержит `import_id`, но проверка цепочки сравнивает только `sequence`, `previous_hash`, `source_sha256` и `hash`. Один и тот же файл (одинаковый `sha256`) может быть импортирован для другой площадки/организации (desktop) или другой площадки/тенанта (API, UNIQUE на `tenant_id, facility_id, sha256`). Субъект с правом INSERT в `row_remediations` + UPDATE `imports.remediation_head` копирует журнал импорта A в импорт B — `remediation_chain` остаётся `true`, а `auditTrail()` показывает под файлом B события с `import_id` = A. Несоответствие производных таблиц ещё фиксируется (`records:false`), но они тоже изменяемы, то есть единственная «привязка к импорту» — не проверяемое поле.
- Доказательство (эксперимент `scratchpad/D/tamper2.cjs`, две организации с кодом площадки PLANT_A, один файл):
```
B after copying A's event (payload.import_id=A): mismatch {"inputs":true,"file_sha256":true,"canonical_source":true,"remediation_chain":true,"summary":false,"records":false,...}
B remediations import_id: [ 'A' ]
```
```js
if (e.sequence!==i+1 || e.previous_hash!==previous || e.source_sha256!==source || e.hash!==digest) return false;
```
- Рекомендация: в обеих реализациях `verifyChain(events, head, source, importId)` дополнительно требовать `e.import_id === importId` (в API также `tenant_id` в payload); это бесплатная проверка, уже покрытая существующими полями. CWE-345 (Insufficient Verification of Data Authenticity).

### D-03 — Desktop не журналирует изменения настроек площадки
- Область: D | Серьёзность: Low | Уверенность: Confirmed
- Место: `apps/desktop/src/storage.cjs:385` (setFacilityLimits), `:393` (setReportingOffset), `:556` (UPDATE facilities.intake_mapping_json)
- Проблема и сценарий: пороги QC, смещение отчётных суток и запомненные раскладки меняются `UPDATE facilities …` без какой-либо записи «кто/когда/что». API для той же операции пишет `facility.limits_updated` в `audit_events` (`main.py`, тест `test_facility_limit_profile_acl_and_historical_snapshot`). Исторические импорты не страдают (профиль снимается в `limit_profile_json`/`screening_options_json`), но при споре «почему у файла X сработал лимит 10, а у файла Y — 100» desktop не может показать, когда и кем профиль менялся.
- Доказательство:
```js
return this._mutate(() => {
  this.db.run("UPDATE facilities SET limit_profile_json=? WHERE id=?", [JSON.stringify(profile), facilityId]);
  return this.facilityLimits(facilityId);
});
```
- Рекомендация: писать append-only запись (актор из `os.userInfo()`, время, старое/новое значение) — например, как `core_revisions kind='limit'` уже делает для Core — либо явно задокументировать, что QC-профиль не является доказательной записью.

### D-04 — Приложение не закрывает/не сбрасывает хранилище при завершении
- Область: D | Серьёзность: Low | Уверенность: Confirmed
- Место: `apps/desktop/src/main.cjs:333` (window-all-closed), `apps/desktop/src/storage.cjs:334` (close)
- Проблема и сценарий: `LocalStore.close()` (ждёт `tail`, закрывает соединение) нигде не вызывается на `before-quit`/`will-quit`; при закрытии окна процесс завершается немедленно. Ожидающая в очереди `_mutate`/`write` операция (например, `remediateRow`, ждущий `_dailyBackup` = VACUUM INTO на большой базе) обрывается — SQLite откатит её атомарно (журнал/WAL, synchronous=FULL), потери консистентности нет, но действие пользователя тихо не сохраняется, а WAL не чекпоинтится и `izdar-data.sqlite-wal` остаётся на диске (на этом построено предупреждение в `docs/DESKTOP_RELEASES.md:35` «не копируйте только main-файл»).
- Доказательство: `grep -n "localStore.close\|before-quit\|will-quit" src/main.cjs` → только `333: app.on("window-all-closed", () => { … app.quit(); })`.
- Рекомендация: в `before-quit` вызывать `event.preventDefault()` → `await localStore.close()` → `app.exit()`; это также выполнит checkpoint WAL при закрытии последнего соединения.

### D-05 — Защита «не перезаписать рабочую базу» сравнивает только строки путей
- Область: D | Серьёзность: Low | Уверенность: Confirmed
- Место: `apps/desktop/src/storage.cjs:731` (isDatabasePath), `:306` (`fsp.rename(temp, destination)` в `_snapshot`)
- Проблема и сценарий: `isDatabasePath` сравнивает `path.resolve(destination)` с путём базы без `realpath`. Симлинк/junction на `izdar-data.sqlite` или Windows-короткое имя (8.3) проходят проверку, после чего `_snapshot` переименовывает временный файл поверх назначения, т.е. поверх открытой рабочей базы (с сохранившимся старым `-wal`/`-shm`) — документированный сценарий повреждения. Требует, чтобы пользователь сам выбрал такой путь в диалоге сохранения, поэтому Low.
- Доказательство:
```js
isDatabasePath(destination) {
  const normalized = value => process.platform === "win32" ? value.toLowerCase() : value, target = normalized(path.resolve(destination));
  return [this.path, this.path + "-wal", this.path + "-shm", this.path + "-journal"].some(file => normalized(file) === target);
```
- Рекомендация: сравнивать через `fs.realpathSync.native` обеих сторон (для несуществующего назначения — его родительский каталог), а также отказываться сохранять что-либо внутрь каталога `userData`.

### D-06 — Группа мелочей (Nit)
- Область: D | Серьёзность: Nit | Уверенность: Confirmed
- Место и суть:
  - `services/api/alembic/versions/20261014_0004_row_remediations.py:33-37` — триггер на `audit_events` использует функцию с сообщением `'row_remediations is append-only'`; в логах БД ошибка на `audit_events` выглядит как ошибка другой таблицы.
  - `docs/SECURITY.md:89` («SQLite applies checks at the application layer») противоречит `docs/SECURITY.md:106` и коду (`storage.cjs:199-200` — триггеры есть).
  - `apps/desktop/src/storage.cjs:306` — `_snapshot` использует `fsp.rename` без Windows-повторов, тогда как `atomicWrite` (строка 99) применяет `replaceFile` с ретраями EPERM/EBUSY; бэкап при антивирусной блокировке упадёт, а не повторится.
  - `apps/desktop/src/storage.cjs:312-318` — имя ежедневного бэкапа берётся по UTC-дате; пользовательский `backupTo` в каталог `backups` с именем `backup-YYYY-MM-DD.sqlite` попадёт под ротацию «7 последних».
  - `apps/desktop/src/remediation.cjs:16` принимает только `hash_version === undefined` как legacy, API (`remediation.py:58`) — `None`; событие с `"hash_version": null` desktop отвергнет, API примет. Кросс-продуктовая несовместимость legacy-хешей: desktop-legacy = JSON в порядке вставки, API-legacy = сортированный JSON (у каждого продукта согласовано со своей git-историей, см. журнал).

## Проверка заявленных инвариантов

| Инвариант | Статус | Доказательство |
|---|---|---|
| Исходные байты неизменны; проверка пересчитывает SHA-256 из байтов, а не сравнивает «stored vs stored» | держится | `integrity.py:21` `hashlib.sha256(batch.original_bytes)`; `storage.cjs:624-625` `createHash("sha256").update(bytes)`; тесты `test_modified_raw_csv_blocks_evidence_export`, эксперимент (c)/(d). |
| Хеш-цепочка: поля, кодировка, previous_hash, голова | держится (как заявлено — application-level) | Хешируются все поля события кроме `hash`: sequence, import_id, row_number, field, old_value, new_value, reason, actor, timestamp, kind, source_sha256, previous_hash, hash_version; API — `json.dumps(sort_keys=True, separators=(",",":"), ensure_ascii=False)`, desktop — `JSON.stringify` по отсортированным ключам (`sorted-json-v1`), числа только целые → канонизации совпадают. GENESIS = 64 нулей. Голова хранится в изменяемой строке импорта (`import_batches.remediation_head` / `imports.remediation_head`) и записывается в той же транзакции, что и событие (`main.py:1177-1184`, `storage.cjs:703-707`). Ключа нет — хеш пересчитываем любым писателем в БД; это честно задокументировано (`SECURITY.md:100`). |
| (a) «Удалить последнее событие и обновить голову» | держится на уровне DML | desktop: `DELETE FROM row_remediations WHERE sequence=2` → `BLOCKED: remediation ledger is append-only`; PG — триггер (`test_ingestion_migration.py:74-81`, выполняется только с PostgreSQL в CI). После `DROP TRIGGER` (DDL) удаление + перезапись головы проходят, `remediation_chain:true`, но `records/totals/timeline:false` — ловится replay (эксперимент d). |
| (b) триггеры UPDATE+DELETE на всех заявленных append-only таблицах | держится | Desktop (из `sqlite_master` созданной базы v15): row_remediations, emission_sources, reporting_periods, period_measurements, coverage_runs, core_revisions, core_facts, core_runs, period_closures, report_revisions, report_review_decisions, finance_rule_revisions, finance_scenarios, approval_packets, approval_decisions, forecast_runs — у всех есть `*_no_update` и `*_no_delete`; `verify*` при каждом открытии требует их наличие (fail-closed). Без триггеров: `organizations`, `facilities`, `imports` (изменяемы по дизайну). PG: только `row_remediations`, `audit_events` (`0004`), что соответствует `SECURITY.md:106`. Примечание: в эксперименте (a) UPDATE/DELETE по пустым таблицам показали «ALLOWED» — это семантика FOR EACH ROW при 0 строк, не дефект; с данными (`emission_sources`) → BLOCKED. |
| (c) производные представления можно править без события | частично (по дизайну) | `imports.records_json` правится напрямую, но `verifyImport` → `records:false` (эксперимент c); `exportPek`, `remediateRow`, Core/Accounting требуют `verified`. На API аналогично (`test_modified_measurement_blocks_evidence_export`). |
| (d) hash_version legacy | держится в рамках продукта | API всегда сортировал ключи (git: `payload_hash` с `sort_keys=True` с первого коммита), desktop legacy — порядок вставки с первого коммита; оба верификатора воспроизводят свою историю. См. D-06 о кросс-совместимости. |
| (f) изоляция цепочки по импорту/тенанту | частично | Событие читается только по `import_id` (+`tenant_id` в API), но сама цепочка к `import_id` не привязана — D-02. |
| SQLite: журнал/синхронизация/FK/busy_timeout/транзакции | держится | `PRAGMA journal_mode` → `wal`, `synchronous` → `2 (FULL)`, `foreign_keys` → `1`, `busy_timeout` → `10000` (вывод эксперимента). Каждый шаг миграции — `BEGIN … PRAGMA user_version=N; COMMIT` с `ROLLBACK` при ошибке (`storage.cjs:170-292`, `*-schema*.cjs`); user_version транзакционен. Все записи сериализованы через `this.tail` и выполняются в одной транзакции (вставка события + голова + производные). Долгие операции с воркером — `BEGIN IMMEDIATE` на главном соединении. |
| Воркеры только читают | держится | `new DiskDatabase(file, { readOnly: true })` (SQLITE_OPEN_READONLY) + `PRAGMA query_only=ON; BEGIN` (`core-worker.cjs:37-38`, `accounting-worker.cjs:37-38`). |
| Бэкап: snapshot + fsync + атомарное переименование; нельзя перезаписать рабочую БД; pre-upgrade бэкап; ротация 7 дней | держится (с оговорками D-05/D-06) | `sqlite.cjs:35` `VACUUM INTO ?` во временный файл → `handle.sync()` → `rename` (`storage.cjs:299-308`); `backupTo` → `isDatabasePath` (`:735-741`); pre-upgrade `before-upgrade-v<N>-<uuid>.sqlite` до любого DDL (`:163-168`), отказ от апгрейда при сбое снапшота (тест `schema15 refuses migration before DDL when its WAL snapshot fails`); ротация `names.slice(0,-7)` удаляет только `backup-*.sqlite` и всегда оставляет 7 последних — «единственный бэкап» удалён быть не может. In-app restore отсутствует; восстановление — ручная процедура из `DESKTOP_RELEASES.md:37`; при открытии — `PRAGMA integrity_check` и отказ при `user_version > 15`. |
| Миграции desktop 1→15 | держится | Шаги 1, 6, 8, 14, 15 идемпотентны (`IF NOT EXISTS` / `PRAGMA table_info`); 2–5, 7, 9–13 — нет, но защищены версией и транзакцией. Ни один шаг не пересоздаёт таблицы (только `ALTER TABLE ADD COLUMN`/`CREATE TABLE`), триггеры и rowid сохраняются; архивные данные не трогаются. Downgrade (user_version > 15) → отказ до записи. |
| Alembic: линейная история, downgrade, дрейф моделей | держится, кроме D-01 | `alembic history` — 7 ревизий, один head; `downgrade base → upgrade head` проходит (с пропуском PL/pgSQL и уникального ограничения, не поддерживаемых SQLite); `alembic check` → единственное «расхождение» — именно пропущенное мною `uq_telemetry_external_batch`, т.е. модели и миграции совпадают. 0004 не идемпотентна (`CREATE FUNCTION`/`CREATE TRIGGER` без OR REPLACE/IF NOT EXISTS), но Alembic в PG выполняет апгрейд в одной транзакции. |
| «Внутреннее согласование» ≠ ЭЦП | держится | Корень пакета обязан содержать `signed:false`, `submitted:false`, `internal_only:true`, `actor_kind:"OS_ACCOUNT"` (`approval-v1.cjs:97-104`), экспорт содержит disclaimer (`:189-199`); тексты RU/KK/EN: «Согласован внутри организации (без ЭЦП)», «Подписать ЭЦП — недоступно», «Reviewed — not signed or submitted»; XLSX ПЭК: «Не государственный бланк, без ЭЦП» (`pek-export.cjs:4`); `signingStatus()` — константа `available:false, signed:false`. Поля `signature/signed_by/signed_at` в экспортах отсутствуют. NCALayer-проба (`ncalayer-probe.cjs`) только `getActiveTokens`, результат не сохраняется в БД и всегда `signing_available:false`. |
| Актор аудита не подделывается из renderer | держится | Desktop: актор = `os.userInfo().username` в main-процессе (`storage.cjs:695`, `approval-store.cjs:239-243`, `report-store.cjs:305`, `finance-store.cjs:26-30`, `forecast-store.cjs:90-94`); все входы — белые списки ключей `core.object()` (`core-domain.cjs:7-9`), лишние поля отвергаются; `--demo` подменяет имя на «Демо-оператор» только для отдельной демо-базы. API: `store_audit` берёт `user.id` из сессии. В аудите нет паролей/токенов/байтов файла: `metadata_json` содержит старое/новое значение, причину, хеш; `login_attempts` — только HMAC-псевдонимы. |

## Что сделано хорошо
- Проверка целостности действительно пересчитывает SHA-256 исходных байт и повторно прогоняет валидацию (замороженные версии правил/конвертеров по снимку контракта), сравнивая каждый производный артефакт — подмена `records_json`/`measurements` обнаружена экспериментально и тестами.
- Вставка события, обновление головы и производных таблиц — одна транзакция; SQLite в WAL + `synchronous=FULL`; `input_seal` ловит правки входов импорта, не меняющих результат (`storage-hardening.test.cjs:47`).
- Воркеры открывают базу `readOnly` + `query_only`; тяжёлые операции не держат UI, а запись сериализована `BEGIN IMMEDIATE`.
- `verify*`-проверки схемы при каждом запуске fail-closed при отсутствии любого триггера/индекса (`reports-migration.test.cjs:111`).
- Pre-upgrade/pre-update/ежедневные снапшоты через `VACUUM INTO` + fsync + rename; отказ от апгрейда при сбое снапшота.
- Честные формулировки о юридическом статусе во всех трёх языках и в экспортах; корень пакета согласования структурно не может содержать `signed:true`.

## Не проверено и почему
- PostgreSQL-триггеры (`test_audit_migration.py`, `test_ingestion_migration.py`) в этой среде пропущены (нет сервера PG; оба теста skip) — проверено только чтение миграции и наличие PG-сервиса в `.github/workflows/ci.yml:15-29`.
- Реальное поведение Electron (`before-quit`, диалоги сохранения, 8.3-имена Windows) — electron не установлен; выводы D-04/D-05 основаны на коде.
- Полный прогон всех `*-migration.test.cjs` с фикстурой `test/fixtures/desktop-v3.sql` выполнен в составе подмножества (55 pass), но содержание фикстуры v3 построчно не анализировалось.
- Устойчивость к падению процесса между VACUUM INTO и rename на Windows (антивирус) не воспроизводилась.

## Журнал команд
- `cd apps/desktop && node --test test/storage*.test.cjs test/*-migration.test.cjs test/approvals*.test.cjs test/schema15-integration.test.cjs` → `tests 55, pass 55, fail 0` (27 с).
- `cd services/api && <venv>/python -m pytest tests/test_audit_migration.py tests/test_persistence.py tests/test_ingestion_migration.py -q` → `22 passed, 2 skipped` (skip: PostgreSQL migration checks require IZDAR_DATABASE_URL).
- `IZDAR_DATABASE_URL=sqlite:////tmp/x.sqlite <venv>/alembic history` → линейная цепочка `<base> -> 20261014_0001 -> … -> 20261015_0007 (head)`.
- `git log --format='%h %ad %s' --date=short -- services/api/alembic/versions/` → 7 коммитов 2026-10-14…15; `git log --oneline --follow` по файлам: 0001 — 3 коммита (контент без изменений, `git diff af044ed HEAD` пуст), 0002 — без изменений, 0003 — добавлена колонка после создания, 0004 — 3 правки после создания (тело функции, триггер audit_events), 0005/0006/0007 — по одному коммиту.
- `git log -p --follow -- services/api/app/remediation.py | grep sort_keys` → `sort_keys=True` присутствует с первого коммита; `apps/desktop/src/remediation.cjs` → первоначальный `payloadHash` = `JSON.stringify(fields)` (порядок вставки), затем добавлен `sorted-json-v1`.
- `scratchpad/D/drift.py` (alembic upgrade head на SQLite с пропуском `CREATE FUNCTION/TRIGGER` и `create_unique_constraint`, затем `command.check`) → `DRIFT: … add_constraint UniqueConstraint(uq_telemetry_external_batch)` — только пропущенное ограничение; `downgrade base → upgrade head` → OK.
- `scratchpad/D/tamper.cjs` (LocalStore.open → org/site/importCsv/2×remediateRow → close → прямой node:sqlite): pragmas `wal / 2 / 1 / 10000`; 16 таблиц с `_no_update`+`_no_delete`, без триггеров `organizations/facilities/imports`; `DELETE FROM row_remediations WHERE sequence=2` → BLOCKED; правка `records_json` → `records:false`; `DROP TRIGGER` + удаление события + перезапись головы → `remediation_chain:true`, `records/totals/timeline:false`; подделанное событие с валидным хешем + голова → `remediation_chain:true`, производные `false`; `backups/` → `backup-2026-10-16.sqlite`.
- `scratchpad/D/tamper2.cjs`: `UPDATE/DELETE emission_sources` с данными → BLOCKED `accounting evidence is append-only`; копирование события импорта A в импорт B (тот же файл, другая организация) → `remediation_chain:true`, `remediations[0].import_id === A`.
- `grep -n "localStore.close\|before-quit\|will-quit" src/main.cjs` → только `window-all-closed → app.quit()`.
- `grep -rn "readOnly\|query_only" src/*.cjs` → оба воркера `readOnly: true` + `PRAGMA query_only=ON`.
