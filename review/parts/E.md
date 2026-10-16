# Область E — FastAPI backend (services/api)

Ревизия: HEAD 786a083. Окружение: venv Python 3.13 (fastapi 0.143.3, starlette 1.8.0, sqlalchemy 2.1.5, cryptography 44.0.3), PostgreSQL недоступен — все HTTP-пробы и тесты выполнены на SQLite.

## Что проверено

Прочитано полностью (построчно): `services/api/app/main.py` (1480 строк), `security.py`, `mfa.py`, `login_guard.py`, `administration.py`, `database.py`, `models.py`, `bootstrap.py`, `security_headers.py`, `prune_login_attempts.py`, `contracts.py`, `history.py`, `remediation.py`, `integrity.py`, `ingestion_v2.py`; `.env.example`, `compose.yaml`, `ops/systemd/izdar-auth-prune.{service,timer}`, `docs/API_MFA.md`, `pyproject.toml`, `alembic/env.py`, `.github/workflows/ci.yml` (фрагменты); тесты `tests/conftest.py`, `test_mfa_and_security.py`, `test_mfa_concurrency.py`, `test_hardening.py`, `test_health.py`, заголовки `test_persistence.py`, `test_audit_migration.py`, `test_ingestion_migration.py`; `apps/web/lib/api.ts`, `session.tsx`, `use-request.ts`, `data-source.ts`.

Выполнено: pytest, ruff, pyright, pip-audit (runtime и dev lock), два собственных скрипта-пробы через `TestClient` (два тенанта, пять пользователей, 61 запрос + гонка одинаковых OTP). Скрипты: `/tmp/claude-0/-home-user-izdar-industrial/dddf52f2-dda0-564a-b167-a62726348c10/scratchpad/E/probe.py`, `/tmp/claude-0/-home-user-izdar-industrial/dddf52f2-dda0-564a-b167-a62726348c10/scratchpad/E/race.py`.

### Таблица маршрутов (main.py + administration.py)

Во всех маршрутах `tenant_id` берётся **только** из сессии (`user.tenant_id` / `actor.tenant_id`); ни один запрос не принимает tenant_id от клиента (`UserInput` с `extra="forbid"` отвергает его: проба → 422).

| Метод и путь | Auth-зависимость | Роль | Фильтрация по tenant в запросах к БД |
|---|---|---|---|
| GET /health | нет | — | нет БД |
| POST /api/v1/validate | нет (gate `IZDAR_ENABLE_PUBLIC_DEMO=1`, иначе 404) | — | нет БД |
| POST /api/v1/auth/login | нет | — | `User.email` (глобально уникален, models.py:59); challenge создаётся с `user.tenant_id` |
| POST /api/v1/auth/mfa/verify | нет (opaque `mfa_token`) | — | identity через join `MfaChallenge`↔`User` по hash; далее `User`/`MfaChallenge` по `(id, tenant_id)` из identity |
| POST /auth/mfa/setup, /enable, /disable, /recovery-codes | `auth_user` | любая | `locked_auth_user` → `User(id, tenant_id)` + проверка текущего токена |
| GET /auth/me, POST /auth/logout | `auth_user` | любая | `SessionToken(user_id, tenant_id)` |
| GET /api/v1/facilities | `auth_user` | любая | `Facility.tenant_id == user.tenant_id` |
| GET /facilities/{facility_id}/limits | `auth_user` | любая | `Facility(id, tenant_id)` |
| PUT /facilities/{facility_id}/limits | `permitted_roles(admin, engineer)` | admin/engineer | `Facility(id, tenant_id)` |
| GET /facilities/{facility_id}/analytics | `auth_user` | любая | `Facility(id, tenant_id)` → `facility_history(tenant_id, facility.id)` |
| POST /api/v1/imports (multipart, `facility_id` из формы) | admin/engineer | | `Facility(id, tenant_id)`; дедуп `ImportBatch(tenant, facility, sha256)`; дочерние строки создаются с `user.tenant_id` |
| POST /imports/telemetry (`facility_id` из JSON) | admin/engineer | | `Facility(id, tenant_id) FOR UPDATE`; `ImportBatch(tenant, facility, …)` |
| POST /imports/{import_id}/remediations | admin/engineer | | `ImportBatch(id, tenant_id) FOR UPDATE`; `Measurement`/`ValidationFinding` по `(import_id, tenant_id)` |
| GET /api/v1/imports (`facility_id` query) | `auth_user` | любая | `ImportBatch.tenant_id`; `facility_id` проверяется как `Facility(id, tenant_id)` → 404 |
| GET /imports/{import_id} | `auth_user` | любая | `ImportBatch(id, tenant_id)`; `batch_detail` фильтрует детей по `batch.tenant_id` и `import_id` |
| GET /imports/{import_id}/integrity, /evidence | `auth_user` | любая | `_owned_import` → `ImportBatch(id, tenant_id)` |
| GET /imports/{import_id}/export | `auth_user` | любая | `ImportBatch(id, tenant_id) FOR UPDATE` |
| GET /imports/{import_id}/compare?against= | `auth_user` | любая | `_owned_import` для обоих id + проверка одного facility |
| GET /api/v1/audit | admin/auditor | | `AuditEvent.tenant_id` |
| GET /api/v1/admin/users | admin | | `User.tenant_id == actor.tenant_id` |
| POST /api/v1/admin/users | admin | | `tenant_id=actor.tenant_id`; `role` ∈ {admin,engineer,auditor}; `extra="forbid"` |
| POST /admin/users/{user_id}/password, /mfa/reset | admin | | `scoped_user` → `User(id, tenant_id) FOR UPDATE` |
| PUT /admin/users/{user_id}/active | admin | | `Tenant(actor.tenant_id) FOR UPDATE`; `scoped_user` |
| POST /admin/facilities | admin | | `tenant_id=actor.tenant_id` |

Результат эмпирической пробы изоляции (admin тенанта B → объекты тенанта A, 17 ID-несущих вызовов: import/integrity/evidence/export/compare(оба направления)/remediations/imports?facility_id/limits GET+PUT/analytics/imports POST/telemetry POST/admin password/mfa reset/active): **все 404**, списки `/admin/users`, `/imports`, `/audit`, `/facilities` содержат только объекты B; сессия инженера A после попыток B не отозвана. Вертикальная эскалация: engineer → admin-маршруты и `/audit` 403; auditor → все записи (imports, telemetry, remediations, limits, admin) 403, чтение (import, export, evidence, audit) 200. Mass assignment: `tenant_id` в теле → 422, `role=superadmin` → 422. IDOR/BOLA не обнаружено.

### Результаты команд

- `pytest -q -rs` → **90 passed, 9 skipped** (38.6 s). Пропущены: `test_audit_migration.py:12` (PG-триггеры), `test_ingestion_migration.py:13` (PG-миграция 0005), `test_hardening.py:24` (advisory-lock логина), `test_hardening.py:264` (row-lock телеметрии/коррекций), `test_mfa_concurrency.py:45` ×5 (`test_login_or_reset_and_verify_have_no_lock_cycle[login|reset]`, `test_concurrent_otp_or_recovery_is_consumed_once[regenerate|rotate]`, `test_pending_authenticated_action_rechecks_revoked_session`). Да, это именно те PG-only тесты на интерливинг/атомарность, на которые ссылается `docs/API_MFA.md:57-61`; локально они не выполнялись. В CI (`.github/workflows/ci.yml:14-29`) поднят сервис postgres и задан `IZDAR_DATABASE_URL`, т.е. там они выполняются. Сами тесты добротные: пауза через `after_cursor_execute`, ожидание `wait_event_type='Lock'` в `pg_stat_activity`, барьер после первого «plain» select — они действительно проверяют сериализацию под PG, а не просто последовательный запуск.
- `ruff check services/api/app services/api/tests` → All checks passed.
- `pyright --pythonpath <venv>/python services/api/app` → 0 errors (без `--pythonpath` 33 ошибки reportMissingImports — артефакт окружения).
- `pip-audit -r requirements.lock --no-deps` и `-r requirements-dev.lock --no-deps` → **10 advisories в cryptography 44.0.3** (PYSEC-2026-2141/35/3552/3553/3554, GHSA-537c-gmf6-5ccf; fix 46.0.5–50.0.0). См. E-09.

## Находки

### E-01 — Лимит «20 неудач на IP» блокирует и корректные входы всех аккаунтов за общим IP/NAT
- Область: E | Серьёзность: Medium | Уверенность: Confirmed
- Место: `services/api/app/login_guard.py:184-207` (`enforce_login_limit`), вызов до проверки пароля `services/api/app/main.py:288` (`login`) и `main.py:359` (`verify_mfa`)
- Проблема и сценарий: счётчик по `ip_hash` проверяется до верификации пароля и возвращает 429 независимо от правильности учётных данных. Промышленный объект обычно выходит в сеть через один NAT-адрес; достаточно 20 неудачных попыток с любого рабочего места (опечатки коллег или неаутентифицированный злоумышленник из той же сети) — и **все** пользователи площадки, включая админов, не могут войти 15 минут. Пара account+IP (строки 160-182) защищает только от блокировки по чужому IP, но не от блокировки собственного общего IP. Без `IZDAR_TRUSTED_PROXIES` за reverse-proxy это глобальная блокировка (docs/API_MFA.md:44-45 признаёт это), с E-02 — то же самое при «правильной» по документации настройке.
- Доказательство: проба — 20 неудачных логинов на несуществующие аккаунты, затем верный пароль `admin-b`:
```
 429  after 20 failures on other accounts from same IP, valid admin-b login
      {"detail":"Too many sign-in attempts from this IP address. Try again later."}  Retry-After: 896
```
```python
    if len(ip_failures) >= FAILURES_ALLOWED_IP:
        ...
        raise HTTPException(status_code=429, detail="Too many sign-in attempts from this IP address. Try again later.",
```
- Рекомендация: ASVS 2.2.1 / CWE-645 — IP-лимит не должен жёстко блокировать запросы с верными учётными данными: применять к IP прогрессивную задержку или требовать MFA/капчу, а жёсткий отказ оставлять только паре account+IP и распределённому spray; сделать пороги настраиваемыми; задокументировать поведение за NAT.

### E-02 — Доверенный прокси, заданный именем хоста, никогда не совпадает: тихий откат к общему IP прокси (и без HSTS)
- Область: E | Серьёзность: Medium | Уверенность: Confirmed
- Место: `services/api/app/login_guard.py:51-62` (`is_trusted_peer`), `:71-80` (`resolve_client_ip`), `services/api/app/security_headers.py:28-33`; документация `docs/API_MFA.md:42-43`
- Проблема и сценарий: `is_trusted_peer(peer_ip, …)` сравнивает `request.client.host` — всегда IP-строку от uvicorn — со множеством `hostnames`. Имя хоста совпадает только с псевдо-адресом `"testclient"` из тестов. Оператор по инструкции задаёт `IZDAR_TRUSTED_PROXIES=nginx.internal` → прокси считается недоверенным, XFF игнорируется, все клиенты получают IP прокси → срабатывает E-01 для всех пользователей разом; заодно не выставляется HSTS по `X-Forwarded-Proto`. Ошибка конфигурации никак не диагностируется (ни на старте, ни в ответе).
- Доказательство: проба `resolve_client_ip` при `IZDAR_TRUSTED_PROXIES=proxy.internal`, peer `10.0.0.1`, XFF `198.51.100.7` → вернул `10.0.0.1` (IP прокси).
```python
    try:
        if "/" in item: networks.append(ipaddress.ip_network(item, strict=False))
        else: ...
    except ValueError:
        hostnames.add(item.lower())
```
- Рекомендация: отвергать на старте любые значения, не являющиеся IP/CIDR (fail closed), либо резолвить имена при старте; убрать «hostnames» из docs/API_MFA.md; тесты не должны использовать `"testclient"` как доверенный хост — подменять `request.client` явно.

### E-03 — `resolve_client_ip` возвращает непроверенную строку из XFF, если все hop'ы доверены
- Область: E | Серьёзность: Low | Уверенность: Confirmed
- Место: `services/api/app/login_guard.py:91-99` (`resolve_client_ip`)
- Проблема и сценарий: при обходе цепочки справа налево все «доверенные» hop'ы пропускаются, и если клиент сам попадает в доверенный диапазон (типичная ошибка on-prem: `IZDAR_TRUSTED_PROXIES=10.0.0.0/8`, где и прокси, и рабочие места в 10.x), функция возвращает `hops[0]` без проверки `ip_address`. Злоумышленник из LAN задаёт произвольный ключ лимита: обходит лимит по IP (новое значение на каждый запрос) и может заблокировать жертву по паре account+IP, подставив её адрес (5 попыток).
- Доказательство: проба при `IZDAR_TRUSTED_PROXIES=10.0.0.0/8`, peer `10.0.0.1`: XFF `evil, 10.1.2.3` → `'evil'`; XFF `203.0.113.50, 10.1.2.3` → `203.0.113.50` (выбран атакующим). При корректном append (`1.2.3.4, 198.51.100.7`) → `198.51.100.7` (ok).
```python
            try:
                ipaddress.ip_address(hop)
                return hop
            except ValueError:
                pass
    return hops[0]
```
- Рекомендация: при отсутствии недоверенного валидного IP возвращать `peer_ip` (а не `hops[0]`), валидировать каждое значение; предупреждать в логе при старте, если доверенный диапазон шире /24.

### E-04 — Backend не отвергает SQLite: все `FOR UPDATE`/advisory-lock гарантии молча исчезают (OTP потребляется дважды)
- Область: E | Серьёзность: Low | Уверенность: Confirmed
- Место: `services/api/app/database.py:13-17` (`engine`), `services/api/app/login_guard.py:129` (`_pg_serialize_digests`)
- Проблема и сценарий: `IZDAR_DATABASE_URL=sqlite:///…` принимается; `with_for_update()` на SQLite — no-op, advisory-lock выполняется только для dialect `postgresql`. Все инварианты одноразовости OTP/recovery-кодов и лимитов логина, доказанные PG-тестами, не действуют. Документация требует PostgreSQL, но код это не проверяет; пилот «на SQLite, чтобы быстрее» ничем не остановлен.
- Доказательство: `race.py` — два параллельных `/api/v1/auth/mfa/recovery-codes` с одним и тем же TOTP на SQLite:
```
same TOTP (step+1) x2 -> /mfa/recovery-codes -> [200, 200]   (PG-тест ожидает [200, 401])
```
- Рекомендация: в `engine()` проверять `url.get_dialect().name == "postgresql"` и падать иначе (с явным `IZDAR_ALLOW_SQLITE_TESTS=1` для conftest); CWE-362.

### E-05 — Глобальная уникальность e-mail: администратор одного тенанта узнаёт/«занимает» адреса другого
- Область: E | Серьёзность: Low | Уверенность: Confirmed
- Место: `services/api/app/models.py:59` (`User.email unique=True`), `services/api/app/administration.py:96-100` (`create_user`)
- Проблема и сценарий: admin тенанта B вызывает `POST /admin/users` с адресом сотрудника тенанта A → 409 «Account identifier already exists» (есть) vs 201 (нет) — перечисление учётных записей чужого тенанта по e-mail. Обратный сценарий: регистрация адреса будущего сотрудника тенанта A в тенанте B делает его недоступным для A.
- Доказательство: проба `B admin creates existing A email` → `409 {"detail":"Account identifier already exists"}`, свежий адрес → 201.
- Рекомендация: уникальность `(tenant_id, email)` (миграция + `login` с выбором тенанта) либо, если один адрес = один тенант по продуктовому решению, зафиксировать это в SECURITY.md как известную утечку; CWE-204.

### E-06 — Multipart-загрузка полностью принимается до проверки размера; лимита тела на уровне приложения нет
- Область: E | Серьёзность: Low | Уверенность: Confirmed
- Место: `services/api/app/main.py:781` (`create_import`), `main.py:277` (`validate_ephemeral`)
- Проблема и сценарий: `file.file.read(MAX_BYTES + 1)` выполняется после того, как Starlette уже спулил весь multipart-поток на диск; `Content-Length` не проверяется, middleware лимита нет. Аутентифицированный engineer (или кто угодно при `IZDAR_ENABLE_PUBLIC_DEMO=1`) может слать многогигабайтные тела. Для сравнения, телеметрия ограничена потоково (`main.py:961-965`). В docs нет требования `client_max_body_size` (grep по docs/README/ops — пусто).
- Доказательство: проба — CSV 3 600 081 байт → `422 "Размер файла превышает 2 МиБ"` только после полного приёма.
- Рекомендация: отклонять по `Content-Length > MAX_BYTES + запас` до парсинга (413) и/или читать `request.stream()` с лимитом, как для телеметрии; задокументировать лимит на reverse-proxy; ASVS 12.1.1.

### E-07 — Первичное включение MFA не требует пароля: украденная сессия → перехват второго фактора и lock-out владельца
- Область: E | Серьёзность: Low | Уверенность: Confirmed
- Место: `services/api/app/main.py:449-505` (`setup_mfa`, повторная аутентификация только в ветке `if u.totp_enabled:` строка 460), `main.py:508-550` (`enable_mfa`)
- Проблема и сценарий: имея только bearer-токен (XSS в Web, оставленный без присмотра браузер), злоумышленник вызывает `/mfa/setup` + `/mfa/enable` со своим аутентификатором; `enable` отзывает все сессии (строки 537-541), и легитимный пользователь без чужого TOTP/recovery-кодов больше не входит до админского сброса. Для disable/rotate пароль требуется, для первого enrollment — нет.
- Доказательство: проба `mfa/setup with bearer only (no password)` → 200 с `secret`/`recovery_codes`; `mfa/enable` → 200; старая сессия → 401.
- Рекомендация: требовать текущий пароль в `MfaSetupInput` всегда (ASVS 2.2.? «re-authentication for sensitive account changes», NIST 800-63B 5.1.1.2 аналогия); уведомлять аудитом владельца.

### E-08 — Ответ логина до прохождения MFA раскрывает id/tenant_id/role пользователя
- Область: E | Серьёзность: Low | Уверенность: Confirmed
- Место: `services/api/app/main.py:324-329` (`login`, ветка `mfa_required`)
- Проблема и сценарий: знание только пароля (без второго фактора) даёт UUID пользователя, UUID тенанта и роль — сведения, которые затем используются в admin-путях (`/admin/users/{user_id}/…`) и для целевого выбора админов.
- Доказательство: проба: `pre-MFA login response keys: ['expires_at','mfa_required','mfa_token','user']`, `user: {'id': …, 'tenant_id': …, 'role': 'engineer', …}`.
- Рекомендация: до `mfa/verify` возвращать только `mfa_required`, `mfa_token`, `expires_at`; CWE-200.

### E-09 — cryptography 44.0.3 с 10 известными advisories; ограничение `<45` блокирует исправленные версии; pip-audit не в CI
- Область: E | Серьёзность: Low | Уверенность: Confirmed
- Место: `services/api/requirements.txt:8`, `services/api/requirements.lock:189`, `.github/workflows/ci.yml` (нет шага pip-audit)
- Проблема и сценарий: приложение использует только `AESGCM` (mfa.py), а advisories касаются X.509/PKCS7/EC-загрузки и статически слинкованного OpenSSL в wheel (GHSA-537c-gmf6-5ccf) — прямого пути эксплуатации в коде нет, но pin не даёт обновиться, а CI не заметит новых уязвимостей.
- Доказательство: `pip-audit -r requirements.lock --no-deps` → `Found 10 known vulnerabilities in 1 package … cryptography 44.0.3 … Fix Versions 46.0.5 / 46.0.6 / 48.0.1 / 49.0.0 / 50.0.0`.
- Рекомендация: поднять до `cryptography>=48.0.1`, перегенерировать оба lock-файла, добавить `pip-audit -r requirements.lock` в ci.yml (с allowlist при необходимости).

### E-10 — Один и тот же ключ для AES-GCM секретов TOTP и HMAC recovery-кодов
- Область: E | Серьёзность: Low | Уверенность: Confirmed
- Место: `services/api/app/mfa.py:27-34` (`get_mfa_encryption_key`), `:38-39` (`encrypt_totp_secret`), `:122-125` (`hash_recovery_code`)
- Проблема и сценарий: `sha256(IZDAR_MFA_ENCRYPTION_KEY)` напрямую используется и как ключ AES-GCM, и как ключ HMAC-SHA256. Нарушение принципа разделения ключей по назначению; при будущем повороте ключа (key_version) обе функции сцеплены.
- Доказательство:
```python
    key = get_mfa_encryption_key()
    return hmac.new(key, norm.encode("utf-8"), hashlib.sha256).hexdigest()
```
- Рекомендация: HKDF(ключ, info=b"izdar/totp-aesgcm/v1") и info=b"izdar/recovery-hmac/v1"; сохранить v1 через `totp_key_version`.

### E-11 — Ошибки валидации 422 эхом возвращают введённый пароль
- Область: E | Серьёзность: Low | Уверенность: Confirmed
- Место: `services/api/app/main.py:117-119` (`LoginInput`), обработчик по умолчанию FastAPI для `RequestValidationError`; аналогично `MfaDisableInput`/`MfaRecoveryInput`/`PasswordInput`
- Проблема и сценарий: пароль длиннее 256 символов (или отсутствующее поле `code` при заполненном `password`) → тело 422 содержит `"input": "<пароль>"`. Проба `mfa/disable` без `code` вернула `"input":{"password":"SampleOnlyPassword_12345"}`. Ответы auth-путей идут с `no-store`, но попадают в прокси-логи тел/клиентские трассировки.
- Доказательство: проба `login 422 echoes password? … "input":"PPPP…"`, `password echoed in body: True`.
- Рекомендация: собственный `RequestValidationError`-handler, удаляющий `input` (минимум для `/api/v1/auth/*` и `/admin/users*`); CWE-209/CWE-312.

### E-12 — Swagger/ReDoc/OpenAPI открыты без аутентификации во всех окружениях
- Область: E | Серьёзность: Low | Уверенность: Confirmed
- Место: `services/api/app/main.py:95-99` (`FastAPI(...)` без `docs_url=None`), `services/api/app/security_headers.py:43-52` (CSP с `'unsafe-inline'` специально для них)
- Проблема и сценарий: полная карта admin/MFA-маршрутов и схем доступна анонимно; CSP для этих страниц ослаблен.
- Доказательство: проба `unauth GET /openapi.json` → 200, `GET /docs` → 200.
- Рекомендация: `docs_url=redoc_url=openapi_url=None`, если не `IZDAR_ENABLE_DOCS=1`; ASVS 14.3.2.

### E-13 — Группа мелких замечаний (Nit)
- Область: E | Серьёзность: Nit | Уверенность: Confirmed
- Места и суть:
  - `services/api/app/main.py:1395-1430` — `GET /imports/{id}/export` пишет аудит и берёт `FOR UPDATE` (побочные эффекты на GET; повторные GET/prefetch браузера множат аудит-события `pek.exported`).
  - `services/api/app/mfa.py:108-111` — принятие кода из окна +1 устанавливает `last_used_step = now+1`, после чего код текущего шага отклоняется ещё 30–60 с (проба: `TOTP current-step code after step+1 consumed → 401`). Пользователь с часами «вперёд» получает ложные отказы.
  - `services/api/app/security.py:27-30` — политика пароля только по длине 12..256; нет проверки по спискам скомпрометированных паролей (ASVS 2.1.7).
  - `services/api/app/administration.py:169-175` — защищено только самодеактивирование; два админа могут последовательно деактивировать друг друга и оставить тенант без админа (комментарий говорит об «одновременно», код закрывает только это).
  - `services/api/app/main.py:117-119, 686-693, 1080-1084` — `LoginInput`, `FacilityLimitEntry/Update`, `RemediationInput` без `extra="forbid"` (лишние поля молча игнорируются; эксплуатируемых полей нет).
  - `services/api/app/main.py:289-290` — argon2-проверка выполняется под `SELECT … FOR UPDATE` строки пользователя: все логины одного аккаунта (и admin-операции над ним) сериализуются на ~100 мс каждый; ограничено лимитами, но лок можно брать после верификации.

## Проверка заявленных инвариантов

| Инвариант (источник) | Статус | Доказательство |
|---|---|---|
| Все операции ограничены тенантом вызывающего; чужие объекты → 404 (SECURITY.md:86, 97, 119) | держится | таблица маршрутов + проба: 17 кросс-тенантных вызовов → 404, списки содержат только свой тенант |
| Admin-маршруты: другой тенант 404, engineer/auditor 403 (SECURITY.md:119) | держится | проба: 404/403 соответственно |
| Auditor читает, не пишет (SECURITY.md:86) | держится | проба: 7 записывающих вызовов → 403, чтение/экспорт → 200 |
| Пароли не возвращаются и не попадают в аудит (SECURITY.md:119) | держится (с оговоркой E-11) | `public_user`/`user_payload` без hash; `test_admin_lifecycle_and_tenant_scope`; но 422 эхо-вводит пароль |
| Токены opaque, в БД только SHA-256, не логируются (API_MFA.md:6-7) | держится | `security.py:45-55`, `token_digest`; в аудит-метаданных токенов нет |
| OTP/recovery одноразовы, в т.ч. при конкуренции (API_MFA.md:57-61) | частично | последовательно — держится (проба: replay 401, reuse 401); конкурентно — только на PostgreSQL (CI), на SQLite нарушен (E-04: `[200, 200]`) |
| Отсутствие `IZDAR_MFA_ENCRYPTION_KEY` → 503, не «неверный код» (API_MFA.md:40-41) | держится | `mfa.py:28-33`, `main.py:416-419`, тест `test_missing_mfa_key_is_a_503_not_an_invalid_code` |
| Секреты обязательны, без дефолтных значений (SECURITY.md:56) | держится | `database.py:16`, `login_guard.py:103-107`, `mfa.py:29-33`; `.env.example` пуст; `compose.yaml` `${IZDAR_DB_PASSWORD:?…}`; bootstrap требует все 5 переменных, роль admin только у bootstrap-пользователя |
| Включение/отключение MFA, сброс пароля, деактивация отзывают сессии и challenge (API_MFA.md:25-27) | держится | `main.py:537-546, 594-603`, `administration.py:118-128`; проба: сессия → 401 после enable |
| Распределённый spray не блокирует владельца с чистого IP (API_MFA.md:48) | частично | тест r4 держится; но IP-лимит блокирует владельца за общим IP (E-01) |
| `IZDAR_TRUSTED_PROXIES` принимает hostnames прокси (API_MFA.md:42-43) | нарушен | E-02: hostname никогда не совпадает с IP peer |
| Bearer-токен Web только в памяти, не в localStorage (SECURITY.md:119, AUDIT_HARDENING.md:20) | держится | `apps/web/lib/session.tsx` — `tokenRef`/state, в storage только `izdar.facility`, тема и язык |
| Auth-ответы `Cache-Control: no-store`, HSTS только по HTTPS, CSP/X-Frame (API_MFA.md:29, 54) | держится | `security_headers.py`; тест `test_security_headers_and_swagger_csp` |
| Списки/история не выбирают blob-ы (ARCHITECTURE.md:35) | держится | `load_only(..., raiseload=True)` в `main.py:1261-1275`, `history.py:78-88`; тест `test_history_and_listing_do_not_select_payload_blobs` |
| Телеметрия ограничена до парсинга, дубликаты ключей/NaN отвергаются (SECURITY.md:110) | держится | `main.py:958-987` |

## Что сделано хорошо

- Argon2id с `time_cost=2, memory_cost=32 MiB, parallelism=2` (`security.py:19`) — выше минимума OWASP; `DUMMY_HASH` выравнивает время ответа для несуществующих/неактивных аккаунтов (`security.py:24, 35`; тест `test_password_checks_include_unknown_and_inactive_accounts`).
- Сессии: `secrets.token_urlsafe(48)`, в БД только SHA-256, TTL 2 ч без скользящего продления; `locked_auth_user` перепроверяет пользователя и текущий токен под `FOR UPDATE` после ожидания (`security.py:90-113`).
- MFA: AES-GCM со случайным nonce и AAD `tenant:user:version` (`mfa.py:37-45`), recovery-коды 128 бит с HMAC-хранением и нормализацией, `compare_digest` везде; challenge 32 байта, 5 минут, 3 попытки, старые challenge удаляются при новом логине; enable подтверждается кодом и отзывает старые сессии; disable/rotate требуют пароль + фактор.
- Тенант всегда из сессии; `extra="forbid"`, `strict=True` и regexp ролей в admin-вводе; `scoped_user` с `FOR UPDATE`; деактивация админом самого себя запрещена под блокировкой тенанта.
- Телеметрия: потоковый лимит 2 MiB до разбора, запрет дубликатов ключей и NaN/Infinity, `facility_id` из тела сверяется с тенантом под `FOR UPDATE`.
- Безопасные заголовки и строгий CSP `default-src 'none'` для API-ответов; CORS без credentials, с явным списком origin и методов.
- Все секреты и URL БД fail-closed; `compose.yaml` слушает только 127.0.0.1; systemd-юнит с `NoNewPrivileges/ProtectSystem=strict`.
- Тесты конкурентности под PG действительно моделируют интерливинг (хук на `FOR UPDATE`, проверка `pg_stat_activity`), а не только последовательность.

## Не проверено и почему

- Реальные PostgreSQL-интерливинги (9 пропущенных тестов), триггеры append-only и применение Alembic-миграций — нет PG-сервера в окружении; принято на основании CI-конфигурации (`ci.yml:14-29`), не воспроизведено.
- Поведение под реальным uvicorn/reverse-proxy (`--no-proxy-headers`, `request.client.host`) — только `TestClient`; выводы E-02/E-03 основаны на вызове `resolve_client_ip` с подставным `Request`.
- Миграции `alembic/versions/*` построчно не читались (вне области E, кроме проверки unique/ondelete grep-ом).
- Timing-атаки на перечисление пользователей измерениями не проводились; код (`DUMMY_HASH`, единый текст 401) проверен только статически.
- `ruff format --check` (есть в CI) не запускался — область только lint/types.

## Журнал команд

| Команда | Результат |
|---|---|
| `cd services/api && venv/python -m pytest -q -rs` | 90 passed, 9 skipped (список выше), 38.6 s |
| `venv/ruff check services/api/app services/api/tests` | All checks passed |
| `venv/pyright services/api/app` | 33 errors reportMissingImports (нет интерпретатора venv) |
| `venv/pyright --pythonpath venv/python services/api/app` | 0 errors, 0 warnings |
| `venv/pip-audit -r requirements.lock --no-deps` | 10 advisories, cryptography 44.0.3 |
| `venv/pip-audit -r requirements-dev.lock --no-deps` | те же 10 advisories |
| `venv/python scratchpad/E/probe.py` | 61 проверок, 0 неожиданных статусов; факты E-01, E-02, E-03, E-05, E-06, E-07, E-08, E-11, E-12, E-13 |
| `venv/python scratchpad/E/race.py` | параллельный одинаковый TOTP на SQLite → `[200, 200]` (E-04) |
| `grep -rn "text(\|execute(\|f\"SELECT\|pickle\|yaml\|requests\.\|httpx\." app/*.py` | единственный raw SQL — `pg_advisory_xact_lock(:key)` с bind-параметром (`login_guard.py:132`); исходящих HTTP/десериализации нет |
| `grep -rn -i "client_max_body\|proxy-headers\|uvicorn" docs README ops` | лимит тела в документации отсутствует; `--no-proxy-headers` упомянут в API_MFA.md:52 |
