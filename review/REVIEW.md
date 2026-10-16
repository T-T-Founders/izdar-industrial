# IZDAR Industrial — независимый код-ревью (due diligence)

Объект: репозиторий `izdar-industrial`, HEAD `786a083` (тег `v1.0.1-preview.1`), дата ревью 2026-10-16.
Режим: только чтение; артефакты — `review/REVIEW.md`, `review/findings.json`, рабочие материалы по областям — `review/parts/`.
Машиночитаемый список находок: `review/findings.json` (57 записей, id/area/severity/confidence/file/line/title/scenario/evidence/recommendation).

## 1. Вердикт

**Готов с условиями.**

Blocker и High не найдены. Ключевые инварианты продукта подтверждены кодом и экспериментами: Electron-рендерер изолирован (sandbox, contextIsolation, строгий CSP, 68 IPC-методов под sender-guard, ни одного пути/SQL/URL из рендерера); шлюз действительно read-only (FC04 захардкожен в единственной точке отправки, фейковый Modbus-сервер зафиксировал только fc=4 во всех режимах, конфиг отвергает любые лишние поля); хеш-цепочки и append-only-триггеры работают в SQLite и PostgreSQL; паритет валидаторов Python↔JS выдержал 16 моих граничных кейсов сверх 81 кейса корпуса; multi-tenant-изоляция API прошла эмпирическую пробу по всем маршрутам. Условия: (1) инженерный процесс не соответствует заявленному — `main` не защищён, PR сливаются автором без ревью, CodeQL красный с момента перевода репозитория в private при документах «CodeQL pass»; (2) в API две ошибки доступности, которые сорвут пилот за NAT (лок всех пользователей по общему IP, доверенный прокси по hostname никогда не совпадает); (3) в Web/API Excel-даты молча становятся UTC — нарушение инварианта «неопределённость явна»; (4) «замороженные» модули импортируют изменяемый фасад — SHA-манифест даёт ложную гарантию; (5) парсеры XLSX Python и JS расходятся на malformed-входе. Для показа инвесторам — готов с раскрытием пункта (1). Для пилота Desktop — готов после C-01; для пилота Web/API — после E-01/E-02/B-01/G-03.

## 2. Сводная таблица

| Область | Blocker | High | Medium | Low | Nit | Всего |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A Electron | 0 | 0 | 1 | 3 | 1 | 5 |
| B Парсинг | 0 | 0 | 2 | 2 | 0 | 4 |
| C Расчёты/паритет | 0 | 0 | 1 | 2 | 1 | 4 |
| D Целостность | 0 | 0 | 1 | 4 | 1 | 6 |
| E Backend API | 0 | 0 | 2 | 9 | 1 | 12 |
| F Шлюз | 0 | 0 | 0 | 2 | 1 | 3 |
| G CI/CD, supply chain | 0 | 0 | 3 | 6 | 1 | 10 |
| H Качество кода | 0 | 0 | 2 | 2 | 1 | 5 |
| I Тесты | 0 | 0 | 1 | 3 | 1 | 5 |
| J Документация | 0 | 0 | 0 | 1 | 2 | 3 |
| **Итого** | **0** | **0** | **13** | **34** | **10** | **57** |

## 3. Топ-10 рисков (порядок исправления)

| # | ID | Риск | Трудозатраты |
| --- | --- | --- | --- |
| 1 | G-01 | `main` без branch protection, self-merge, «required checks» не обязательны | S (план GitHub / правило) |
| 2 | G-02 | CodeQL не работает с перевода в private, документы заявляют «pass» | S |
| 3 | E-01 + E-02 | Лок всех логинов за общим NAT; доверенный прокси по hostname никогда не совпадает | M |
| 4 | B-01 | Excel-даты → UTC молча в Web/API (инвариант №4) | M |
| 5 | C-01 | Замороженные модули импортируют изменяемый фасад/`contracts.cjs` | S–M |
| 6 | B-02 | Парсеры XLSX Python↔JS расходятся на malformed-входе (включая изменение значения) | M |
| 7 | G-03 | `cryptography 44.0.3` с 6 advisories, pip-audit нет в CI | S |
| 8 | A-01 | Electron fuses не настроены (RunAsNode, ASAR integrity) | S |
| 9 | D-01 | Миграции Alembic 0003/0004 правились после создания | S (заморозить + проверка) |
| 10 | H-01 + H-02 + I-01 | Циклы require вокруг `storage.cjs`; нет линтера на 16,5k строк; нет fuzz для самописных парсеров | L |

## 4. Подробные находки по областям

Формат: ID — название; область | серьёзность | уверенность; место; проблема и сценарий; доказательство; рекомендация. Полные тексты всех 57 находок — в `review/findings.json`; ниже приведены Medium полностью, Low/Nit — сжато.

### A. Безопасность Electron

Проверено (чтение целиком): `main.cjs`, `preload.cjs`, `security.cjs`, все `*-ipc.cjs`, `updater.cjs`, `ncalayer-probe.cjs`, `ui/index.html`, `ui/app.js`, тесты `security/hardening/final-hardening/*-security`. Таблица 68 preload-методов → канал → обработчик → guard → валидация: `review/parts/A.md`.

**A-01 — Electron fuses не настроены** — A | Medium | Confirmed
- Место: `apps/desktop/package.json:42` (секция `build`, нет `electronFuses`).
- Сценарий: RunAsNode/NODE_OPTIONS/`--inspect` включены, ASAR-integrity и onlyLoadAppFromAsar выключены. Любой процесс с правами пользователя заменяет `app.asar` или `resources/runtime-config.json` в per-user установке (`perMachine:false`) без нарушения будущей Authenticode-подписи; бинарник работает как Node LOLBin.
- Доказательство: `grep -n electronFuses apps/desktop/package.json` → пусто; `nsis.perMachine: false`.
- Рекомендация: `@electron/fuses` в afterPack: RunAsNode=off, EnableNodeOptionsEnvironmentVariable=off, EnableNodeCliInspectArguments=off, EnableEmbeddedAsarIntegrityValidation=on, OnlyLoadAppFromAsar=on (Electron Security Checklist §17).

Low/Nit: **A-02** DevTools и стандартное меню доступны в packaged-сборке (`security.cjs:51-61` без `devTools:false`, нет `Menu.setApplicationMenu(null)`); **A-03** апдейтер: `autoDownload=true` (`updater.cjs:21`), `autoInstallOnAppQuit=true` выставляется до диалога (`:34`), «Позже» не отменяет установку при выходе (`:53`); **A-04** цепочка доверия обновлений — один личный GitHub-аккаунт, неподписанный `latest.yml` (риск признан в docs); **A-05** мелочи (сырые сообщения исключений в `previewMapping`, неэкранированные числовые атрибуты, ротация ручного бэкапа).

Опровергнуты (держится): contextIsolation/sandbox/nodeIntegration/webSecurity (`security.cjs:51-61`); CSP `default-src 'none'; script-src 'self'; style-src 'self'` (`index.html:6`); навигация/`window.open`/webview/redirect заблокированы (`main.cjs:283-291`); все `ipcMain.handle` обёрнуты `guardIpc` (sender + mainFrame + точный entrypoint, `security.cjs:64-75`); файлы только через нативные диалоги + `assertNotProtected`; 4 `innerHTML`-сайта в `app.js` идут через `html()` (`app.js:69-71`, экранирует `& < > " '`); NCALayer-проба — фиксированный `127.0.0.1:13579`, TLS с проверкой CA, read-only метод; секретов в коде нет.

### B. Парсинг недоверенных файлов

Проверено (целиком): `openxml.cjs`, `openxml-v1/v2.cjs`, `xlsx.cjs`, `xlsx-v1.cjs`, `intake-boundary.cjs`, `intake-v3.cjs` (ключевые части), `validation-v4.cjs`, `pek-export.cjs`, `services/api/app/openxml.py`, `ingestion_v2.py`, `pek_export.py`, `apps/web/lib/xlsx-v2.ts`. Эксперимент: 15 crafted XLSX через оба движка (`review/parts` → журнал).

**B-01 — Excel-даты в XLSX молча трактуются как UTC в Web/API и legacy-пути Desktop** — B | Medium | Confirmed
- Место: `services/api/app/openxml.py:81` (`excel_date`), `apps/desktop/src/openxml.cjs:169` (`excelDate`), docstring `openxml.py:4`.
- Сценарий: журнал, заполненный в Excel по местному времени (UTC+5), импортируется через Web/API; serial 45000 (стиль даты) становится `2023-03-15T00:00:00Z` без единого finding; все измерения сдвигаются на 5 часов, суточный таймлайн уезжает в соседний день. В Desktop актуальный intake-v3 требует явный offset (`intake-v3.cjs:653 intake.timeZoneRequired`), в Web/API такой защиты нет.
- Доказательство: `date_cell.xlsx` → JS: `r1,F1,s1,2026-10-01T10:00:00Z,CO2,2023-03-15T00:00:00Z,kg,raw`; Python `read_workbook` → та же строка; issues пусты. `openxml.py:4: "Excel serial dates are interpreted as UTC by the import contract (not local time)."`
- Рекомендация: помечать ячейки из Excel-serial и выдавать row-level warning `excel_date_assumed_utc` либо требовать offset, как intake-v3; задокументировать в DATA_CONTRACT.md.

**B-02 — Парсеры XLSX Python и JS расходятся на malformed-входе** — B | Medium | Confirmed
- Место: `services/api/app/openxml.py:160,176`; `apps/desktop/src/openxml.cjs:151,216`.
- Сценарий: один файл — два результата. `s="-1"`: Python берёт `date_styles[-1]` и превращает число 45000 в дату, JS оставляет число. `<v> 1.5 </v>`, `1e999`, вложенность 70, `r="2_0"`, индекс sharedString арабской цифрой — JS отвергает файл, Python принимает. Strict-OOXML namespace — JS парсит (префиксы отбрасываются), Python видит пустой лист. Parity-корпус слой конвертера не сравнивает.
- Доказательство (эксперимент):
```
style_negative.xlsx   JS OK ...,45000,kg,raw      PY OK ...,2023-03-15T00:00:00Z,...
num_ws.xlsx           JS REJECT numeric cell      PY OK ' 1.5 '
num_1e999.xlsx        JS REJECT                   PY OK '1e999'
deep_nest.xlsx        JS REJECT complexity limit  PY OK
row_underscore.xlsx   JS REJECT                   PY OK []
shared_unicode_digit  JS REJECT                   PY OK
strict_ns.xlsx        JS OK (данные)              PY OK [] (пусто)
```
- Рекомендация: `style >= 0`, `^[0-9]+$` вместо `int()/isdecimal()`, одинаковый numeric-regex, лимит глубины в Python, проверка namespace в JS; корпус «converter-acceptance» в parity (CWE-436).

Low: **B-03** `"1,000"` читается как 1.000 без finding в обоих валидаторах (`validation-v4.cjs:69`, `validation_v4.py:254`; intake-v3 имеет эвристику AMBIGUOUS, v4-валидатор — нет); **B-04** даты `01-02-2026` всегда день-первый (`intake-v3.cjs:404`), правило не показано оператору.

Опровергнуты (держится): zip-bomb/zip-slip — count ≤256, part ≤8 MiB, всего ≤16 MiB, CRC и локальные заголовки сверяются, в ФС ничего не пишется (`openxml.cjs:18-54`); DTD/ENTITY/NUL отвергаются (`:129`, `openxml.py:29`); формулы, VBA, внешние relationships отвергаются; экспорт только `inlineStr` (`:280`) — формульная инъекция в XLSX невозможна; CSV-экспорт экранирует `=+@-` апострофом (`pek-export.cjs:63`, `pek_export.py:163`); CSV: BOM, сниффинг `;`/`,`, UTF-8→CP1251 fallback, `max_record_size`, 2 MiB и NUL-проверка до парсинга; ReDoS-кандидатов в 37 регулярках intake-v3 не найдено (все якорные, без вложенных квантификаторов).

### C. Корректность данных и расчётов

Проверено: `quantity-v1.cjs`, `industrial-accounting-v2.cjs`, `forecast-v1.cjs`, `finance-scenario-v1.cjs` (арифметика), `validation-v4.cjs` и `validation_v4.py` целиком, `remediation.cjs`, `contracts.cjs`, `data/data-contract.json`, `scripts/check-validator-parity.py`; 16 собственных граничных кейсов через оба движка.

**C-01 — «Замороженные» модули импортируют изменяемый фасад/незамороженные модули** — C | Medium | Confirmed
- Место: `services/api/app/validation_v2.py:201`; `apps/desktop/src/accounting.cjs:2`.
- Сценарий: `validation_v2.py` (в манифесте) делает `from .ingestion import xlsx_csv`, а `ingestion.py` — изменяемый фасад `from .ingestion_v2 import *`. Переключение фасада на будущий `ingestion_v3` незаметно меняет архивный v2-replay XLSX-импортов; манифест и CI это не ловят. В Desktop `accounting.cjs` (заморожен) требует `contracts.cjs` (не в манифесте) и экспортирует `recordHash: contractHash` — через него `industrial-accounting-v1/v2` и `forecast-v1` хешируют входные манифесты; правка `contracts.cjs` меняет исторические хеши без изменения архивных файлов.
- Доказательство: `validation_v2.py:201 from .ingestion import xlsx_csv` (v3/v4 импортируют `.ingestion_v2` явно); `accounting.cjs:2 const { contractHash } = require("./contracts.cjs");`, `:166 recordHash: contractHash`; `grep contracts.cjs data/contracts/archive-sha256.json` → пусто.
- Рекомендация: правило «архивный модуль импортирует только архивные»; CI-проверка графа импортов манифестных файлов; добавить `contracts.cjs` в манифест; исправление импорта в `validation_v2.py` оформить явно с обновлением манифеста.

Low/Nit: **C-02** `localeCompare` (ICU) в сортировке итогов против codepoint в Python (`validation-v4.cjs:284,287` / `validation_v4.py:565`) — совпадает для текущего набора индикаторов, разойдётся при расширении; **C-03** parity-корпус (22+59 кейсов) покрывает только слой валидатора, не конвертеры (см. B-02) и не локаль; **C-04** `toLocaleLowerCase/toUpperCase` (локалезависимые), EPSILON-округление честно описано как IEEE-754, толерантность `sameKg` 1e-9 не задокументирована.

Опровергнуты (держится): массы/деньги/прогноз в `quantity-v1` — точные рациональные BigInt (`quantity-v1.cjs:5-21`), без float; концентрация → масса только при наличии flow (`industrial-accounting-v2.cjs:50-53 flow_evidence_required`); прогноз — «extremes, not confidence» (`forecast-v1.cjs:15`), минимум 3 интервала; финансы только `EXAMPLE_ONLY` (`finance-scenario-v1.cjs:47`); неизвестный ruleset → throw (`remediation.cjs:57`); паритет Python↔JS: `check-validator-parity.py` зелёный + 16/16 моих кейсов (half-up 1.0005→1.001, 1e300, `1_000`, NBSP, `+00:00`, `.5` с, границы суток при offset) идентичны; временные метки без явной зоны отвергаются (`validation-v4.cjs:52`).

### D. Целостность и аудит-след

Проверено субагентом (эксперименты tamper в `review/parts/D.md`), выборочно перепроверено мной (`remediation.cjs`, `storage.cjs:731-743`, git-история миграций).

**D-01 — Миграции Alembic 0003 и 0004 правились после создания** — D | Medium | Confirmed
- Место: `services/api/alembic/versions/20261014_0003_facility_limits.py:17`, `…0004_row_remediations.py:33`.
- Сценарий: 0003 получила колонку `import_batches.validation_ruleset` в коммите 414671d после первого коммита 31ada64; 0004 — триггер `izdar_audit_events_immutable` (548a732) и переписанное тело (4f693a8, faa212a). БД с ранней версией ревизии хранит тот же id в `alembic_version` → `upgrade head` ничего не добавит; прямое нарушение AGENTS.md «never edit … migration files». Production-БД нет, поэтому не Blocker.
- Доказательство: `git log --follow -- …0003…` → 07a3698, 414671d, 31ada64; `…0004…` → 548a732, faa212a, 4f693a8, 07a3698 (перепроверено).
- Рекомендация: заморозить 0001–0007 в манифесте; любые изменения — новой ревизией; разовая проверка схемы пилотных БД.

Low/Nit: **D-02** хеш-цепочка не привязана к `import_id` (`remediation.cjs:26`, `remediation.py:76`) — журнал импорта A копируется под импорт B с тем же SHA файла, `remediation_chain` остаётся true (эксперимент); **D-03** Desktop не журналирует изменения порогов/offset площадки (`storage.cjs:385,393`); **D-04** `LocalStore.close()` не вызывается при выходе (`main.cjs:333`) — WAL не чекпоинтится; **D-05** `isDatabasePath` сравнивает строки без realpath (`storage.cjs:731`); **D-06** мелочи (сообщение триггера, SECURITY.md:89 vs :106, `_snapshot` без Windows-ретраев, `hash_version null`).

Опровергнуты (держится): UPDATE/DELETE на ledger-таблицах блокируются триггерами в SQLite (`storage.cjs:199-200`) и PostgreSQL (`20261014_0004`); подмена payload ловится `verifyChain` (`remediation.cjs:20-30`); источник байтов и SHA не перезаписываются; WAL + synchronous FULL + BEGIN IMMEDIATE; бэкап = снапшот с fsync и атомарным rename; миграции 1→15 в транзакциях с pre-upgrade бэкапом; формулировки согласований: «Внутреннее согласование. Не электронная подпись» (`i18n.js:1548`).

### E. Backend API (FastAPI)

Проверено субагентом с эмпирическими пробами (TestClient, два тенанта, все ID-эндпоинты, replay TOTP/recovery, race на SQLite); мной прочитаны `security.py`, `mfa.py`, `security_headers.py`, `database.py`, `bootstrap.py`, `.env.example`, `compose.yaml`.

**E-01 — Лимит «20 неудач на IP» блокирует корректные входы всех аккаунтов за общим NAT** — E | Medium | Confirmed
- Место: `services/api/app/login_guard.py:184` (`enforce_login_limit`), вызов до проверки пароля `main.py:288`, `:359`.
- Сценарий: промышленный объект за одним NAT; 20 опечаток коллег или неаутентифицированный сосед по сети — и все пользователи площадки, включая админов, получают 429 на 15 минут.
- Доказательство: проба → `429 {"detail":"Too many sign-in attempts from this IP address…"} Retry-After: 896` для верного пароля `admin-b` после 20 неудач на чужие аккаунты.
- Рекомендация: ASVS 2.2.1/CWE-645 — для IP прогрессивная задержка/MFA, жёсткий отказ только для account+IP; пороги настраиваемые.

**E-02 — Доверенный прокси по hostname никогда не совпадает: тихий откат к IP прокси и без HSTS** — E | Medium | Confirmed
- Место: `login_guard.py:51-62` (`is_trusted_peer`), `:71-80`; `security_headers.py:28-33`; `docs/API_MFA.md:42-43`.
- Сценарий: оператор по документации задаёт `IZDAR_TRUSTED_PROXIES=nginx.internal`; `request.client.host` всегда IP → прокси недоверенный → XFF игнорируется → все клиенты = IP прокси → E-01 для всех сразу; HSTS не выставляется. Ошибка не диагностируется.
- Доказательство: `resolve_client_ip` при `IZDAR_TRUSTED_PROXIES=proxy.internal`, peer `10.0.0.1`, XFF `198.51.100.7` → `10.0.0.1`.
- Рекомендация: fail-closed на старте для не-IP/CIDR значений или резолв имён; убрать hostnames из docs; тесты не должны полагаться на `testclient`.

Low: **E-03** `resolve_client_ip` возвращает непроверенный `hops[0]` при полностью доверенной цепочке (`login_guard.py:91-99`) — обход IP-лимита и целевой лок жертвы из LAN; **E-04** backend принимает SQLite, все `FOR UPDATE`/advisory-гарантии исчезают — два параллельных запроса с одним TOTP → `[200, 200]` (`database.py:13`); **E-05** глобальная уникальность e-mail → перечисление аккаунтов чужого тенанта (`models.py:59`); **E-06** multipart принимается целиком до проверки размера (`main.py:781`); **E-07** первичное включение MFA без пароля → перехват второго фактора по украденной сессии (`main.py:449`); **E-08** ответ до MFA раскрывает id/tenant_id/role (`main.py:324`); **E-10** один ключ для AES-GCM и HMAC (`mfa.py:122`); **E-11** 422 эхом возвращает пароль (`main.py:117`); **E-12** Swagger/OpenAPI без аутентификации (`main.py:95`). Nit **E-13** (GET с побочными эффектами, окно TOTP +1, политика пароля, деактивация админов, `extra="forbid"`, argon2 под FOR UPDATE). E-09 объединён с G-03.

Опровергнуты (держится): **tenant-изоляция** — все маршруты с ID фильтруют по `tenant_id` сессии, кросс-тенантные пробы → 404/403, admin чужого тенанта → 404; mass assignment роли/тенанта невозможен; Argon2id (t=2, m=32 MiB, p=2), токены `token_urlsafe(48)` хранятся SHA-256, TTL 2 ч, ревокация; TOTP: AES-GCM с AAD tenant:user, окно ±1 шаг, `last_used_step` против replay, recovery-коды HMAC одноразовые (`mfa.py`); `compare_digest`; dummy-hash против timing; секретов/дефолтных паролей нет (`.env.example`, `bootstrap.py` требует все переменные); сырого SQL нет; CORS ограничен; заголовки безопасности и `no-store` для auth.

### F. Шлюз (Modbus)

Проверено (целиком): `modbus.py`, `acquisition.py`, `spool.py`, `spool_schema_v1.py`, `gateway_v1.py`, `__main__.py`, `build.py`, `tests/test_gateway.py` (структура), `gateway-tests.yml`. Эксперименты: фейковый Modbus-сервер в 6 режимах, tamper spool, усечённая БД.

**Read-only доказан** (Confirmed): единственная точка отправки — `modbus.py:18-19 struct.pack(">HHHBBHH", transaction, 0, 6, unit_id, 4, register, count)` и `:34 sendall(request)`; других `sendall`/`socket` в пакете нет; профиль отвергает неизвестные поля (`gateway_v1.py:76-82`; попытка `"function":16` → `invalid_fields`); host только литеральный private IPv4 (`:221-227`; `8.8.8.8` → `literal_private_ipv4_required`); сеть требует `--allow-read-only-network`. Запись с фейкового сервера за 6 прогонов: `[{"fc":4,…},…]` — только 4. Ответы: exception-frame, length=65535, усечённый кадр, неверный byte count, зависание → `protocol_error`/`timeout`, процесс не падает, запись в spool корректна. Spool: WAL + synchronous FULL + BEGIN IMMEDIATE, append-only триггеры на всех 4 таблицах (UPDATE/DELETE → `gateway evidence is append-only`), удаление триггера ловится при открытии (`gateway_schema_mismatch`), усечённый файл → `local_storage_or_io_failure`, экспорт CSV отказывает не-массовым величинам.

Low/Nit: **F-01** каждая страница экспорта заново верифицирует весь журнал — O(N²) на полный экспорт 100k тиков (`spool.py:303`); **F-02** новое TCP-соединение на канал и опрос без backoff (`modbus.py:30`) — ПЛК с лимитом сессий ответит RST; **F-03** код исключения Modbus теряется (`acquisition.py:31`).

### G. CI/CD, supply chain, релизы

Проверено субагентом (с `gh api`), G-01/G-02/G-03 независимо перепроверены мной.

**G-01 — `main` не защищён, PR сливаются автором без ревью** — G | Medium | Confirmed
- Место: `AGENTS.md:28,38`, `.github/CODEOWNERS:1`.
- Сценарий: GitHub Free для private не даёт rulesets; ни один «required check» не обязателен; один write-аккаунт правит архивный эвалюатор + строку манифеста, проходит CI, публикует инсталлятор (G-06).
- Доказательство: `gh api repos/…/rulesets` → 403 «Upgrade to GitHub Pro or make this repository public»; PR #64 `user=merged_by=adaybekovt-boop`, reviews=[] (то же #63, #48, #47, #46).
- Рекомендация: rulesets (PR + approve не-автора + required checks + запрет force-push) или честная правка AGENTS.md; до этого правило «автор не сливает свой PR».

**G-02 — CodeQL не работает с перевода в private; документы заявляют «CodeQL pass»** — G | Medium | Confirmed
- Место: `.github/workflows/codeql.yml:27`; `docs/IZDAR_1_0_PROGRESS.md:509`, `docs/DEVELOPMENT.md:72`, `docs/progress/STAGE8_STABILIZATION.md:49`.
- Доказательство: 4 последних запуска 2026-10-16 (head 4fe04f9, 786a083, 26118dd, b136bcf) — все `failure`; лог: «Code scanning is not enabled for this repository».
- Рекомендация: GHAS/public или отключить workflow и исправить три документа.

**G-03 — `cryptography==44.0.3` с 6 advisories, апгрейд заблокирован `<45`, pip-audit нет в CI** — G | Medium | Confirmed
- Место: `services/api/requirements.txt:8`, `requirements.lock:189`, `ci.yml:35-47`.
- Доказательство: `pip-audit -r services/api/requirements.lock --no-deps` → GHSA-537c-gmf6-5ccf (fix 48.0.1), PYSEC-2026-2141 (46.0.5), PYSEC-2026-35 (46.0.6), PYSEC-2026-3552 (50.0.0), PYSEC-2026-3553 (49.0.0), PYSEC-2026-3554 (49.0.0). В коде используется только AESGCM — прямой эксплуатации нет, но OpenSSL-advisory касается wheel целиком. `grep pip-audit .github/workflows` → пусто.
- Рекомендация: поднять pin, перегенерировать lock с хешами, добавить pip-audit в `ci.yml`/`gateway-tests.yml`.

Low/Nit: **G-04** signed-release workflow требует `visibility == public` при private, DESKTOP_RELEASES.md:5 vs :10 противоречат, сигнинг-секреты на уровне job (`desktop-release.yml:60,26-35`); **G-05** «provenance» в README — неподписанный JSON того же publish-job, без attest/sigstore (`release-manifest.cjs:39-48`); **G-06** preview-релиз без environment-гейта, `--draft=false` автоматически (`desktop-preview-release.yml:24,160`); **G-07** 34 action пинованы тегами, не SHA; **G-08** `electron-updater` грузится всегда, `runtime-config.json` вне asar (`main.cjs:7,294`); **G-09** LGPL-компоненты (sharp libvips, psycopg) не инвентаризованы в LICENSING.md (дерево Desktop чистое); **G-10** гигиена (sql.js `^`, Node 20/22 в разных job, корневой .gitignore).

Опровергнуты (держится): lock-файлы с `--hash`, CI ставит `--require-hashes`; `npm audit` обоих деревьев = 0; архивные файлы после попадания в манифест не менялись (проверено git-историей для 5 файлов); SBOM реально генерируется (`npm sbom` CycloneDX, `release-assets.cjs:21`); `pull_request_target` и инъекций `${{ github.event.* }}` в `run:` нет; `permissions` заданы; секретов в репозитории нет.

### H. Качество кода и архитектура

**H-01 — `storage.cjs` как хаб на 24 модуля с 18 циклами require** — H | Medium | Confirmed
- Место: `apps/desktop/src/core-worker.cjs:36` (ленивый `require("./storage.cjs")`), `storage.cjs` (743 строки; миграции 1→15, intake v1–v3, экспорт и все store в одном классе).
- Доказательство: скрипт графа require → `cycles: 18`, напр. `storage.cjs->core-store.cjs->core-worker.cjs->storage.cjs`; `accounting-worker.cjs->storage.cjs->accounting-store.cjs->accounting-worker.cjs`.
- Рекомендация: выделить schema-runner без доменных зависимостей; worker'ам давать путь к БД и read-only соединение напрямую; CI-проверка на циклы.

**H-02 — Нет линтера/форматтера для 16,5k строк Desktop JS; ruff = только pyflakes** — H | Medium | Confirmed
- Место: `apps/desktop/package.json:11` (`"check": "node scripts/check-syntax.cjs"`), `pyproject.toml:10` (`select = ["E9", "F"]`).
- Доказательство: eslint/prettier отсутствуют в desktop и web; минифицированный стиль `main.cjs:112-122`, функции по 150–350 строк, 10 пустых `catch`.
- Рекомендация: eslint recommended + complexity/max-lines, prettier, ruff += B/S/UP/SIM.

Low/Nit: **H-03** монолиты — `financeView` 347 строк (`app.js:1183`), `createValidator` 275, `exportRevision` 235, `bindDesktopApi` 179, `main.py` 1480 строк/24 маршрута, полная перерисовка `content.innerHTML` (`app.js:346`); **H-04** стратегия иммутабельных копий осознанна (манифест + README контрактов), но стоимость растёт линейно: v3→v4 диф 107 из 515 строк, `openxml-v2` = v1 + один параметр, `xlsx.cjs` = alias (`xlsx.cjs:3`); **H-05** 10 пустых `catch` (все fail-closed, причина не логируется), типов/JSDoc нет; 0 TODO/FIXME; pyright basic — 0 ошибок.

Масштабируемость: списки импортов читают только summary (`storage.cjs:563`), бэкапы и тяжёлые расчёты — в bounded worker'ах; размеры входа ограничены контрактом (2 MiB / 5000 строк), поэтому O(n²)-проблем при 10× не ожидаю; при 100× узкое место — экспорт spool (F-01) и `records_json`-блобы на импорт (ограничены 2 MiB).

### I. Тесты

Карта инвариантов → покрытие:

| Инвариант / свойство | Покрытие | Вердикт |
| --- | --- | --- |
| Байты источника и SHA неизменяемы; история правок; ledger-хеши | `storage.test.cjs`, `storage-hardening.test.cjs`, `test_persistence.py`, `test_audit_migration.py` (PG) | покрыто |
| Архивы неизменны; parity-корпус | `check-validator-parity.py` (в CI), манифест 47 файлов | покрыто (слой валидатора), не покрыт слой конвертера (B-02) |
| 0.7→1.0 upgrade | `desktop-package-smoke.yml:98-113` скачивает реальный `v0.7.0-preview.1` и гоняет `smoke-installed-win.cjs` на Windows | покрыто |
| Шлюз read-only | `test_gateway.py:437` (loopback, запись запросов), `:451` (чужой function code) | покрыто на уровне байтов |
| Неопределённость явна | `test_offline_and_missing_are_null_distinct_from_zero`, intake-v3 `timeZoneRequired` тесты | покрыто для Desktop/шлюза; нет для Excel-дат в Web/API (B-01) |
| Tenant-изоляция / IDOR | `test_hardening.py`, `test_mfa_and_security.py` (≥2 тенанта, 403/404) | покрыто |
| MFA replay/race | `test_mfa_concurrency.py` — 5 тестов, только PostgreSQL (CI поднимает `postgres:16-alpine`, `ci.yml:15`) | покрыто в CI, всегда skip локально |
| senderFrame-guard | 18 утверждений в 6 `*-security.test.cjs` с подменой senderFrame | покрыто |
| XSS-экранирование | `text-safety.test.cjs`, `storage-hardening.test.cjs:84` | частично (нет теста на `html()` с атрибутами) |
| Формульная инъекция на экспорт | XLSX — `reports.test.cjs:208`; CSV-префикс — **нет** | I-04 |
| Zip-bomb/XXE | `xlsx-export.test.cjs:29` | покрыто |
| Восстановление после сбоя | `test_real_process_crash…`, `test_wal_restart…` (gateway); desktop — pre-upgrade бэкап, нет kill-mid-transaction | частично |

**I-01 — Нет property/fuzz-тестов для самописных парсеров; `openxml` покрыт на 37–57%** — I | Medium | Confirmed
- Место: `apps/desktop/src/openxml.cjs:57` (собственный RFC1951-инфлятор), ZIP-ридер и XML-токенизатор там же; `intake-v3.cjs`; `gateway_v1.py`.
- Доказательство: `hypothesis`/`fast-check` отсутствуют; coverage: `openxml-v2.cjs 37.15%`, `openxml.cjs 56.64%` при общем 95.31%; 15 crafted-файлов за один проход → 7 расхождений (B-02).
- Рекомендация: fast-check/hypothesis с инвариантом «reject или детерминированный результат», дифференциальный fuzz JS↔Python.

Low/Nit: **I-02** 9 PG-only тестов — единственное доказательство анти-replay, всегда skipped локально, а backend SQLite в проде не отвергает (E-04); **I-03** wall-clock-пороги и `Date.now()` в 8 тестовых файлах (`intake-v3-plant.test.cjs:138 < 30000 мс`) — потенциальный флап, падений не наблюдал; **I-04** экранирование `=+@-` в CSV-экспорте (`pek-export.cjs:63`, `pek_export.py:163`) без единого теста; **I-05** web-тесты 4 файла; mutation-рассуждение: guard и FC04 — ловятся, CSV-префикс — нет.

### J. Честность документации

Low/Nit: **J-01** версии: README/package.json 1.0.1 против `SECURITY.md:3`, `ARCHITECTURE.md:7`, `PRODUCT.md:5` «1.0.0»; **J-02** формулировки сильнее реализации — «provenance» (G-05), «SBOM» без оговорки, что только npm (`README.md:59` vs `desktop-preview-release.yml:146`), «CodeQL pass» (G-02), «required checks» (G-01); **J-03** UI показывает «Подписать ЭЦП — недоступно» и поле «Электронная подпись (ЭЦП)» (`i18n.js:1551,1902`, `app.js:1746`) — честно, но на скриншоте читается как функция; i18n ru/kk/en = 103/103/106 ключей (en +3).

Подтверждено (держится): регуляторный реестр честен — `regulatory-sources-v1.json`: `regulator_aligned:false`, `capture_status:PRIMARY_METADATA_ONLY`, `field_definitions_verified:false`; выдуманных ставок нет — финансы `EXAMPLE_ONLY` в данных и в экспорте; все экспорты несут disclaimer (`pek-export.cjs:3-4` «Не государственный бланк, без ЭЦП», `report-export-v1.cjs`, `finance-export-v1.cjs`, `approval-v1.cjs:176`, spool export `disclaimer`); ABOUT_RU.md не сильнее README; персональных/клиентских данных нет (тестовые e-mail `.invalid`, синтетические ID), личные e-mail только в git-метаданных; «не требует Python/сервера» — в desktop `src` нет `child_process`/`fetch`/`http` кроме NCALayer-пробы; «offline» — `onBeforeRequest` блокирует всё, кроме 4 UI-файлов (`main.cjs:272-282`).

## 5. Проверка заявленных инвариантов

| Инвариант | Статус | Доказательство |
| --- | --- | --- |
| 1. Evidence-first: источники и SHA-256 неизменяемы, история правок, ledger-хеши | держится | триггеры SQLite (`storage.cjs:199-200`) и PG (`0004`); `verifyChain` ловит подмену; tamper-эксперименты D; исключение — цепочка не привязана к `import_id` (D-02, Low) |
| 2. Историческая совместимость: архивы не редактируются, новая логика = новая версия + resolver | частично | 47 SHA совпадают, после попадания в манифест файлы не менялись; но `validation_v2.py` импортирует изменяемый фасад и `accounting.cjs` — незамороженный `contracts.cjs` (C-01); миграции 0003/0004 правились (D-01) |
| 3. Шлюз строго read-only | держится | FC04 константа в единственной точке отправки (`modbus.py:19`), конфиг fail-closed, эмпирический захват только fc=4 (раздел F) |
| 4. Неопределённость явна | частично | Desktop intake-v3 требует tz, null ≠ 0 в шлюзе, `flow_evidence_required`; нарушено для Excel-дат в Web/API (B-01) и `"1,000"` (B-03) |
| 5. Паритет Python ↔ JS/TS | частично | слой валидатора: корпус 81 + мои 16 кейсов идентичны; слой XLSX-конвертера расходится на malformed-входе (B-02) |
| 6. Демо-значения не выдаются за юридически значимые | держится | `EXAMPLE_ONLY` в коде и экспорте, disclaimer в каждом артефакте, реестр источников `regulator_aligned:false`, UI «не подписан и не отправлен» |
| 7. Desktop работает без сервера, Python и PostgreSQL | держится | нет `child_process`/сетевых вызовов в `src` (кроме NCALayer 127.0.0.1), `onBeforeRequest` deny-all, `node:sqlite`; `desktop-handoff.cjs` и упаковочный smoke в CI |
| Заявленное: branch protection / required checks / CodeQL | нарушен | G-01, G-02 |
| Заявленное: provenance/SBOM | частично | G-05, J-02 |
| Заявленное: tested 0.7→1.0 upgrade | держится | `desktop-package-smoke.yml:98-113` с реальным инсталлятором 0.7 |

## 6. Что сделано хорошо (подтверждено)

- Electron-гигиена образцовая: `rendererWebPreferences` (`security.cjs:51-61`), deny-all `onBeforeRequest` с точным allowlist 4 файлов, `guardIpc` на каждом из 68 каналов, нативные диалоги вместо путей, `assertNotProtected` для WAL/SHM, строгий CSP без `unsafe-*`.
- Шлюз: протокольный уровень исключает запись по построению, профиль валидируется fail-closed с private-IPv4-only, spool — SQLite WAL/FULL с append-only триггерами и проверкой триггеров при открытии (`spool.py:56-65`), crash/WAL/backup-тесты реальные.
- Точная арифметика `quantity-v1` (BigInt-рационалы, 1/3600 вместо десятичного фактора), запрет концентрация→масса без flow, прогноз как «extremes, not confidence», финансы `EXAMPLE_ONLY`.
- Валидатор: явно версионированные контракты-снапшоты с portable digest, reference time импорта вместо «now», confirmations как вход replay (`remediation.cjs:78-86`), паритет трёх движков в CI.
- API: Argon2id, хешированные opaque-токены, AES-GCM с AAD для TOTP, anti-replay по `last_used_step`, HMAC-recovery одноразовые, dummy-hash против timing, `no-store` для auth, пустая `extra` для Pydantic в критичных DTO, PG-триггеры append-only, tenant-фильтры везде.
- Парсер XLSX без зависимостей с жёсткими бюджетами (ZIP ≤256 частей, ≤8/16 MiB, CRC, без DTD/формул/VBA/внешних ссылок), экспорт только `inlineStr`.
- Документация в основном честная: disclaimers в каждом экспорте, регуляторный реестр с явными «не проверено», ABOUT_RU не приукрашивает.
- Supply chain: хешированные Python-lock с `--require-hashes` в CI, `npm audit` обоих деревьев = 0, SBOM генерируется реально, архивный SHA-манифест проверяется в CI.

## 7. Что я не проверил и почему

- Реальное поведение Electron-runtime (бинарник не скачивался): DevTools-доступность, fuses, обновления — только по коду и конфигам.
- Упакованные инсталляторы Windows/macOS, NSIS-скрипты, подпись, SmartScreen/Gatekeeper — нет Windows/macOS.
- Живой NCALayer, живое Modbus-оборудование — только фейковый сервер и loopback-тесты.
- PostgreSQL-специфичные тесты (9 skipped) — нет сервера; полагаюсь на `ci.yml` (сервис есть) и чтение кода.
- Web: `npm test`/`typecheck`/`next build` не запускал (приоритет отдан Desktop/API; риск ограничен dev-редакцией).
- Поведение на долгих данных (месяцы эксплуатации, 100k+ тиков spool) — только анализ сложности.
- Законодательную верность ставок/форм ПЭК, ФНО 870.00, 2-ТП не оценивал по существу — проверял только, что код не выдаёт их за официальные (не выдаёт).
- Branch protection/настройки GitHub — через `gh api` (403 на rulesets подтверждает отсутствие), настройки организации не видны.
- Субагенты B, C, F, H, I, J были прерваны лимитом; эти области выполнены мной лично с меньшей глубиной по `intake-v3.cjs` (826 строк, прочитаны ключевые части) и `ui/app.js` (просмотрены все sink'и, не весь файл).

## 8. План исправлений

**До пилота (любой редакции)**
1. G-01 правило/rulesets; G-02 включить или честно отключить CodeQL + исправить 3 документа; J-01/J-02 формулировки. Зависимостей нет.
2. C-01 импорт фасада и `contracts.cjs` в манифест (после — обновить манифест и README контрактов). Предпосылка для любых новых версий.
3. D-01 заморозить миграции в манифесте.
4. A-01 fuses (вместе с будущей подписью); G-03 cryptography + pip-audit в CI.

**До пилота Web/API дополнительно**
5. E-01, E-02, E-03 (вместе — один модуль `login_guard.py`); E-04 запрет SQLite в проде (разблокирует смысл I-02).
6. B-01 Excel-даты (новая версия конвертера + resolver), B-02 выравнивание парсеров + корпус converter-acceptance (зависит от C-03).
7. E-06, E-07, E-08, E-11, E-12 — батч hardening.

**До релиза**
8. G-04..G-08 (release-гейты, SHA-пин actions, lazy updater), A-02/A-03.
9. H-02 линтеры → затем H-01 распутывание циклов, H-03 разбиение монолитов (линтер фиксирует границы).
10. I-01 fuzz для парсеров, I-04 тест CSV-префикса, I-03 заморозка времени.

**После**
11. D-02..D-05, F-01/F-02, C-02/C-04, B-03/B-04, G-09, остальные Nit.

## 9. Журнал выполненных команд

| Команда | Результат |
| --- | --- |
| `git log --oneline -5`, `git branch -a` | HEAD 786a083, 249 коммитов, ветки main/claude-* |
| `npm ci --ignore-scripts` (desktop, web) | exit 0 |
| `python -m venv` + `pip install -r requirements-dev.txt pip-audit` | exit 0 |
| sha256 всех 47 записей `data/contracts/archive-sha256.json` + 2 `services/gateway/archive-sha256.json` | bad 0 |
| `node --test test/*.test.cjs` (apps/desktop) | 266 pass, 0 fail, 55 с |
| `pytest -q` (services/api) | 90 passed, 9 skipped |
| `pytest -rs` | skip: PG-only (test_mfa_concurrency ×5, hardening ×2, audit/ingestion migration ×2) |
| `python scripts/check-validator-parity.py` | 22 cases + shared hash; v4 59 cases; 47 frozen files verified |
| `pytest services/gateway/tests` / `python -m services.gateway.tests.ci_run` | 34 passed (+182 subtests) / OK |
| `node services/gateway/tests/desktop-handoff.cjs` | passed |
| `ruff check`, `ruff format --check`, `pyright --pythonpath venv` | All checks passed; 37 formatted; 0 errors |
| `npm audit --audit-level=low` (desktop, web) | 0 vulnerabilities ×2 |
| `pip-audit -r requirements.lock --no-deps` (и dev.lock) | cryptography 44.0.3: 6 advisories |
| `node --test --experimental-test-coverage` | all 95.31%; openxml-v2 37.15%, openxml 56.64%, industrial-accounting-v1 65.52% |
| Фейковый Modbus-сервер × 6 режимов + gateway `collect` | только fc=4; качества good/protocol_error/timeout; exit 0 |
| Конфиг с `"function":16` / host `8.8.8.8` | `invalid_fields` / `literal_private_ipv4_required` |
| sqlite3 UPDATE/DELETE на spool; DROP TRIGGER + tamper; truncate файла | BLOCKED ×4; `gateway_schema_mismatch`; `local_storage_or_io_failure` |
| 16 граничных CSV-кейсов через `validation-v4.cjs` и `validation_v4.py` | 16/16 идентичны |
| 15 crafted XLSX через `xlsx-v1.cjs` и `openxml.read_workbook` | 7 расхождений accept/reject (B-02), date→UTC в обоих (B-01) |
| `diff` v3↔v4 (cjs/py), openxml v1↔v2, xlsx↔xlsx-v1 | 107/236 строк; 1 параметр; alias |
| скрипт графа `require` desktop/src | 18 циклов; хаб storage.cjs (24 модуля) |
| grep catch/except/TODO/child_process/eslint | 10 пустых catch; 0 TODO; сеть только ncalayer-probe; линтеров нет |
| `git log --follow` по alembic/versions и архивным файлам | 0003/0004 правились после создания; архивы после манифеста не менялись |
| `gh api …/rulesets`, `…/pulls/64`, `…/codeql.yml/runs` | 403 (нет rulesets); self-merge без reviews; 4 последних CodeQL failure |
| Подсчёт i18n-ключей по языкам | ru 103 / kk 103 / en 106 |
| Самопроверка 5 находок (путь/строка/цитата) | см. commit-сообщение и `review/findings.json` (валидация строк: bad 0) |
